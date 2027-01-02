package com.github.lordvlad.deskconversations.logic

import com.google.cloud.speech.v2.ExplicitDecodingConfig
import com.google.cloud.speech.v2.StreamingRecognizeRequest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class GoogleSttRequestsTest {
    private val path = "projects/p1/locations/global/recognizers/_"

    @Test
    fun configIsTheFirstMessageWithRecognizerAndExplicitLinear16() {
        val req = GoogleSttRequests.config(path, "de-DE", "chirp_2")
        assertEquals(StreamingRecognizeRequest.StreamingRequestCase.STREAMING_CONFIG, req.streamingRequestCase)
        assertEquals(path, req.recognizer)
        assertFalse("config message must not carry audio", req.hasAudio())
        val cfg = req.streamingConfig
        assertTrue(cfg.streamingFeatures.interimResults)
        val rec = cfg.config
        assertEquals(listOf("de-DE"), rec.languageCodesList)
        assertEquals("chirp_2", rec.model)
        assertTrue(rec.features.enableAutomaticPunctuation)
        assertTrue(rec.hasExplicitDecodingConfig())
        val dec = rec.explicitDecodingConfig
        assertEquals(ExplicitDecodingConfig.AudioEncoding.LINEAR16, dec.encoding)
        assertEquals(16_000, dec.sampleRateHertz)
        assertEquals(1, dec.audioChannelCount)
    }

    @Test
    fun blankModelFallsBackToDefaultAndLanguageIsTrimmed() {
        val rec = GoogleSttRequests.config(path, " en-US ", "  ").streamingConfig.config
        assertEquals(GoogleSttRequests.DEFAULT_MODEL, rec.model)
        assertEquals(listOf("en-US"), rec.languageCodesList)
    }

    @Test
    fun configRejectsBlankLanguage() {
        try {
            GoogleSttRequests.config(path, " ", "long")
            fail("expected IllegalArgumentException")
        } catch (_: IllegalArgumentException) {
        }
    }

    @Test
    fun audioMessageCarriesOnlyAudio() {
        val bytes = byteArrayOf(1, 2, 3, 4)
        val req = GoogleSttRequests.audio(bytes)
        assertEquals(StreamingRecognizeRequest.StreamingRequestCase.AUDIO, req.streamingRequestCase)
        assertArrayEquals(bytes, req.audio.toByteArray())
        assertEquals("", req.recognizer)
        assertFalse(req.hasStreamingConfig())
    }

    @Test
    fun chunkAudioSplitsAtEvenBoundariesAndPreservesAllSamples() {
        val input = ByteArray(10_001) { (it % 251).toByte() } // odd length: last byte is a half sample
        val chunks = GoogleSttRequests.chunkAudio(input, max = 4_001) // odd max is rounded down to 4000
        assertEquals(listOf(4_000, 4_000, 2_000), chunks.map { it.size })
        val joined = chunks.fold(ByteArray(0)) { acc, c -> acc + c }
        assertArrayEquals(input.copyOf(10_000), joined)
    }

    @Test
    fun chunkAudioDefaultStaysBelowServiceLimit() {
        val chunks = GoogleSttRequests.chunkAudio(ByteArray(100_000))
        assertTrue(chunks.all { it.size <= GoogleSttRequests.MAX_AUDIO_CHUNK_BYTES })
        assertTrue(GoogleSttRequests.MAX_AUDIO_CHUNK_BYTES < 25_600)
        assertEquals(100_000, chunks.sumOf { it.size })
    }

    @Test
    fun chunkAudioSmallAndDegenerateInputs() {
        val small = byteArrayOf(1, 2, 3, 4)
        assertEquals(1, GoogleSttRequests.chunkAudio(small).size)
        assertTrue(GoogleSttRequests.chunkAudio(ByteArray(0)).isEmpty())
        assertTrue("a single stray byte is not a sample", GoogleSttRequests.chunkAudio(byteArrayOf(7)).isEmpty())
        try {
            GoogleSttRequests.chunkAudio(small, max = 1)
            fail("expected IllegalArgumentException")
        } catch (_: IllegalArgumentException) {
        }
    }
}
