package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackPipelineTest {
    @Test
    fun chunkerEmitsExactChunksWithAbsoluteStartIndexAndKeepsTheRemainder() {
        val c = PcmChunker(chunkSamples = 4)
        assertTrue(c.push(shortArrayOf(1, 2, 3)).isEmpty())
        val out = c.push(shortArrayOf(4, 5, 6, 7, 8, 9, 10))
        assertEquals(2, out.size)
        assertEquals(listOf<Short>(1, 2, 3, 4), out[0].samples.toList())
        assertEquals(0L, out[0].startSample)
        assertEquals(listOf<Short>(5, 6, 7, 8), out[1].samples.toList())
        assertEquals(4L, out[1].startSample)
        assertEquals(2, c.pendingSamples)
        assertEquals(8L, c.push(shortArrayOf(11, 12)).single().startSample)
    }

    @Test
    fun stereo48kBecomes100msMonoChunksAt16k() {
        val p = PlaybackPipeline(48_000, 2)
        // 1 s of stereo 48 kHz in 20 ms device reads (960 frames = 1920 samples)
        val chunks = (0 until 50).flatMap { p.push(ShortArray(1920) { 1000 }) }
        assertTrue("got ${chunks.size}", chunks.size in 9..10)
        assertTrue(chunks.all { it.samples.size == 1600 })
        assertEquals(1600L, chunks[1].startSample)
        assertTrue(chunks[2].samples.all { it.toInt() == 1000 })
    }

    @Test
    fun oddInterleavedLengthDropsTheDanglingSample() {
        val p = PlaybackPipeline(16_000, 2)
        val out = p.push(ShortArray(3201) { 5 }) // 1600 frames + 1 stray sample
        assertEquals(1, out.size)
        assertEquals(1600, out[0].samples.size)
    }
}
