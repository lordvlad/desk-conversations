package com.github.lordvlad.deskconversations.plugins

import android.Manifest
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.github.lordvlad.deskconversations.logic.LanguageMatch
import com.github.lordvlad.deskconversations.logic.RestartDecision
import com.github.lordvlad.deskconversations.logic.UtteranceKeys
import com.github.lordvlad.deskconversations.logic.SpeechRestartPolicy

/**
 * Continuous dictation on top of the platform `SpeechRecognizer`. The recognizer ends after every utterance; a
 * [SpeechRestartPolicy] decides how to restart. Everything touching the recognizer runs on the main thread.
 */
@CapacitorPlugin(
    name = "NativeSpeechRecognizer",
    permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")],
)
class NativeSpeechRecognizerPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var policy: SpeechRestartPolicy? = null
    private var segments = UtteranceKeys()
    private var config: StartConfig? = null
    private var restartRunnable: Runnable? = null
    private var active = false
    private var beep: BeepSuppressor? = null

    private data class StartConfig(
        val language: String,
        val preferOffline: Boolean,
        val onDeviceOnly: Boolean,
        val suppressBeep: Boolean,
        val vocabulary: List<String>,
    )

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        val ctx = context
        val available = SpeechRecognizer.isRecognitionAvailable(ctx)
        val onDevice = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)
        call.resolve(JSObject().put("available", available || onDevice).put("onDevice", onDevice).put("apiLevel", Build.VERSION.SDK_INT))
    }

    @PluginMethod
    fun checkSupport(call: PluginCall) {
        val language = call.getString("language") ?: return call.reject("language is required", "invalid-argument")
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return call.resolve(JSObject().put("onDevice", "unknown").put("online", "unknown"))
        }
        main.post {
            val rec = try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
                } else {
                    SpeechRecognizer.createSpeechRecognizer(context)
                }
            } catch (e: Exception) {
                call.resolve(JSObject().put("onDevice", "unknown").put("online", "unknown"))
                return@post
            }
            rec.checkRecognitionSupport(
                recognizerIntent(language, preferOffline = false, vocabulary = emptyList()),
                context.mainExecutor,
                object : RecognitionSupportCallback {
                    override fun onSupportResult(s: RecognitionSupport) {
                        val onDevice = when {
                            LanguageMatch.contains(s.installedOnDeviceLanguages, language) -> "supported"
                            LanguageMatch.contains(s.pendingOnDeviceLanguages, language) -> "downloading"
                            LanguageMatch.contains(s.supportedOnDeviceLanguages, language) -> "downloadable"
                            else -> "unsupported"
                        }
                        val online = if (s.onlineLanguages.isEmpty()) "unknown"
                        else if (LanguageMatch.contains(s.onlineLanguages, language)) "supported" else "unsupported"
                        rec.destroy()
                        call.resolve(JSObject().put("onDevice", onDevice).put("online", online))
                    }

                    override fun onError(error: Int) {
                        rec.destroy()
                        call.resolve(JSObject().put("onDevice", "unknown").put("online", "unknown"))
                    }
                },
            )
        }
    }

    @PluginMethod
    fun downloadModel(call: PluginCall) {
        val language = call.getString("language") ?: return call.reject("language is required", "invalid-argument")
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return call.reject("On-device language packs need Android 13", "unsupported")
        }
        main.post {
            try {
                val rec = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
                } else {
                    SpeechRecognizer.createSpeechRecognizer(context)
                }
                rec.triggerModelDownload(recognizerIntent(language, preferOffline = true, vocabulary = emptyList()))
                // the download runs in the recognition service; the recognizer object is no longer needed
                main.postDelayed({ rec.destroy() }, 2_000)
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: "download failed", "unknown")
            }
        }
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            return call.reject("Microphone permission is missing", "not-allowed")
        }
        val language = call.getString("language") ?: return call.reject("language is required", "invalid-argument")
        val vocab = try {
            (call.getArray("vocabulary") ?: JSArray()).toList<String>()
        } catch (_: org.json.JSONException) {
            emptyList()
        }
        val cfg = StartConfig(
            language,
            call.getBoolean("preferOffline", false) == true,
            call.getBoolean("onDeviceOnly", false) == true,
            call.getBoolean("suppressBeep", true) == true,
            vocab,
        )
        main.post {
            if (!SpeechRecognizer.isRecognitionAvailable(context) &&
                !(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context))
            ) {
                return@post call.reject("No speech recognition service is installed", "no-recognizer")
            }
            if (cfg.onDeviceOnly && !(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context))) {
                return@post call.reject("On-device recognition is not available on this device", "language-unavailable")
            }
            teardown()
            config = cfg
            policy = SpeechRestartPolicy()
            segments = UtteranceKeys()
            active = true
            beep = if (cfg.suppressBeep) BeepSuppressor(context.getSystemService(Context.AUDIO_SERVICE) as AudioManager) else null
            emitStatus("connecting")
            listen()
            call.resolve()
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        main.post {
            teardown()
            call.resolve()
        }
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(intent)
            call.resolve()
        } catch (e: Exception) {
            call.reject(e.message ?: "cannot open settings", "unknown")
        }
    }

    override fun handleOnDestroy() {
        main.post { teardown() }
    }

    // ───────────── recognizer lifecycle (main thread) ─────────────

    private fun recognizerIntent(language: String, preferOffline: Boolean, vocabulary: List<String>): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, preferOffline)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
            // keep the utterance open through short pauses; lectures and slow speakers get cut off otherwise
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2_500L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2_000L)
            if (vocabulary.isNotEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(vocabulary.take(100)))
            }
        }

    private fun createRecognizer(cfg: StartConfig): SpeechRecognizer {
        val r = if (cfg.onDeviceOnly && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        } else {
            SpeechRecognizer.createSpeechRecognizer(context)
        }
        r.setRecognitionListener(listener)
        return r
    }

    private fun listen() {
        val cfg = config ?: return
        if (!active) return
        beep?.mute()
        val rec = recognizer ?: createRecognizer(cfg).also { recognizer = it }
        try {
            rec.startListening(recognizerIntent(cfg.language, cfg.preferOffline || cfg.onDeviceOnly, cfg.vocabulary))
        } catch (e: Exception) {
            apply(policy!!.onError(SpeechRestartPolicy.ERROR_CLIENT))
        }
    }

    private fun apply(d: RestartDecision) {
        d.error?.let { emitError(it.code, it.message, it.fatal) }
        if (d.restartAfterMs == null) {
            if (d.error?.fatal == true) teardown()
            return
        }
        if (d.reconnecting) emitStatus("reconnecting")
        if (d.recreate) {
            recognizer?.destroy()
            recognizer = null
        }
        restartRunnable?.let(main::removeCallbacks)
        val r = Runnable { listen() }
        restartRunnable = r
        main.postDelayed(r, d.restartAfterMs)
    }

    private fun teardown() {
        active = false
        policy?.onStop()
        restartRunnable?.let(main::removeCallbacks)
        restartRunnable = null
        beep?.restoreNow()
        beep = null
        recognizer?.let {
            try {
                it.cancel()
                it.destroy()
            } catch (_: Exception) {
            }
        }
        recognizer = null
        if (config != null) emitStatus("closed")
        config = null
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: android.os.Bundle?) {
            emitStatus("live")
            beep?.unmuteSoon(main)
        }

        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {
            beep?.mute() // the end-of-speech earcon plays now; unmuted again when the next listen is ready
        }

        override fun onError(error: Int) {
            val p = policy ?: return
            apply(p.onError(error))
        }

        override fun onResults(results: android.os.Bundle?) {
            val p = policy ?: return
            val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
            val confidence = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)?.firstOrNull()
            val key = segments.currentKey
            if (text.isNotEmpty()) {
                emitResult(key, text, true, confidence)
                segments.onFinal()
            }
            apply(p.onResult())
        }

        override fun onPartialResults(partialResults: android.os.Bundle?) {
            val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
            if (text.isEmpty()) return
            policy?.onPartial()
            emitResult(segments.currentKey, text, false, null)
        }

        override fun onEvent(eventType: Int, params: android.os.Bundle?) {}
    }

    private fun emitResult(key: String, text: String, final: Boolean, confidence: Float?) {
        val o = JSObject().put("segKey", key).put("text", text).put("isFinal", final)
        if (confidence != null && confidence >= 0f) o.put("confidence", confidence.toDouble())
        notifyListeners("result", o)
    }

    private fun emitStatus(state: String) = notifyListeners("status", JSObject().put("state", state))

    private fun emitError(code: String, message: String, fatal: Boolean) =
        notifyListeners("error", JSObject().put("code", code).put("message", message).put("fatal", fatal))
}

