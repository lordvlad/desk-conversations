package com.github.lordvlad.deskconversations.logic

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/**
 * Fixed-capacity ring of the most recent mono float audio, addressed by absolute sample index (counted from the first
 * sample ever appended). Bounds the memory held for speaker embeddings: with 16 kHz and 20 s this is 1.28 MB no matter
 * how long a session runs or how long an utterance without endpoint gets.
 */
class UtteranceBuffer(private val capacitySamples: Int) {
    init {
        require(capacitySamples > 0) { "capacity must be positive" }
    }

    private val ring = FloatArray(capacitySamples)
    private var written = 0L

    /** absolute index one past the last appended sample */
    val endSample: Long get() = written

    /** absolute index of the oldest sample still retained */
    val startSample: Long get() = max(0L, written - capacitySamples)

    fun append(samples: FloatArray, length: Int = samples.size) {
        var from = 0
        var n = length
        if (n > capacitySamples) { // only the newest `capacity` samples can survive
            from = n - capacitySamples
            written += from
            n = capacitySamples
        }
        var pos = (written % capacitySamples).toInt()
        var left = n
        var src = from
        while (left > 0) {
            val chunk = min(left, capacitySamples - pos)
            System.arraycopy(samples, src, ring, pos, chunk)
            src += chunk
            left -= chunk
            pos = (pos + chunk) % capacitySamples
        }
        written += n
    }

    /** samples in `[fromAbs, toAbs)` clamped to what is retained; empty when nothing overlaps */
    fun slice(fromAbs: Long, toAbs: Long): FloatArray {
        val from = max(fromAbs, startSample)
        val to = min(toAbs, endSample)
        if (to <= from) return FloatArray(0)
        val out = FloatArray((to - from).toInt())
        var pos = (from % capacitySamples).toInt()
        var left = out.size
        var dst = 0
        while (left > 0) {
            val chunk = min(left, capacitySamples - pos)
            System.arraycopy(ring, pos, out, dst, chunk)
            dst += chunk
            left -= chunk
            pos = (pos + chunk) % capacitySamples
        }
        return out
    }
}

/**
 * Segment / endpoint bookkeeping around a sherpa-onnx `OnlineStream`: assigns segment keys (`s1`, `s2`, …), maps the
 * recogniser's token timestamps (seconds relative to the last stream reset) to milliseconds since `start()`, drops
 * duplicate interim texts and blank endpoints, and reports the absolute sample range of the speech so the caller can
 * cut the utterance audio for the speaker embedding.
 *
 * Usage per decoded chunk: [onAudio]; after decoding either [interim] or - when `isEndpoint` is true - [endpoint]
 * followed by the recogniser reset.
 */
class SegmentTracker(private val sampleRate: Int = PcmConvert.SAMPLE_RATE) {
    data class Update(
        val segKey: String,
        val text: String,
        val isFinal: Boolean,
        val startMs: Long,
        val endMs: Long,
        /** absolute sample index of the first / one past the last sample of the speech (finals: for the embedding) */
        val speechStartSample: Long,
        val speechEndSample: Long,
        /** duration of the detected speech (`speechEndSample - speechStartSample`) in ms */
        val speechMs: Long,
    )

    /** samples fed to the stream since `start()` */
    var fedSamples = 0L
        private set

    private var originSample = 0L
    private var segmentIndex = 1
    private var lastInterim: String? = null

    val segKey: String get() = "s$segmentIndex"

    val currentMs: Long get() = toMs(fedSamples)

    /** first sample of the segment being recognised (the stream was reset here) */
    val segmentOriginSample: Long get() = originSample

    fun onAudio(samples: Int) {
        require(samples >= 0) { "negative sample count" }
        fedSamples += samples
    }

    /** Interim update, or null when [text] is blank or identical to the previous interim of this segment. */
    fun interim(text: String, tokenTimestamps: FloatArray): Update? {
        val t = text.trim()
        if (t.isEmpty() || t == lastInterim) return null
        lastInterim = t
        val (from, to) = speechRange(tokenTimestamps)
        return Update(segKey, t, false, toMs(from), toMs(fedSamples), from, to, toMs(to - from))
    }

    /**
     * Endpoint reached: closes the segment and starts the next one at the current position. Returns the final update,
     * or null when the segment held no text (silence endpoint: no segment key is consumed).
     */
    fun endpoint(text: String, tokenTimestamps: FloatArray): Update? {
        val t = text.trim()
        val update = if (t.isEmpty()) {
            null
        } else {
            val (from, to) = speechRange(tokenTimestamps)
            Update(segKey, t, true, toMs(from), toMs(to), from, to, toMs(to - from))
        }
        if (update != null) segmentIndex++
        originSample = fedSamples
        lastInterim = null
        return update
    }

    /**
     * Speech range within the segment from the token timestamps (first token start .. last token start + tail).
     * Falls back to the whole segment when there are no timestamps or they do not fit into the audio fed since the
     * last reset (more than 1 s beyond it, i.e. not relative to the segment).
     */
    private fun speechRange(ts: FloatArray): Pair<Long, Long> {
        val segLen = fedSamples - originSample
        if (ts.isEmpty() || ts.any { !it.isFinite() || it < 0f }) return originSample to fedSamples
        val first = ts.first()
        val last = ts.last()
        if ((last * sampleRate).toLong() > segLen + sampleRate) return originSample to fedSamples
        val from = originSample + min((first * sampleRate).roundToLong(), segLen)
        val to = min(originSample + ((last + TOKEN_TAIL_SECONDS) * sampleRate).roundToLong(), fedSamples)
        return from to max(from, to)
    }

    private fun toMs(sample: Long): Long = sample * 1000L / sampleRate

    companion object {
        /** a token has no end timestamp; assume it lasts this long (seconds) */
        const val TOKEN_TAIL_SECONDS = 0.24f

        /** utterances with less detected speech get no speaker embedding (too unreliable) */
        const val MIN_SPEAKER_SPEECH_MS = 800L

        /** extra audio around the speech range handed to the embedding model (seconds) */
        const val EMBEDDING_PADDING_SECONDS = 0.15f
    }
}
