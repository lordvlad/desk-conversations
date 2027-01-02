package com.github.lordvlad.deskconversations.logic

import com.google.cloud.speech.v2.StreamingRecognizeRequest
import com.google.cloud.speech.v2.StreamingRecognizeResponse
import io.grpc.CallOptions
import io.grpc.Channel
import io.grpc.ClientCall
import io.grpc.ClientInterceptor
import io.grpc.ClientInterceptors
import io.grpc.ForwardingClientCall
import io.grpc.ManagedChannel
import io.grpc.Metadata
import io.grpc.MethodDescriptor
import io.grpc.Status
import io.grpc.protobuf.ProtoUtils
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** `google.cloud.speech.v2.Speech/StreamingRecognize` (the generated stub artifact is not needed for one method). */
object GoogleSttMethods {
    val STREAMING_RECOGNIZE: MethodDescriptor<StreamingRecognizeRequest, StreamingRecognizeResponse> =
        MethodDescriptor.newBuilder<StreamingRecognizeRequest, StreamingRecognizeResponse>()
            .setType(MethodDescriptor.MethodType.BIDI_STREAMING)
            .setFullMethodName(MethodDescriptor.generateFullMethodName("google.cloud.speech.v2.Speech", "StreamingRecognize"))
            .setRequestMarshaller(ProtoUtils.marshaller(StreamingRecognizeRequest.getDefaultInstance()))
            .setResponseMarshaller(ProtoUtils.marshaller(StreamingRecognizeResponse.getDefaultInstance()))
            .build()
}

/** Adds `Authorization: Bearer <token>` to every call. */
class GoogleSttBearerInterceptor(private val accessToken: String) : ClientInterceptor {
    override fun <ReqT, RespT> interceptCall(
        method: MethodDescriptor<ReqT, RespT>,
        callOptions: CallOptions,
        next: Channel,
    ): ClientCall<ReqT, RespT> = object : ForwardingClientCall.SimpleForwardingClientCall<ReqT, RespT>(
        next.newCall(method, callOptions),
    ) {
        override fun start(responseListener: Listener<RespT>, headers: Metadata) {
            headers.put(AUTHORIZATION, "Bearer $accessToken")
            super.start(responseListener, headers)
        }
    }

    companion object {
        val AUTHORIZATION: Metadata.Key<String> = Metadata.Key.of("authorization", Metadata.ASCII_STRING_MARSHALLER)
    }
}

/**
 * One `StreamingRecognize` call over [channel] (owned: shut down when the stream ends).
 *
 * - The config message is the first message; audio follows only while the call [ClientCall.isReady] (flow control),
 *   otherwise it waits in a bounded drop-oldest [GoogleSttAudioQueue] and an `audio-dropped` error (non-fatal,
 *   rate-limited) tells JS the network is slower than realtime.
 * - `request(1)` is issued after every delivered response, so the server can never outrun the consumer.
 * - [stop] half-closes after the queued audio, waits up to [stopGraceMs] for the server's last results, then cancels;
 *   the channel is always `shutdown` then `shutdownNow` after [channelGraceMs].
 * - After [streamLimitMs] (service limit ≈ 5 min) the stream drains like [stop] and ends with the non-fatal
 *   `stream-limit` error; the caller reconnects.
 *
 * Callbacks run on gRPC threads and never while the internal lock is held.
 */