/**
 * Best-effort silencing of the recognizer start/stop earcons. They are played on the music/notification/system
 * streams depending on the recognition service, so those are muted only around (re)starts and restored once the
 * recognizer is ready again. Streams the app may not touch (Do-Not-Disturb policy) are skipped silently.
 */
class BeepSuppressor(private val audio: AudioManager) {
    private val streams = intArrayOf(AudioManager.STREAM_MUSIC, AudioManager.STREAM_NOTIFICATION, AudioManager.STREAM_SYSTEM)
    private val muted = HashSet<Int>()
    private var unmute: Runnable? = null

    fun mute() {
        unmute = null
        for (s in streams) {
            if (s in muted || audio.isStreamMute(s)) continue
            try {
                audio.adjustStreamVolume(s, AudioManager.ADJUST_MUTE, 0)
                muted += s
            } catch (_: SecurityException) {
            }
        }
    }

    fun unmuteSoon(handler: Handler) {
        val r = Runnable { restoreNow() }
        unmute = r
        handler.postDelayed({ if (unmute === r) r.run() }, 350)
    }

    fun restoreNow() {
        for (s in muted) {
            try {
                audio.adjustStreamVolume(s, AudioManager.ADJUST_UNMUTE, 0)
            } catch (_: SecurityException) {
            }
        }
        muted.clear()
    }
}
