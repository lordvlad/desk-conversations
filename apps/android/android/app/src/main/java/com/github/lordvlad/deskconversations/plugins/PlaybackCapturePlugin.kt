package com.github.lordvlad.deskconversations.plugins

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.github.lordvlad.deskconversations.logic.ForegroundMode
import com.github.lordvlad.deskconversations.logic.PcmConvert
import com.github.lordvlad.deskconversations.logic.PlaybackPipeline
import com.github.lordvlad.deskconversations.service.ForegroundAudioService
import java.util.concurrent.TimeUnit

/**
 * Captures what other apps play (media, games, unknown usages) with `AudioPlaybackCaptureConfiguration`. Apps that
 * opt out of capture and cellular calls are not capturable — an Android platform limit, documented in the UI.
 * The MediaProjection consent token is single-use on Android 14+, so every capture run needs its own consent.
 */
@CapacitorPlugin(
    name = "PlaybackCapture",
    permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")],
)
class PlaybackCapturePlugin : Plugin() {
    private class Consent(val resultCode: Int, val data: Intent)

    @Volatile private var consent: Consent? = null
    @Volatile private var capture: Capture? = null
    private val main = Handler(Looper.getMainLooper())

    private val projectionManager get() = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager

    @PluginMethod
    fun isSupported(call: PluginCall) {
        call.resolve(JSObject().put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q).put("apiLevel", Build.VERSION.SDK_INT))
    }

    @PluginMethod
    fun requestProjection(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return call.reject("Android 10 is required", "unsupported")
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphoneThenProjection")
            return
        }
        launchConsent(call)
    }

    @PermissionCallback
    private fun microphoneThenProjection(call: PluginCall) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) launchConsent(call)
        else call.reject("Microphone permission is missing", "not-allowed")
    }

    private fun launchConsent(call: PluginCall) {
        startActivityForResult(call, projectionManager.createScreenCaptureIntent(), "projectionResult")
    }

    @ActivityCallback
    private fun projectionResult(call: PluginCall?, result: ActivityResult) {
        call ?: return
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            consent = Consent(result.resultCode, data)
            call.resolve(JSObject().put("granted", true))
        } else {
            call.resolve(JSObject().put("granted", false))
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    fun start(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return call.reject("Android 10 is required", "unsupported")
        if (capture != null) return call.reject("already capturing", "already-started")
        if (getPermissionState("microphone") != PermissionState.GRANTED) return call.reject("Microphone permission is missing", "not-allowed")
        val c = consent ?: return call.reject("Screen-capture consent is missing", "no-projection")
        consent = null // single use
        val previous = ForegroundAudioService.Controller.currentMode
        val mode = if (previous?.microphone == true) ForegroundMode.MIC_AND_PLAYBACK else ForegroundMode.PLAYBACK
        Thread({
            try {
                // the mediaProjection foreground service must be running before the projection is created
                ForegroundAudioService.Controller.start(context, mode, null, null, null).get(5, TimeUnit.SECONDS)
                val projection = projectionManager.getMediaProjection(c.resultCode, c.data)
                    ?: throw IllegalStateException("The system refused the projection")
                val cap = Capture(projection, previous)
                capture = cap
                cap.begin()
                call.resolve(JSObject().put("sampleRate", PcmConvert.SAMPLE_RATE))
            } catch (e: Exception) {
                restoreService(previous)
                call.reject(e.message ?: "cannot start playback capture", "start-failed")
            }
        }, "dc-playback-start").start()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        capture?.end("stopped")
        call.resolve()
    }

    override fun handleOnDestroy() {
        capture?.end("stopped")
    }

    private fun restoreService(previous: ForegroundMode?) {
        when {
            previous == null -> ForegroundAudioService.Controller.stop(context)
            previous.projection -> ForegroundAudioService.Controller.start(context, ForegroundMode.MIC, null, null, null)
            else -> ForegroundAudioService.Controller.start(context, previous, null, null, null)
        }
    }

    private inner class Capture(private val projection: MediaProjection, private val previous: ForegroundMode?) {
        @Volatile private var running = true
        private var record: AudioRecord? = null
        private var thread: Thread? = null
        private val callback = object : MediaProjection.Callback() {
            override fun onStop() = end("revoked")
        }

        @SuppressLint("MissingPermission")
        fun begin() {
            projection.registerCallback(callback, main) // mandatory before capture on Android 14+
            val rate = CAPTURE_RATE
            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(rate)
                .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                .build()
            val config = AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build()
            val minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT)
            val rec = AudioRecord.Builder()
                .setAudioPlaybackCaptureConfig(config)
                .setAudioFormat(format)
                .setBufferSizeInBytes(maxOf(minBuf, rate / 5 * 4) * 2)
                .build()
            if (rec.state != AudioRecord.STATE_INITIALIZED) {
                rec.release()
                throw IllegalStateException("AudioRecord could not be initialised for playback capture")
            }
            record = rec
            rec.startRecording()
            thread = Thread({ loop(rec, rate) }, "dc-playback-capture").also { it.start() }
        }

        private fun loop(rec: AudioRecord, rate: Int) {
            val pipeline = PlaybackPipeline(rate, 2)
            val buf = ShortArray(rate / 50 * 2) // 20 ms stereo
            while (running) {
                val n = rec.read(buf, 0, buf.size)
                if (n < 0) {
                    end("error", "AudioRecord.read returned $n")
                    return
                }
                if (n == 0) continue
                for (chunk in pipeline.push(buf, n)) {
                    notifyListeners(
                        "audio",
                        JSObject().put("pcm16Base64", PcmConvert.pcm16ToBase64(chunk.samples)).put("startSample", chunk.startSample),
                    )
                }
            }
        }

        @Synchronized
        fun end(reason: String, message: String? = null) {
            if (!running) return
            running = false
            if (capture === this) capture = null
            try {
                record?.stop()
            } catch (_: IllegalStateException) {
            }
            record?.release()
            record = null
            try {
                projection.unregisterCallback(callback)
                projection.stop()
            } catch (_: Exception) {
            }
            restoreService(previous)
            val o = JSObject().put("reason", reason)
            if (message != null) o.put("message", message)
            notifyListeners("ended", o)
        }
    }

    private companion object {
        const val CAPTURE_RATE = 48_000
    }
}
