package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HapticPatternTest {
    @Test
    fun webPatternGetsALeadingZeroDelay() {
        val w = HapticPattern.toWaveform(listOf(200, 100, 200))!!
        assertArrayEquals(longArrayOf(0, 200, 100, 200), w.timings)
        assertArrayEquals(intArrayOf(0, 255, 0, 255), w.amplitudes)
    }

    @Test
    fun amplitudesApplyToVibrateEntriesOnly() {
        val w = HapticPattern.toWaveform(listOf(50, 50, 50), listOf(10, 300))!!
        assertArrayEquals(intArrayOf(0, 10, 0, 255), w.amplitudes) // 300 clamps to 255
    }

    @Test
    fun negativeDurationsBecomeZeroAndSilentPatternsAreRejected() {
        assertNull(HapticPattern.toWaveform(listOf(0, 0)))
        assertNull(HapticPattern.toWaveform(emptyList()))
        assertArrayEquals(longArrayOf(0, 0, 40), HapticPattern.toWaveform(listOf(-5, 40))!!.timings)
    }

    @Test
    fun totalDurationIsCapped() {
        val w = HapticPattern.toWaveform(listOf(8_000, 1_000, 8_000, 500))!!
        assertEquals(HapticPattern.MAX_TOTAL_MS, w.timings.sum())
        assertEquals(1_000L, w.timings.last()) // truncated 2nd vibration (10 000 − 8 000 − 1 000)
    }
}
