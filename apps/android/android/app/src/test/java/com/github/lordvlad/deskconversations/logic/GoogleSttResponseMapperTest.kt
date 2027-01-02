package com.github.lordvlad.deskconversations.logic

import com.google.cloud.speech.v2.SpeechRecognitionAlternative
import com.google.cloud.speech.v2.StreamingRecognitionResult
import com.google.cloud.speech.v2.StreamingRecognizeResponse
import com.google.cloud.speech.v2.WordInfo
import com.google.protobuf.Duration
import io.grpc.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private fun result(
    text: String,
    isFinal: Boolean,
    endMs: Long = 0,
    stability: Float = 0f,
    speakers: List<String> = emptyList(),
): StreamingRecognitionResult {
    val alt = SpeechRecognitionAlternative.newBuilder().setTranscript(text)
    for (s in speakers) alt.addWords(WordInfo.newBuilder().setWord("w").setSpeakerLabel(s))
    return StreamingRecognitionResult.newBuilder()
        .addAlternatives(alt)
        .setIsFinal(isFinal)
        .setStability(stability)
        .setResultEndOffset(
            Duration.newBuilder().setSeconds(endMs / 1000).setNanos(((endMs % 1000) * 1_000_000).toInt()),
        )
        .build()
}

private fun response(vararg results: StreamingRecognitionResult): StreamingRecognizeResponse =
    StreamingRecognizeResponse.newBuilder().addAllResults(results.toList()).build()

class GoogleSttResponseMapperTest {
    @Test
    fun singleInterimResult() {
        val out = GoogleSttResponseMapper().map(response(result("hello wor", false, endMs = 1_250, stability = 0.8f)))
        assertEquals(1, out.size)
        val e = out[0]
        assertEquals("hello wor", e.text)
        assertFalse(e.isFinal)
        assertEquals(0.8f, e.stability!!, 1e-6f)
        assertEquals(0L, e.startMs)
        assertEquals(1_250L, e.endMs)
        assertNull(e.speakerLabel)
    }

    @Test
    fun finalHasNoStabilityAndAdvancesStartOfNextEvent() {
        val m = GoogleSttResponseMapper()
        val first = m.map(response(result("Guten Tag.", true, endMs = 2_000))).single()
        assertTrue(first.isFinal)
        assertNull(first.stability)
        assertEquals(0L, first.startMs)
        assertEquals(2_000L, first.endMs)
        val next = m.map(response(result("wie geht", false, endMs = 3_500, stability = 0.5f))).single()
        assertEquals(2_000L, next.startMs)
        assertEquals(3_500L, next.endMs)
    }

    @Test
    fun multipleResultsInOneResponseAreJoinedWithSpace() {
        val out = GoogleSttResponseMapper().map(
            response(
                result("how are", false, endMs = 900, stability = 0.9f),
                result("you to", false, endMs = 1_400, stability = 0.3f),
            ),
        ).single()
        assertEquals("how are you to", out.text)
        assertEquals(1_400L, out.endMs)
        assertEquals("stability is the least stable part", 0.3f, out.stability!!, 1e-6f)
    }

    @Test
    fun finalsAndInterimsInOneResponseStaySeparateFinalsFirst() {
        val m = GoogleSttResponseMapper()
        val out = m.map(
            response(
                result("It works.", true, endMs = 1_000),
                result("And now", false, endMs = 1_800, stability = 0.6f),
            ),
        )
        assertEquals(listOf(true, false), out.map { it.isFinal })
        assertEquals(listOf("It works.", "And now"), out.map { it.text })
        assertEquals("interim starts where the final ended", 1_000L, out[1].startMs)
    }

    @Test
    fun blankAndAlternativelessResultsAreSkipped() {
        val noAlt = StreamingRecognitionResult.newBuilder().setIsFinal(true).build()
        val m = GoogleSttResponseMapper()
        assertTrue(m.map(response(noAlt, result("  ", true, endMs = 500))).isEmpty())
        assertTrue(m.map(StreamingRecognizeResponse.getDefaultInstance()).isEmpty())
    }

