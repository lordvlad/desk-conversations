package com.github.lordvlad.deskconversations.logic

import com.google.cloud.speech.v2.SpeechRecognitionAlternative
import com.google.cloud.speech.v2.StreamingRecognitionResult
import com.google.cloud.speech.v2.StreamingRecognizeRequest
import com.google.cloud.speech.v2.StreamingRecognizeResponse
import com.google.protobuf.Duration
import io.grpc.Metadata
import io.grpc.Server
import io.grpc.ServerCall
import io.grpc.ServerCallHandler
import io.grpc.ServerInterceptor
import io.grpc.ServerInterceptors
import io.grpc.ServerServiceDefinition
import io.grpc.Status
import io.grpc.inprocess.InProcessChannelBuilder
import io.grpc.inprocess.InProcessServerBuilder
import io.grpc.stub.ServerCallStreamObserver
import io.grpc.stub.ServerCalls
import io.grpc.stub.StreamObserver
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Drives [GoogleSttStream] against an in-process gRPC server that implements
 * `google.cloud.speech.v2.Speech/StreamingRecognize`. No network.
 */
class GoogleSttStreamTest {
    private val path = "projects/p1/locations/global/recognizers/_"
    private val config = GoogleSttRequests.config(path, "en-US", "long")

    private lateinit var serverName: String
    private lateinit var server: Server
    private lateinit var scheduler: ScheduledExecutorService

    /** Requests as seen by the server, in order. */
    private val requests = LinkedBlockingQueue<StreamingRecognizeRequest>()
    private val authHeaders = LinkedBlockingQueue<String>()
    private val serverHalfClosed = CountDownLatch(1)

    /** What the server does for each new call; replaced per test before [startServer]. */
    private var behaviour: (StreamObserver<StreamingRecognizeResponse>) -> StreamObserver<StreamingRecognizeRequest> =
        { out -> echoServer(out) }

    private val events = LinkedBlockingQueue<String>()

    private val callbacks = object : GoogleSttStream.Callbacks {
        override fun onResult(result: GoogleSttResult) {
            events.add("result:${result.text}:${result.isFinal}:${result.endMs}")
        }

        override fun onError(error: GoogleSttError) {
            events.add("error:${error.message}:${error.fatal}")
        }

        override fun onClosed() {
            events.add("closed")
        }
    }

    @Before
    fun setUp() {
        serverName = "google-stt-" + UUID.randomUUID()
        scheduler = Executors.newSingleThreadScheduledExecutor { r -> Thread(r).apply { isDaemon = true } }
    }

    @After
    fun tearDown() {
        if (::server.isInitialized) server.shutdownNow()
        scheduler.shutdownNow()
    }

    private fun startServer() {
        val method = GoogleSttMethods.STREAMING_RECOGNIZE
        val handler = ServerCalls.asyncBidiStreamingCall(
            ServerCalls.BidiStreamingMethod<StreamingRecognizeRequest, StreamingRecognizeResponse> { out ->
                behaviour(out)
            },
        )
        val definition = ServerServiceDefinition.builder(method.serviceName!!).addMethod(method, handler).build()
        val capture = object : ServerInterceptor {
            override fun <ReqT, RespT> interceptCall(
                call: ServerCall<ReqT, RespT>,
                headers: Metadata,
                next: ServerCallHandler<ReqT, RespT>,
            ): ServerCall.Listener<ReqT> {
                headers.get(GoogleSttBearerInterceptor.AUTHORIZATION)?.let { authHeaders.add(it) }
                return next.startCall(call, headers)
            }
        }
        server = InProcessServerBuilder.forName(serverName)
            .addService(ServerInterceptors.intercept(definition, capture))
            .build()
            .start()
    }

    private fun newStream(
        streamLimitMs: Long = 290_000,
        maxQueueBytes: Int = 320_000,
        stopGraceMs: Long = 3_000,
    ): GoogleSttStream {
        val channel = InProcessChannelBuilder.forName(serverName).build()
        return GoogleSttStream(
            channel, "tok-123", config, callbacks, scheduler,
            maxQueueBytes = maxQueueBytes, streamLimitMs = streamLimitMs, stopGraceMs = stopGraceMs,
            channelGraceMs = 200,
        )
    }

