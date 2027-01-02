package com.github.lordvlad.deskconversations.logic

import com.google.cloud.speech.v2.StreamingRecognitionResult
import com.google.cloud.speech.v2.StreamingRecognizeResponse
import com.google.protobuf.Duration
import io.grpc.Status

/** A `result` event as the JS side receives it. */
data class GoogleSttResult(
    val text: String,
    val isFinal: Boolean,
    val stability: Float? = null,
    val startMs: Long? = null,
    val endMs: Long? = null,
    val speakerLabel: String? = null,
)

/** An `error` event. [message] is `stream-limit`, `audio-dropped`, or `<GRPC_CODE>: <description>`. */
data class GoogleSttError(val message: String, val fatal: Boolean)

/**
 * Maps `StreamingRecognizeResponse` messages to [GoogleSttResult] events.
 *
 * Within one response, results are concatenated with a space; finalized results and still-interim results are kept
 * apart (finals first, since an interim result in the same response belongs to the following utterance). Interim text
 * of a single utterance arrives as several consecutive results (stable prefix + unstable tail), which is why they are
 * joined. `startMs` is the end of the previously finalized text (the API only reports result *end* offsets), `endMs`
 * is the furthest `result_end_offset`, both relative to the start of the stream. One mapper per stream.
 */
class GoogleSttResponseMapper {
    private var lastFinalEndMs: Long = 0

    fun map(response: StreamingRecognizeResponse): List<GoogleSttResult> {
        val finals = ArrayList<StreamingRecognitionResult>()
        val interims = ArrayList<StreamingRecognitionResult>()
        for (r in response.resultsList) {
            if (r.alternativesCount == 0 || r.getAlternatives(0).transcript.isBlank()) continue
            if (r.isFinal) finals.add(r) else interims.add(r)
        }
        val out = ArrayList<GoogleSttResult>(2)
        if (finals.isNotEmpty()) {
            val event = combine(finals, isFinal = true)
            event.endMs?.let { if (it > lastFinalEndMs) lastFinalEndMs = it }
            out.add(event)
        }
        if (interims.isNotEmpty()) out.add(combine(interims, isFinal = false))
        return out
    }

    private fun combine(results: List<StreamingRecognitionResult>, isFinal: Boolean): GoogleSttResult {
        val text = results.joinToString(" ") { it.getAlternatives(0).transcript.trim() }
        val end = results.maxOf { durationMs(it.resultEndOffset) }
        val stability = if (isFinal) null else results.map { it.stability }.filter { it > 0f }.minOrNull()
        val speakers = results.flatMap { it.getAlternatives(0).wordsList }
            .map { it.speakerLabel }.filter { it.isNotEmpty() }
        val speaker = speakers.groupingBy { it }.eachCount().maxByOrNull { it.value }?.key
        return GoogleSttResult(
            text = text,
            isFinal = isFinal,
            stability = stability,
            startMs = if (end > 0) minOf(lastFinalEndMs, end) else null,
            endMs = if (end > 0) end else null,
            speakerLabel = speaker,
        )
    }

    private fun durationMs(d: Duration): Long = d.seconds * 1000 + d.nanos / 1_000_000
}

/** gRPC status → `error` event classification. */
object GoogleSttStatus {
    /** Message of the non-fatal event telling JS the ~5 min stream limit was reached and it should reconnect. */
    const val STREAM_LIMIT = "stream-limit"

    /** Message of the non-fatal event telling JS audio was dropped because the network is slower than realtime. */
    const val AUDIO_DROPPED = "audio-dropped"

    /** Message of the non-fatal event for a stream the server ended with an OK status although nobody stopped it. */
    const val STREAM_CLOSED = "stream-closed"

    /**
     * Credentials/permission/configuration problems cannot be fixed by retrying → fatal. Transient transport and
     * quota conditions → non-fatal. The server ends a stream at its duration limit with a status mentioning
     * "maximum allowed stream duration" (code varies by API version), which maps to [STREAM_LIMIT].
     */
    fun toError(status: Status): GoogleSttError {
        val description = status.description
        if (status.code == Status.Code.OUT_OF_RANGE ||
            (description != null && description.contains("maximum allowed stream duration", ignoreCase = true))
        ) {
            return GoogleSttError(STREAM_LIMIT, fatal = false)
        }
        val message = if (description.isNullOrBlank()) status.code.name else "${status.code.name}: $description"
        return GoogleSttError(message, fatal = isFatal(status.code))
    }

    fun isFatal(code: Status.Code): Boolean = when (code) {
        Status.Code.UNAUTHENTICATED,
        Status.Code.PERMISSION_DENIED,
        Status.Code.INVALID_ARGUMENT,
        Status.Code.NOT_FOUND,
        Status.Code.FAILED_PRECONDITION,
        Status.Code.UNIMPLEMENTED,
        -> true
        // UNAVAILABLE, DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED, ABORTED, INTERNAL, UNKNOWN, CANCELLED, ALREADY_EXISTS …
        else -> false
    }
}
