package com.github.lordvlad.deskconversations.logic

/** What the recognizer wrapper must do after an event of the platform `SpeechRecognizer`. */
data class RestartDecision(
    /** start listening again after this delay; `null` = do not restart (stopped or fatal) */
    val restartAfterMs: Long?,
    /** destroy and recreate the recognizer first (after errors that leave it in an unusable state) */
    val recreate: Boolean = false,
    val error: ErrorReport? = null,
    /** show `reconnecting` instead of `live` until the next ready-for-speech */
    val reconnecting: Boolean = false,
)

data class ErrorReport(val code: String, val message: String, val fatal: Boolean)

/**
 * Continuous-dictation restart state machine for `android.speech.SpeechRecognizer`, which stops after every
 * utterance, silence timeout or error. Pure logic: the wrapper feeds platform events in and executes the decision.
 *
 *  - results, silence (`SPEECH_TIMEOUT`, `NO_MATCH`) → quick restart, no failure counted
 *  - transient failures (audio, client, busy, network, server…) → exponential backoff, recreate where needed,
 *    non-fatal error reported once per streak, fatal after [maxConsecutiveFailures] without any progress
 *  - permission / language problems → fatal immediately
 *
 * A failure streak is cleared by real progress ([onPartial]/[onResult]); `onReady` alone does not clear it, otherwise
 * a recognizer that becomes ready and then fails instantly would retry forever at the minimum delay.
 */
class SpeechRestartPolicy(
    private val maxConsecutiveFailures: Int = 10,
    private val baseBackoffMs: Long = 250,
    private val maxBackoffMs: Long = 8_000,
    private val quickRestartMs: Long = 60,
) {
    private var stopped = false
    private var failures = 0
    private var reportedStreak = false

    val consecutiveFailures: Int get() = failures

    fun onStop() {
        stopped = true
    }

    fun onPartial() {
        failures = 0
        reportedStreak = false
    }

    /** A final result: the utterance is over, listen again. */
    fun onResult(): RestartDecision {
        onPartial()
        return if (stopped) RestartDecision(null) else RestartDecision(quickRestartMs)
    }

    /** The recognizer ended without a result or error (e.g. cancelled by the system). */
    fun onEndWithoutResult(): RestartDecision =
        if (stopped) RestartDecision(null) else RestartDecision(quickRestartMs)

    fun onError(code: Int): RestartDecision {
        if (stopped) return RestartDecision(null)
        return when (code) {
            ERROR_SPEECH_TIMEOUT, ERROR_NO_MATCH -> RestartDecision(quickRestartMs)
            ERROR_INSUFFICIENT_PERMISSIONS -> fatal("not-allowed", "Microphone permission is missing")
            ERROR_LANGUAGE_NOT_SUPPORTED -> fatal("language-not-supported", "The speech language is not supported")
            ERROR_LANGUAGE_UNAVAILABLE -> fatal("language-unavailable", "The language pack is not installed")
            ERROR_CANNOT_CHECK_SUPPORT, ERROR_CANNOT_LISTEN_TO_DOWNLOAD_EVENTS -> RestartDecision(quickRestartMs)
            ERROR_NETWORK_TIMEOUT, ERROR_NETWORK, ERROR_SERVER, ERROR_SERVER_DISCONNECTED, ERROR_TOO_MANY_REQUESTS ->
                transient("network", "The speech service could not be reached", recreate = code == ERROR_SERVER_DISCONNECTED)
            ERROR_RECOGNIZER_BUSY -> transient("busy", "The speech recognizer is busy", recreate = true)
            ERROR_AUDIO, ERROR_CLIENT -> transient("unknown", "The speech recognizer reported an internal error ($code)", recreate = true)
            else -> transient("unknown", "Unknown speech recognizer error ($code)", recreate = true)
        }
    }

    private fun fatal(code: String, message: String): RestartDecision {
        stopped = true
        return RestartDecision(null, error = ErrorReport(code, message, fatal = true))
    }

    private fun transient(code: String, message: String, recreate: Boolean): RestartDecision {
        failures++
        if (failures >= maxConsecutiveFailures) {
            stopped = true
            return RestartDecision(null, error = ErrorReport(code, message, fatal = true))
        }
        val first = !reportedStreak
        reportedStreak = true
        val delay = (baseBackoffMs shl (failures - 1).coerceAtMost(16)).coerceAtMost(maxBackoffMs)
        return RestartDecision(
            restartAfterMs = delay,
            recreate = recreate,
            error = if (first) ErrorReport(code, message, fatal = false) else null,
            reconnecting = true,
        )
    }

    companion object {
        // android.speech.SpeechRecognizer.ERROR_* (duplicated so this class stays JVM-testable)
        const val ERROR_NETWORK_TIMEOUT = 1
        const val ERROR_NETWORK = 2
        const val ERROR_AUDIO = 3
        const val ERROR_SERVER = 4
        const val ERROR_CLIENT = 5
        const val ERROR_SPEECH_TIMEOUT = 6
        const val ERROR_NO_MATCH = 7
        const val ERROR_RECOGNIZER_BUSY = 8
        const val ERROR_INSUFFICIENT_PERMISSIONS = 9
        const val ERROR_TOO_MANY_REQUESTS = 10
        const val ERROR_SERVER_DISCONNECTED = 11
        const val ERROR_LANGUAGE_NOT_SUPPORTED = 12
        const val ERROR_LANGUAGE_UNAVAILABLE = 13
        const val ERROR_CANNOT_CHECK_SUPPORT = 14
        const val ERROR_CANNOT_LISTEN_TO_DOWNLOAD_EVENTS = 15
    }
}

/** Segment keys: partials of one utterance share a key, every final starts the next one. */
class UtteranceKeys {
    private var index = 0
    val currentKey: String get() = "s$index"
    fun onFinal(): String = currentKey.also { index++ }
}

object LanguageMatch {
    private fun norm(tag: String) = tag.replace('_', '-').lowercase()

    /** exact (case/underscore-insensitive) match first, otherwise same primary language (`de` ↔ `de-AT`). */
    fun contains(available: Collection<String>, wanted: String): Boolean {
        val w = norm(wanted)
        val set = available.map(::norm)
        if (w in set) return true
        val primary = w.substringBefore('-')
        return set.any { it == primary || it.substringBefore('-') == primary && !w.contains('-') }
    }
}
