package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SegmentTrackerTest {
    private val sr = PcmConvert.SAMPLE_RATE

    @Test
    fun interimMapsFirstTokenToStartAndTracksTheLiveEdge() {
        val t = SegmentTracker()
        t.onAudio(2 * sr)
        val u = t.interim("hello", floatArrayOf(0.5f, 0.8f))!!
        assertEquals("s1", u.segKey)
        assertEquals(false, u.isFinal)
        assertEquals(500L, u.startMs)
        assertEquals(2000L, u.endMs)
        assertEquals(8000L, u.speechStartSample)
    }

    @Test
    fun interimDeduplicatesAndSkipsBlank() {
        val t = SegmentTracker()
        t.onAudio(sr)
        assertNull(t.interim("   ", floatArrayOf()))
        assertNotNull(t.interim("hi", floatArrayOf(0.1f)))
        t.onAudio(sr / 10)
        assertNull(t.interim(" hi ", floatArrayOf(0.1f)))
        assertEquals("hi there", t.interim("hi there", floatArrayOf(0.1f, 0.6f))!!.text)
    }

    @Test
    fun endpointFinalisesAndOpensTheNextSegmentRelativeToTheReset() {
        val t = SegmentTracker()
        t.onAudio(3 * sr)
        val f = t.endpoint("hello world", floatArrayOf(0.5f, 1.0f, 1.4f))!!
        assertEquals("s1", f.segKey)
        assertTrue(f.isFinal)
        assertEquals(500L, f.startMs)
        assertEquals(1640L, f.endMs) // last token start + 0.24 s tail
        assertEquals(1140L, f.speechMs)
        assertEquals(8000L, f.speechStartSample)
        assertEquals(26240L, f.speechEndSample)

        assertEquals("s2", t.segKey)
        assertEquals(3L * sr, t.segmentOriginSample)
        t.onAudio(sr)
        val next = t.interim("hello world", floatArrayOf(0.2f))!! // same text again: new segment, so not a duplicate
        assertEquals("s2", next.segKey)
        assertEquals(3200L, next.startMs) // 3 s origin + 0.2 s
        assertEquals(4000L, next.endMs)
    }

    @Test
    fun silenceEndpointConsumesNoSegmentKeyButMovesTheOrigin() {
        val t = SegmentTracker()
        t.onAudio(3 * sr)
        assertNull(t.endpoint("", floatArrayOf()))
        assertEquals("s1", t.segKey)
        assertEquals(3L * sr, t.segmentOriginSample)
        t.onAudio(sr)
        assertEquals(3000L, t.interim("x", floatArrayOf(0f))!!.startMs)
    }

    @Test
    fun missingOrImplausibleTimestampsFallBackToTheWholeSegment() {
        val t = SegmentTracker()
        t.onAudio(sr)
        val none = t.endpoint("a", floatArrayOf())!!
        assertEquals(0L, none.speechStartSample)
        assertEquals(sr.toLong(), none.speechEndSample)

        t.onAudio(sr)
        // 30 s timestamp inside a 1 s segment: not relative to the segment, so ignored
        val absolute = t.endpoint("b", floatArrayOf(29f, 30f))!!
        assertEquals(sr.toLong(), absolute.speechStartSample)
        assertEquals(2L * sr, absolute.speechEndSample)
        assertEquals(1000L, absolute.speechMs)
    }

    @Test
    fun speechEndNeverExceedsFedAudio() {
        val t = SegmentTracker()
        t.onAudio(sr)
        val f = t.endpoint("late", floatArrayOf(0.95f, 1.0f))!!
        assertEquals(sr.toLong(), f.speechEndSample)
        assertTrue(f.speechEndSample >= f.speechStartSample)
    }

    @Test
    fun utteranceBufferSlicesByAbsoluteIndex() {
        val b = UtteranceBuffer(10)
        b.append(FloatArray(8) { it.toFloat() })
        assertArrayEquals(floatArrayOf(2f, 3f, 4f), b.slice(2, 5), 0f)
        assertEquals(0L, b.startSample)
        assertEquals(8L, b.endSample)
    }

    @Test
    fun utteranceBufferWrapsAndForgetsOldestSamples() {
        val b = UtteranceBuffer(10)
        b.append(FloatArray(8) { it.toFloat() })
        b.append(FloatArray(8) { (8 + it).toFloat() }) // total 16, retains 6..15
        assertEquals(6L, b.startSample)
        assertEquals(16L, b.endSample)
        assertArrayEquals(FloatArray(10) { (6 + it).toFloat() }, b.slice(0, 16), 0f)
        assertArrayEquals(floatArrayOf(6f, 7f), b.slice(2, 8), 0f)
        assertEquals(0, b.slice(0, 5).size) // entirely forgotten
        assertEquals(0, b.slice(20, 30).size) // in the future
    }

    @Test
    fun utteranceBufferKeepsOnlyTheNewestWhenOneChunkExceedsCapacity() {
        val b = UtteranceBuffer(10)
        b.append(FloatArray(3) { -1f })
        b.append(FloatArray(25) { it.toFloat() })
        assertEquals(28L, b.endSample)
        assertEquals(18L, b.startSample)
        assertArrayEquals(FloatArray(10) { (15 + it).toFloat() }, b.slice(18, 28), 0f)
    }

    @Test
    fun utteranceBufferMemoryIsBounded() {
        val b = UtteranceBuffer(20 * sr)
        repeat(60) { b.append(FloatArray(sr)) } // 60 s of audio
        assertEquals(20L * sr, b.endSample - b.startSample)
        assertEquals(20 * sr, b.slice(0, Long.MAX_VALUE).size)
    }
}
