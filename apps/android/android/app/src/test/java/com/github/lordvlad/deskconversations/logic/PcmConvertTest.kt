package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PcmConvertTest {
    @Test
    fun base64RoundTripIsLittleEndian() {
        val samples = shortArrayOf(0, 1, -1, 32767, -32768, 0x1234)
        val bytes = PcmConvert.pcm16ToBytes(samples)
        assertEquals(0x34.toByte(), bytes[10]) // 0x1234 → 34 12
        assertEquals(0x12.toByte(), bytes[11])
        assertArrayEquals(samples, PcmConvert.base64ToPcm16(PcmConvert.pcm16ToBase64(samples)))
    }

    @Test
    fun partialSliceEncodesOnlyTheSlice() {
        val samples = shortArrayOf(9, 8, 7, 6)
        assertArrayEquals(shortArrayOf(8, 7), PcmConvert.base64ToPcm16(PcmConvert.pcm16ToBase64(samples, 1, 2)))
    }

    @Test
    fun oddTrailingByteIsDropped() {
        assertArrayEquals(shortArrayOf(0x0201), PcmConvert.bytesToPcm16(byteArrayOf(1, 2, 3)))
    }

    @Test
    fun floatConversionClampsAndNormalises() {
        assertArrayEquals(floatArrayOf(0f, 0.5f, -1f), PcmConvert.pcm16ToFloat(shortArrayOf(0, 16384, -32768)), 1e-6f)
        assertArrayEquals(shortArrayOf(0, 32767, -32767), PcmConvert.floatToPcm16(floatArrayOf(0f, 3f, -3f)))
        val back = PcmConvert.floatToPcm16(PcmConvert.pcm16ToFloat(shortArrayOf(1000, -2000, 12345)))
        assertArrayEquals(shortArrayOf(1000, -2000, 12345), back)
    }

    @Test
    fun stereoDownmixAverages() {
        assertArrayEquals(shortArrayOf(50, -10, 32767), PcmConvert.downmixStereo(shortArrayOf(100, 0, -20, 0, 32767, 32767)))
    }

    @Test
    fun rmsOfFullScaleSquareIsOne() {
        assertEquals(1.0, PcmConvert.rms(ShortArray(100) { -32768 }), 1e-9)
        assertEquals(0.0, PcmConvert.rms(ShortArray(0)), 0.0)
    }

    @Test
    fun resamplerIdentityCopies() {
        val input = shortArrayOf(1, 2, 3)
        assertArrayEquals(input, LinearResampler(16_000, 16_000).process(input))
    }

    @Test
    fun resamplerDownsamples48kTo16kKeepingToneAndLength() {
        val rs = LinearResampler(48_000, 16_000)
        val tone = ShortArray(4800) { (10_000 * Math.sin(2 * Math.PI * 440 * it / 48_000)).toInt().toShort() }
        val out = rs.process(tone)
        assertTrue("expected ≈1600 samples, got ${out.size}", out.size in 1598..1600)
        // the 440 Hz tone survives with its amplitude (box filter attenuates slightly)
        val peak = out.maxOf { it.toInt() }
        assertTrue("peak $peak", peak in 9_000..10_100)
    }

    @Test
    fun resamplerIsSeamlessAcrossChunks() {
        val whole = ShortArray(9600) { (8_000 * Math.sin(2 * Math.PI * 300 * it / 48_000)).toInt().toShort() }
        val a = LinearResampler(48_000, 16_000).process(whole)
        val rs = LinearResampler(48_000, 16_000)
        val parts = rs.process(whole.copyOfRange(0, 3000)) + rs.process(whole.copyOfRange(3000, 9600))
        assertEquals(a.size, parts.size)
        assertArrayEquals(a, parts)
    }

    @Test
    fun resamplerUpsamples8kTo16k() {
        val out = LinearResampler(8_000, 16_000).process(shortArrayOf(0, 100, 200, 300))
        assertArrayEquals(shortArrayOf(0, 50, 100, 150, 200, 250), out)
    }
}