    /** Records requests; after the 1st audio message answers with an interim, after the 2nd with a final. */
    private fun echoServer(out: StreamObserver<StreamingRecognizeResponse>) = object : StreamObserver<StreamingRecognizeRequest> {
        var audioCount = 0
        override fun onNext(value: StreamingRecognizeRequest) {
            requests.add(value)
            if (value.hasAudio()) {
                audioCount++
                when (audioCount) {
                    1 -> out.onNext(responseOf("hello", isFinal = false, endMs = 100))
                    2 -> out.onNext(responseOf("hello world.", isFinal = true, endMs = 200))
                }
            }
        }

        override fun onError(t: Throwable) {}

        override fun onCompleted() {
            serverHalfClosed.countDown()
            out.onCompleted()
        }
    }

    private fun responseOf(text: String, isFinal: Boolean, endMs: Long): StreamingRecognizeResponse =
        StreamingRecognizeResponse.newBuilder().addResults(
            StreamingRecognitionResult.newBuilder()
                .addAlternatives(SpeechRecognitionAlternative.newBuilder().setTranscript(text))
                .setIsFinal(isFinal)
                .setResultEndOffset(Duration.newBuilder().setNanos((endMs * 1_000_000).toInt())),
        ).build()

    private fun next(): String = events.poll(5, TimeUnit.SECONDS) ?: error("no event within 5 s; got nothing")

    @Test
    fun configGoesFirstThenAudioThenHalfCloseAndResultsAreMapped() {
        startServer()
        val stream = newStream()
        stream.start()
        val a = ByteArray(3_200) { 1 }
        val b = ByteArray(3_200) { 2 }
        stream.write(a)
        assertEquals("result:hello:false:100", next())
        stream.write(b)
        assertEquals("result:hello world.:true:200", next())
        stream.stop().get(5, TimeUnit.SECONDS)

        val first = requests.poll(1, TimeUnit.SECONDS)!!
        assertTrue(first.hasStreamingConfig())
        assertEquals(path, first.recognizer)
        assertFalse(first.hasAudio())
        assertTrue(first.streamingConfig.streamingFeatures.interimResults)
        val second = requests.poll(1, TimeUnit.SECONDS)!!
        val third = requests.poll(1, TimeUnit.SECONDS)!!
        assertArrayEquals(a, second.audio.toByteArray())
        assertArrayEquals(b, third.audio.toByteArray())
        assertNull(requests.poll(100, TimeUnit.MILLISECONDS))
        assertEquals("Bearer tok-123", authHeaders.poll(1, TimeUnit.SECONDS))
        assertTrue("server must see the half-close", serverHalfClosed.await(1, TimeUnit.SECONDS))
        assertEquals("closed", next())
        assertNull("a clean stop reports no error", events.poll(200, TimeUnit.MILLISECONDS))
    }

    @Test
    fun largeWritesAreSplitBelowTheMessageLimit() {
        startServer()
        val stream = newStream()
        stream.start()
        val pcm = ByteArray(40_000) { (it % 100).toByte() }
        stream.write(pcm)
        stream.stop().get(5, TimeUnit.SECONDS)

        requests.poll(1, TimeUnit.SECONDS) // config
        val audio = generateSequence { requests.poll(200, TimeUnit.MILLISECONDS) }.map { it.audio.toByteArray() }.toList()
        assertTrue(audio.size >= 3)
        assertTrue(audio.all { it.size <= GoogleSttRequests.MAX_AUDIO_CHUNK_BYTES })
        assertArrayEquals(pcm, audio.fold(ByteArray(0)) { acc, c -> acc + c })
    }

