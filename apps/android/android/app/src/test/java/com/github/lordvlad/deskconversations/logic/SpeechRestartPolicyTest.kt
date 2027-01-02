package com.github.lordvlad.deskconversations.logic

import com.github.lordvlad.deskconversations.logic.SpeechRestartPolicy.Companion as E
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechRestartPolicyTest {
    @Test
    fun resultRestartsQuicklyAndClearsFailures() {
        val p = SpeechRestartPolicy()
        p.onError(E.ERROR_NETWORK)
        p.onError(E.ERROR_NETWORK)
        assertEquals(2, p.consecutiveFailures)
        assertEquals(60L, p.onResult().restartAfterMs)
        assertEquals(0, p.consecutiveFailures)
    }

    @Test
    fun silenceIsNotAFailureAndNeverEscalates() {
        val p = SpeechRestartPolicy(maxConsecutiveFailures = 3)
        repeat(50) {
            val d = p.onError(if (it % 2 == 0) E.ERROR_SPEECH_TIMEOUT else E.ERROR_NO_MATCH)
            assertEquals(60L, d.restartAfterMs)
            assertNull(d.error)
        }
        assertEquals(0, p.consecutiveFailures)
    }

    @Test
    fun backoffDoublesUpToTheCap() {
        val p = SpeechRestartPolicy(maxConsecutiveFailures = 100)
        val delays = (1..8).map { p.onError(E.ERROR_NETWORK).restartAfterMs }
        assertEquals(listOf(250L, 500L, 1000L, 2000L, 4000L, 8000L, 8000L, 8000L), delays)
    }

    @Test
    fun transientErrorIsReportedOncePerStreakThenFatalAtTheLimit() {
        val p = SpeechRestartPolicy(maxConsecutiveFailures = 4)
        val first = p.onError(E.ERROR_NETWORK)
        assertEquals(ErrorReport("network", "The speech service could not be reached", false), first.error)
        assertTrue(first.reconnecting)
        assertNull(p.onError(E.ERROR_NETWORK).error)
        assertNull(p.onError(E.ERROR_NETWORK).error)
        val last = p.onError(E.ERROR_NETWORK)
        assertNull(last.restartAfterMs)
        assertTrue(last.error!!.fatal)
        // after a fatal the machine stays stopped
        assertNull(p.onResult().restartAfterMs)
    }

    @Test
    fun progressStartsANewStreakThatReportsAgain() {
        val p = SpeechRestartPolicy()
        assertNotNull(p.onError(E.ERROR_NETWORK).error)
        assertNull(p.onError(E.ERROR_NETWORK).error)
        p.onPartial()
        val d = p.onError(E.ERROR_NETWORK)
        assertNotNull(d.error)
        assertEquals(250L, d.restartAfterMs)
    }

    @Test
    fun permissionAndLanguageErrorsAreFatalImmediately() {
        assertEquals("not-allowed", SpeechRestartPolicy().onError(E.ERROR_INSUFFICIENT_PERMISSIONS).error!!.code)
        assertEquals("language-not-supported", SpeechRestartPolicy().onError(E.ERROR_LANGUAGE_NOT_SUPPORTED).error!!.code)
        val d = SpeechRestartPolicy().onError(E.ERROR_LANGUAGE_UNAVAILABLE)
        assertEquals("language-unavailable", d.error!!.code)
        assertTrue(d.error!!.fatal)
        assertNull(d.restartAfterMs)
    }

    @Test
    fun busyAndClientErrorsRecreateTheRecognizer() {
        assertTrue(SpeechRestartPolicy().onError(E.ERROR_RECOGNIZER_BUSY).recreate)
        assertTrue(SpeechRestartPolicy().onError(E.ERROR_CLIENT).recreate)
        assertTrue(SpeechRestartPolicy().onError(E.ERROR_AUDIO).recreate)
        assertFalse(SpeechRestartPolicy().onError(E.ERROR_NETWORK).recreate)
    }

    @Test
    fun nothingRestartsAfterStop() {
        val p = SpeechRestartPolicy()
        p.onStop()
        assertNull(p.onResult().restartAfterMs)
        assertNull(p.onError(E.ERROR_NO_MATCH).restartAfterMs)
        assertNull(p.onEndWithoutResult().restartAfterMs)
    }

    @Test
    fun segmentKeysAdvanceOnlyOnFinal() {
        val s = UtteranceKeys()
        assertEquals("s0", s.currentKey)
        assertEquals("s0", s.currentKey)
        assertEquals("s0", s.onFinal())
        assertEquals("s1", s.currentKey)
    }

    @Test
    fun languageMatchingIgnoresCaseAndSeparatorsAndFallsBackToThePrimaryLanguage() {
        assertTrue(LanguageMatch.contains(listOf("en-US", "de-DE"), "de_de"))
        assertTrue(LanguageMatch.contains(listOf("de-DE"), "de"))
        assertTrue(LanguageMatch.contains(listOf("de"), "de-AT"))
        assertFalse(LanguageMatch.contains(listOf("de-DE"), "de-AT"))
        assertFalse(LanguageMatch.contains(listOf("en-US"), "de-DE"))
        assertFalse(LanguageMatch.contains(emptyList(), "de"))
    }
}
