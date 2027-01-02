package com.github.lordvlad.deskconversations.plugins

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.cloud.speech.v2.StreamingRecognizeRequest
import com.github.lordvlad.deskconversations.logic.GoogleSttEndpoint
import com.github.lordvlad.deskconversations.logic.GoogleSttError
import com.github.lordvlad.deskconversations.logic.GoogleSttRequests
import com.github.lordvlad.deskconversations.logic.GoogleSttResult
import com.github.lordvlad.deskconversations.logic.GoogleSttStream
import io.grpc.ManagedChannel
import io.grpc.okhttp.OkHttpChannelBuilder
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Cloud Speech-to-Text v2 streaming over native gRPC (`google.cloud.speech.v2.Speech/StreamingRecognize`).
 * OAuth happens in JS; this plugin only needs the access token. One stream at a time.
 *
 * Events: `result {text, isFinal, stability?, startMs?, endMs?, speakerLabel?}` and `error {message, fatal}`.
 * Non-fatal error messages JS must handle: `stream-limit` (~5 min service limit reached: call `start` again),
 * `stream-closed` (server ended the stream: call `start` again), `audio-dropped` (network slower than realtime),
 * `<GRPC_CODE>: <description>` for transient transport errors (the stream ended: reconnect). Fatal: auth/config.
 */
@CapacitorPlugin(name = "GoogleStt")
class GoogleSttPlugin : Plugin() {
    private val lock = Any()
    private var stream: GoogleSttStream? = null
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "google-stt").apply { isDaemon = true }
    }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        call.resolve(JSObject().put("available", true))
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val accessToken = call.getString("accessToken")?.trim().orEmpty()
        val projectId = call.getString("projectId").orEmpty()
        val languageCode = call.getString("languageCode")?.trim().orEmpty()
        val sampleRate = call.getInt("sampleRateHertz") ?: GoogleSttRequests.SAMPLE_RATE_HERTZ
        if (accessToken.isEmpty()) return call.reject("accessToken is required", "invalid-argument")
        if (languageCode.isEmpty()) return call.reject("languageCode is required", "invalid-argument")
        if (sampleRate != GoogleSttRequests.SAMPLE_RATE_HERTZ) {
            return call.reject("only ${GoogleSttRequests.SAMPLE_RATE_HERTZ} Hz audio is supported", "invalid-argument")
        }
        val location = call.getString("location").orEmpty()
        val host: String
        val config: StreamingRecognizeRequest
        try {
            val path = GoogleSttEndpoint.recognizerPath(projectId, location, call.getString("recognizer").orEmpty())
            host = GoogleSttEndpoint.host(location)
            config = GoogleSttRequests.config(path, languageCode, call.getString("model").orEmpty(), sampleRate)
        } catch (e: IllegalArgumentException) {
            return call.reject(e.message ?: "invalid argument", "invalid-argument")
        }

        synchronized(lock) {
            if (stream != null) return call.reject("a Google STT stream is already running", "already-started")
            val channel: ManagedChannel = OkHttpChannelBuilder.forAddress(host, GoogleSttEndpoint.PORT)
                .useTransportSecurity()
                .keepAliveTime(30, TimeUnit.SECONDS)
                .keepAliveTimeout(10, TimeUnit.SECONDS)
                .keepAliveWithoutCalls(false)
                .build()
            lateinit var created: GoogleSttStream
            created = GoogleSttStream(channel, accessToken, config, object : GoogleSttStream.Callbacks {
                override fun onResult(result: GoogleSttResult) = notifyListeners("result", resultJson(result))

                override fun onError(error: GoogleSttError) = notifyListeners("error", errorJson(error))

                override fun onClosed() {
                    synchronized(lock) { if (stream === created) stream = null }
                }
            }, scheduler)
            stream = created
            try {
                created.start()
            } catch (e: RuntimeException) {
                stream = null
                channel.shutdownNow()
                return call.reject(e.message ?: "failed to start stream", "start-failed")
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun writeAudio(call: PluginCall) {
        val b64 = call.getString("pcm16Base64") ?: return call.reject("pcm16Base64 is required", "invalid-argument")
        val bytes = try {
            Base64.getDecoder().decode(b64)
        } catch (e: IllegalArgumentException) {
            return call.reject("pcm16Base64 is not valid base64", "invalid-argument")
        }
        val s = synchronized(lock) { stream } ?: return call.reject("no running stream", "not-started")
        s.write(bytes)
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        val s = synchronized(lock) { stream }
        if (s == null) return call.resolve()
        s.stop().whenComplete { _, _ -> call.resolve() }
    }

    override fun handleOnDestroy() {
        val s = synchronized(lock) { stream }
        if (s == null) {
            scheduler.shutdown()
        } else {
            s.stop().whenComplete { _, _ -> scheduler.shutdown() }
        }
        super.handleOnDestroy()
    }

    private fun resultJson(r: GoogleSttResult): JSObject {
        val o = JSObject().put("text", r.text).put("isFinal", r.isFinal)
        r.stability?.let { o.put("stability", it.toDouble()) }
        r.startMs?.let { o.put("startMs", it) }
        r.endMs?.let { o.put("endMs", it) }
        r.speakerLabel?.let { o.put("speakerLabel", it) }
        return o
    }

    private fun errorJson(e: GoogleSttError): JSObject = JSObject().put("message", e.message).put("fatal", e.fatal)
}