    @Test
    fun unauthenticatedFromServerIsFatalAndClosesStream() {
        behaviour = { out ->
            object : StreamObserver<StreamingRecognizeRequest> {
                override fun onNext(value: StreamingRecognizeRequest) {
                    out.onError(Status.UNAUTHENTICATED.withDescription("token expired").asRuntimeException())
                }

                override fun onError(t: Throwable) {}
                override fun onCompleted() {}
            }
        }
        startServer()
        val stream = newStream()
        stream.start()
        assertEquals("closed", next())
        assertEquals("error:UNAUTHENTICATED: token expired:true", next())
        stream.closedSignal.get(2, TimeUnit.SECONDS)
        assertFalse(stream.isActive)
    }

    @Test
    fun unavailableIsNonFatal() {
        behaviour = { out ->
            object : StreamObserver<StreamingRecognizeRequest> {
                override fun onNext(value: StreamingRecognizeRequest) {
                    out.onError(Status.UNAVAILABLE.withDescription("try later").asRuntimeException())
                }

                override fun onError(t: Throwable) {}
                override fun onCompleted() {}
            }
        }
        startServer()
        newStream().start()
        assertEquals("closed", next())
        assertEquals("error:UNAVAILABLE: try later:false", next())
    }

    @Test
    fun streamLimitDrainsHalfClosesAndReportsNonFatalStreamLimit() {
        startServer()
        val stream = newStream(streamLimitMs = 150)
        stream.start()
        stream.write(ByteArray(3_200))
        // events: possibly an interim result, then closed, then stream-limit
        val seen = ArrayList<String>()
        while (seen.lastOrNull() != "error:stream-limit:false") seen.add(next())
        assertEquals("closed", seen[seen.size - 2])
        assertTrue("server saw half-close", serverHalfClosed.await(1, TimeUnit.SECONDS))
        assertFalse(stream.isActive)
        // audio written after the limit is ignored rather than sent on a half-closed call
        stream.write(ByteArray(3_200))
        assertNull(events.poll(200, TimeUnit.MILLISECONDS))
    }

    @Test
    fun slowConsumerDropsOldestAudioAndNotifiesOnceThenDrainsNewestOnReady() {
        val configSeen = CountDownLatch(1)
        lateinit var serverOut: ServerCallStreamObserver<StreamingRecognizeResponse>
        behaviour = { out ->
            serverOut = out as ServerCallStreamObserver<StreamingRecognizeResponse>
            serverOut.disableAutoRequest()
            serverOut.request(1) // just the config; then the client's transport stops being ready
            object : StreamObserver<StreamingRecognizeRequest> {
                override fun onNext(value: StreamingRecognizeRequest) {
                    requests.add(value)
                    if (value.hasStreamingConfig()) configSeen.countDown()
                    if (value.hasAudio()) serverOut.request(1)
                }

                override fun onError(t: Throwable) {}
                override fun onCompleted() {
                    serverHalfClosed.countDown()
                    out.onCompleted()
                }
            }
        }
        startServer()
        val stream = newStream(maxQueueBytes = 4 * 3_200)
        stream.start()
        assertTrue(configSeen.await(5, TimeUnit.SECONDS))

        for (i in 1..10) stream.write(ByteArray(3_200) { i.toByte() })
        assertEquals("error:audio-dropped:false", next())
        assertNull("notifications are rate limited", events.poll(200, TimeUnit.MILLISECONDS))

        requests.poll(1, TimeUnit.SECONDS) // config
        serverOut.request(100) // network recovers
        stream.stop().get(5, TimeUnit.SECONDS)

        val firstBytes = generateSequence { requests.poll(300, TimeUnit.MILLISECONDS) }.map { it.audio.toByteArray()[0].toInt() }.toList()
        assertEquals("only the newest 4 chunks survive, in order", listOf(7, 8, 9, 10), firstBytes)
    }

    @Test
    fun stopWithoutStartCompletesImmediately() {
        startServer()
        val stream = newStream()
        stream.stop().get(2, TimeUnit.SECONDS)
        assertEquals("closed", next())
    }
}