    @Test
    fun missingEndOffsetYieldsNullTimes() {
        val e = GoogleSttResponseMapper().map(response(result("no timing", true))).single()
        assertNull(e.startMs)
        assertNull(e.endMs)
    }

    @Test
    fun speakerLabelIsTheMajorityWordSpeaker() {
        val e = GoogleSttResponseMapper().map(
            response(result("a b c", true, endMs = 100, speakers = listOf("2", "1", "2"))),
        ).single()
        assertEquals("2", e.speakerLabel)
    }
}

class GoogleSttStatusTest {
    @Test
    fun authAndConfigurationProblemsAreFatal() {
        for (code in listOf(
            Status.Code.UNAUTHENTICATED, Status.Code.PERMISSION_DENIED, Status.Code.INVALID_ARGUMENT,
            Status.Code.NOT_FOUND, Status.Code.FAILED_PRECONDITION, Status.Code.UNIMPLEMENTED,
        )) {
            assertTrue("$code", GoogleSttStatus.toError(Status.fromCode(code).withDescription("x")).fatal)
        }
    }

    @Test
    fun transientConditionsAreNotFatal() {
        for (code in listOf(
            Status.Code.UNAVAILABLE, Status.Code.DEADLINE_EXCEEDED, Status.Code.RESOURCE_EXHAUSTED,
            Status.Code.ABORTED, Status.Code.INTERNAL, Status.Code.UNKNOWN,
        )) {
            assertFalse("$code", GoogleSttStatus.toError(Status.fromCode(code)).fatal)
        }
    }

    @Test
    fun messageCarriesCodeAndDescription() {
        assertEquals(
            "UNAUTHENTICATED: token expired",
            GoogleSttStatus.toError(Status.UNAUTHENTICATED.withDescription("token expired")).message,
        )
        assertEquals("UNAVAILABLE", GoogleSttStatus.toError(Status.UNAVAILABLE).message)
    }

    @Test
    fun serverSideStreamDurationLimitMapsToStreamLimit() {
        val a = GoogleSttStatus.toError(Status.OUT_OF_RANGE.withDescription("whatever"))
        assertEquals(GoogleSttError("stream-limit", false), a)
        val b = GoogleSttStatus.toError(
            Status.INVALID_ARGUMENT.withDescription("Exceeded maximum allowed stream duration of 305 seconds."),
        )
        assertEquals(GoogleSttError("stream-limit", false), b)
    }
}

class GoogleSttAudioQueueTest {
    @Test
    fun dropsOldestWhenFullAndReportsDroppedBytes() {
        val q = GoogleSttAudioQueue(maxBytes = 10)
        assertEquals(0, q.offer(ByteArray(4) { 1 }))
        assertEquals(0, q.offer(ByteArray(4) { 2 }))
        assertEquals("one old chunk must go", 4, q.offer(ByteArray(4) { 3 }))
        assertEquals(8, q.sizeBytes)
        assertEquals(2, q.poll()!![0].toInt())
        assertEquals(3, q.poll()!![0].toInt())
        assertNull(q.poll())
        assertTrue(q.isEmpty)
        assertEquals(0, q.sizeBytes)
    }

    @Test
    fun oversizedChunkIsDroppedWithoutTouchingQueue() {
        val q = GoogleSttAudioQueue(maxBytes = 6)
        q.offer(ByteArray(4))
        assertEquals(8, q.offer(ByteArray(8)))
        assertEquals(4, q.sizeBytes)
    }

    @Test
    fun clearEmptiesQueue() {
        val q = GoogleSttAudioQueue(maxBytes = 100)
        q.offer(ByteArray(10))
        q.clear()
        assertTrue(q.isEmpty)
        assertEquals(0, q.sizeBytes)
    }
}