class GoogleSttStream(
    managedChannel: ManagedChannel,
    accessToken: String,
    private val config: StreamingRecognizeRequest,
    private val callbacks: Callbacks,
    private val scheduler: ScheduledExecutorService,
    private val maxQueueBytes: Int = 10 * 32_000, // 10 s of 16 kHz PCM16 mono
    private val streamLimitMs: Long = 290_000,
    private val stopGraceMs: Long = 3_000,
    private val channelGraceMs: Long = 2_000,
    private val dropNotifyIntervalMs: Long = 2_000,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    interface Callbacks {
        fun onResult(result: GoogleSttResult)
        fun onError(error: GoogleSttError)

        /** Exactly once, after the call ended and the channel shutdown was initiated; before the final [onError]. */
        fun onClosed()
    }

    private val channel: ManagedChannel = managedChannel
    private val intercepted: Channel =
        ClientInterceptors.intercept(managedChannel, GoogleSttBearerInterceptor(accessToken))
    private val queue = GoogleSttAudioQueue(maxQueueBytes)
    private val mapper = GoogleSttResponseMapper()
    private val lock = Any()
    private val closedFuture = CompletableFuture<Void?>()

    private var call: ClientCall<StreamingRecognizeRequest, StreamingRecognizeResponse>? = null
    private var draining = false
    private var halfClosed = false
    private var closed = false
    private var stopRequested = false
    private var limitReached = false
    private var lastDropNotifyMs = Long.MIN_VALUE
    private var droppedSinceNotify = 0L
    private var limitTimer: ScheduledFuture<*>? = null
    private var graceTimer: ScheduledFuture<*>? = null

    /** Completes when the call has ended (never exceptionally). */
    val closedSignal: CompletableFuture<Void?> get() = closedFuture

    val isActive: Boolean get() = synchronized(lock) { call != null && !closed }

    /** True once [stop] or the stream limit started the shutdown; new audio is ignored from then on. */
    val isStopping: Boolean get() = synchronized(lock) { draining }

    fun start() {
        synchronized(lock) {
            check(call == null) { "already started" }
            val c = intercepted.newCall(GoogleSttMethods.STREAMING_RECOGNIZE, CallOptions.DEFAULT)
            call = c
            c.start(Listener(), Metadata())
            c.request(1)
            c.sendMessage(config)
            limitTimer = scheduler.schedule({ onStreamLimit() }, streamLimitMs, TimeUnit.MILLISECONDS)
        }
    }

    /** Queues PCM16 LE audio (any size); never blocks. */
    fun write(pcm: ByteArray) {
        var dropped = 0L
        synchronized(lock) {
            if (call == null || closed || draining) return
            for (chunk in GoogleSttRequests.chunkAudio(pcm)) dropped += queue.offer(chunk)
            pumpLocked()
            if (dropped > 0) droppedSinceNotify += dropped
        }
        if (dropped > 0) maybeNotifyDropped()
    }

    /** Half-closes after the queued audio and waits (bounded) for the end of the call. Idempotent. */
    fun stop(): CompletableFuture<Void?> {
        synchronized(lock) {
            if (call == null) {
                // never started: nothing to drain
                if (!closed) {
                    closed = true
                    finishLocked()
                }
                return closedFuture
            }
            stopRequested = true
            beginDrainLocked()
        }
        return closedFuture
    }

    private fun onStreamLimit() {
        synchronized(lock) {
            if (closed || draining) return
            limitReached = true
            beginDrainLocked()
        }
    }

    private fun beginDrainLocked() {
        if (closed || draining) return
        draining = true
        limitTimer?.cancel(false)
        graceTimer = scheduler.schedule({ forceClose() }, stopGraceMs, TimeUnit.MILLISECONDS)
        pumpLocked()
    }

    private fun forceClose() {
        synchronized(lock) {
            if (closed) return
            call?.cancel("stop grace elapsed", null)
        }
        // the Listener.onClose that follows completes the shutdown; make sure the channel dies even if it never comes
        scheduler.schedule({ synchronized(lock) { if (!closed) closeLocked(null) } }, channelGraceMs, TimeUnit.MILLISECONDS)
    }

    /** Sends queued chunks while the call is ready; half-closes once draining and empty. */
    private fun pumpLocked() {
        val c = call ?: return
        if (closed || halfClosed) return
        while (c.isReady) {
            val chunk = queue.poll() ?: break
            c.sendMessage(GoogleSttRequests.audio(chunk))
        }
        if (draining && queue.isEmpty) {
            halfClosed = true
            c.halfClose()
        }
    }

    private fun maybeNotifyDropped() {
        val notify: Boolean
        synchronized(lock) {
            val now = nowMs()
            notify = droppedSinceNotify > 0 &&
                (lastDropNotifyMs == Long.MIN_VALUE || now - lastDropNotifyMs >= dropNotifyIntervalMs)
            if (notify) {
                lastDropNotifyMs = now
                droppedSinceNotify = 0
            }
        }
        if (notify) callbacks.onError(GoogleSttError(GoogleSttStatus.AUDIO_DROPPED, fatal = false))
    }

    private fun closeLocked(status: Status?) {
        // caller holds [lock]
        if (closed) return
        closed = true
        limitTimer?.cancel(false)
        graceTimer?.cancel(false)
        queue.clear()
        // callbacks must not run under the lock: hand the tail of the shutdown to the scheduler
        scheduler.execute { finish(status) }
    }

    private fun finishLocked() {
        scheduler.execute { finish(null) }
    }

    private fun finish(status: Status?) {
        val wasStop: Boolean
        val wasLimit: Boolean
        synchronized(lock) {
            wasStop = stopRequested
            wasLimit = limitReached
        }
        val error = classify(status, wasStop, wasLimit)
        channel.shutdown()
        scheduler.schedule({ channel.shutdownNow() }, channelGraceMs, TimeUnit.MILLISECONDS)
        // closed first: a client reacting to the error by starting a new stream must not see this one as running
        callbacks.onClosed()
        if (error != null) callbacks.onError(error)
        closedFuture.complete(null)
    }

    private fun classify(status: Status?, stop: Boolean, limit: Boolean): GoogleSttError? {
        if (status == null) return if (limit) GoogleSttError(GoogleSttStatus.STREAM_LIMIT, fatal = false) else null
        if (status.isOk) {
            return when {
                stop -> null
                limit -> GoogleSttError(GoogleSttStatus.STREAM_LIMIT, fatal = false)
                else -> GoogleSttError(GoogleSttStatus.STREAM_CLOSED, fatal = false)
            }
        }
        if (stop && status.code == Status.Code.CANCELLED) return null
        val mapped = GoogleSttStatus.toError(status)
        if (limit && !mapped.fatal) return GoogleSttError(GoogleSttStatus.STREAM_LIMIT, fatal = false)
        return mapped
    }

    private inner class Listener : ClientCall.Listener<StreamingRecognizeResponse>() {
        override fun onReady() {
            synchronized(lock) { pumpLocked() }
        }

        override fun onMessage(message: StreamingRecognizeResponse) {
            for (r in mapper.map(message)) callbacks.onResult(r)
            synchronized(lock) { if (!closed) call?.request(1) }
        }

        override fun onClose(status: Status, trailers: Metadata) {
            synchronized(lock) { closeLocked(status) }
        }
    }
}
