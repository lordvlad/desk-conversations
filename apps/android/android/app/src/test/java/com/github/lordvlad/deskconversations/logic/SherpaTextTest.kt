package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class SherpaTextTest {
    @Test
    fun upperCaseVocabularyIsDetectedIgnoringSpecialTokens() {
        val en = "<blk> 0\n<sos/eos> 1\n<unk> 2\nS 3\n▁THE 4\n▁A 5\nT 6\n"
        assertTrue(SherpaText.isUppercaseOnlyVocabulary(en))
    }

    @Test
    fun mixedOrLowerCaseVocabularyIsLeftAlone() {
        val de = "<blk> 0\n<sos/eos> 1\n<unk> 2\n▁ 3\nt 4\ne 5\n▁diese 102\n"
        assertFalse(SherpaText.isUppercaseOnlyVocabulary(de))
        assertFalse(SherpaText.isUppercaseOnlyVocabulary(""))
        assertFalse(SherpaText.isUppercaseOnlyVocabulary("<blk> 0\n<unk> 1\n"))
    }

    @Test
    fun sentenceCaseRestoresPronounIAndFirstLetter() {
        assertEquals("Hello I'm here and I think so", SherpaText.sentenceCase("HELLO I'M HERE AND I THINK SO"))
        assertEquals("", SherpaText.sentenceCase(""))
        assertEquals("Ok", SherpaText.sentenceCase("OK"))
    }

    @Test
    fun sentenceCaseCapitalisesTheFirstLetterAfterDigits() {
        assertEquals("3 Apples", SherpaText.sentenceCase("3 APPLES"))
    }

    @Test
    fun embeddingCodecIsFloat32LittleEndian() {
        val bytes = Base64.getDecoder().decode(EmbeddingCodec.toBase64(floatArrayOf(1f)))
        assertArrayEquals(byteArrayOf(0x00, 0x00, 0x80.toByte(), 0x3F), bytes)
    }

    @Test
    fun embeddingCodecRoundTrips() {
        val v = floatArrayOf(0.25f, -3.5f, 1e-7f, 123456.78f)
        assertArrayEquals(v, EmbeddingCodec.fromBase64(EmbeddingCodec.toBase64(v)), 0f)
    }
}
