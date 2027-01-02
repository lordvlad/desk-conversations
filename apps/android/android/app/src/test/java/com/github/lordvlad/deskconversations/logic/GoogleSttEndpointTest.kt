package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class GoogleSttEndpointTest {
    @Test
    fun hostPerLocation() {
        assertEquals("speech.googleapis.com", GoogleSttEndpoint.host("global"))
        assertEquals("speech.googleapis.com", GoogleSttEndpoint.host(""))
        assertEquals("us-speech.googleapis.com", GoogleSttEndpoint.host("us"))
        assertEquals("europe-west4-speech.googleapis.com", GoogleSttEndpoint.host(" Europe-West4 "))
        assertEquals("eu-speech.googleapis.com", GoogleSttEndpoint.host("eu"))
    }

    @Test
    fun hostRejectsInjection() {
        for (bad in listOf("evil.com/x", "us@host", "a b", "-us", "us:443")) {
            expectInvalid { GoogleSttEndpoint.host(bad) }
        }
    }

    @Test
    fun recognizerPathBuildsImplicitAndNamed() {
        assertEquals("projects/my-proj/locations/us/recognizers/_", GoogleSttEndpoint.recognizerPath("my-proj", "us", "_"))
        assertEquals("projects/my-proj/locations/us/recognizers/_", GoogleSttEndpoint.recognizerPath("my-proj", "us", "  "))
        assertEquals(
            "projects/my-proj/locations/global/recognizers/lecture-de",
            GoogleSttEndpoint.recognizerPath("my-proj", "", "lecture-de"),
        )
        assertEquals("projects/123456789/locations/eu/recognizers/_", GoogleSttEndpoint.recognizerPath("123456789", "eu", "_"))
    }

    @Test
    fun fullRecognizerPathMustMatchProjectAndLocation() {
        val full = "projects/p1/locations/us/recognizers/r1"
        assertEquals(full, GoogleSttEndpoint.recognizerPath("p1", "us", full))
        expectInvalid { GoogleSttEndpoint.recognizerPath("p2", "us", full) }
        expectInvalid { GoogleSttEndpoint.recognizerPath("p1", "eu", full) }
        expectInvalid { GoogleSttEndpoint.recognizerPath("p1", "us", "projects/p1/locations/us/recognizers/r1/extra") }
    }

    @Test
    fun invalidIdsAreRejected() {
        expectInvalid { GoogleSttEndpoint.recognizerPath("", "us", "_") }
        expectInvalid { GoogleSttEndpoint.recognizerPath("a/b", "us", "_") }
        expectInvalid { GoogleSttEndpoint.recognizerPath("p1", "us", "Upper") }
        expectInvalid { GoogleSttEndpoint.recognizerPath("p1", "us", "-lead") }
        expectInvalid { GoogleSttEndpoint.recognizerPath("p1", "us", "trail-") }
    }

    private fun expectInvalid(block: () -> Unit) {
        try {
            block()
            fail("expected IllegalArgumentException")
        } catch (_: IllegalArgumentException) {
        }
    }
}
