package com.github.lordvlad.deskconversations.plugins

import android.os.Process
import com.getcapacitor.JSObject
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig
import com.github.lordvlad.deskconversations.logic.AudioQueue
import com.github.lordvlad.deskconversations.logic.EmbeddingCodec
import com.github.lordvlad.deskconversations.logic.OnlineSpeakerClusterer
import com.github.lordvlad.deskconversations.logic.PcmConvert
import com.github.lordvlad.deskconversations.logic.SegmentTracker
import com.github.lordvlad.deskconversations.logic.SherpaText
import com.github.lordvlad.deskconversations.logic.TransducerFiles
import com.github.lordvlad.deskconversations.logic.UtteranceBuffer
import java.io.File

data class SherpaSessionOptions(
    val asr: TransducerFiles,
    /** null disables speaker embedding / clustering */
    val speakerModel: File?,
    val numThreads: Int,
    val speakerThreshold: Float,
    /** upper-case-only vocabulary (icefall LibriSpeech BPE): output is converted to sentence case */
    val normalizeCase: Boolean,
)

/**
 * One running recognition: owns the native recogniser (+ optional speaker extractor) and a single worker thread that
 * is the only one touching them. The bridge thread only enqueues audio ([accept]); results leave through [emit]
 * (`result` / `error` plugin events). Everything native is released by the worker when it ends - after [stop],
 * [abort] or a fatal error - so no JNI object can be freed while it is in use.
 */
class SherpaEngineSession private constructor(
    private val recognizer: OnlineRecognizer,
    private val extractor: SpeakerEmbeddingExtractor?,
    private val clusterer: OnlineSpeakerClusterer?,
    private val normalizeCase: Boolean,
    private val emit: (String, JSObject) -> Unit,
    private val onClosed: (SherpaEngineSession) -> Unit,
) {
    private val queue = AudioQueue(QUEUE_CAPACITY_SAMPLES)
    private val tracker = SegmentTracker()
    private val utterance = UtteranceBuffer(UTTERANCE_CAPACITY_SAMPLES)
    private val thread = Thread({ loop() }, "sherpa-asr")

    @Volatile
    private var aborted = false

    @Volatile
    private var lastOverrunNotifyNs = 0L

    /** Starts the worker; call once, after the session has been published (so `onClosed` can always find it). */
    fun start() = thread.start()

    /** Called from the bridge thread: queue only, never blocks. */
    fun accept(pcm: ShortArray) {
        val dropped = queue.offer(pcm)
        if (dropped > 0) {
            val now = System.nanoTime()
            if (now - lastOverrunNotifyNs > OVERRUN_NOTIFY_INTERVAL_NS || lastOverrunNotifyNs == 0L) {
                lastOverrunNotifyNs = now
                emitError("decoder is behind real time; dropped ${dropped * 1000L / PcmConvert.SAMPLE_RATE} ms of audio", false, "overrun")
            }
        }
    }

    /** Graceful end: drains the queue, flushes the last utterance as a final result. Returns false on timeout (then aborts). */
    fun stop(timeoutMs: Long): Boolean {
        queue.close()
        thread.join(timeoutMs)
        if (thread.isAlive) {
            abort()
            return false
        }
        return true
    }

    /** Immediate end without flushing (plugin destroy). */
    fun abort() {
        aborted = true
        queue.close(discard = true)
        thread.join(ABORT_JOIN_MS)
    }

    private fun loop() {
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
        } catch (_: Exception) {
        }
        var stream: OnlineStream? = null
        try {
            stream = recognizer.createStream()
            while (!aborted) {
                val chunk = queue.take() ?: break
                process(stream, chunk)
            }
            if (!aborted) flush(stream)
        } catch (t: Throwable) {
            emitError(t.message ?: t.javaClass.simpleName, true, "engine")
        } finally {
            queue.close(discard = true)
            try {
                stream?.release()
            } catch (_: Throwable) {
            }
            try {
                recognizer.release()
            } catch (_: Throwable) {
            }
            try {
                extractor?.release()
            } catch (_: Throwable) {
            }
            onClosed(this)
        }
    }

    private fun process(stream: OnlineStream, chunk: ShortArray) {
        val samples = PcmConvert.pcm16ToFloat(chunk)
        tracker.onAudio(samples.size)
        utterance.append(samples)
        stream.acceptWaveform(samples, PcmConvert.SAMPLE_RATE)
        while (recognizer.isReady(stream)) recognizer.decode(stream)
        val result = recognizer.getResult(stream)
        val text = display(result.text)
        if (recognizer.isEndpoint(stream)) {
            tracker.endpoint(text, result.timestamps)?.let(::emitFinal)
            recognizer.reset(stream)
        } else {
            tracker.interim(text, result.timestamps)?.let { emit("result", resultJson(it)) }
        }
    }

    private fun flush(stream: OnlineStream) {
        // the decoder needs trailing context to emit the last tokens
        stream.acceptWaveform(FloatArray(TAIL_PADDING_SAMPLES), PcmConvert.SAMPLE_RATE)
        stream.inputFinished()
        while (recognizer.isReady(stream)) recognizer.decode(stream)
        val result = recognizer.getResult(stream)
        tracker.endpoint(display(result.text), result.timestamps)?.let(::emitFinal)
    }

    private fun display(text: String): String = if (normalizeCase) SherpaText.sentenceCase(text.trim()) else text

    private fun emitFinal(update: SegmentTracker.Update) {
        val json = resultJson(update)
        if (extractor != null && clusterer != null && update.speechMs >= SegmentTracker.MIN_SPEAKER_SPEECH_MS) {
            try {
                val pad = (SegmentTracker.EMBEDDING_PADDING_SECONDS * PcmConvert.SAMPLE_RATE).toLong()
                val audio = utterance.slice(update.speechStartSample - pad, update.speechEndSample + pad)
                val embedding = embed(audio)
                val assignment = embedding?.let { clusterer.assign(it) }
                if (embedding != null && assignment != null) {
                    json.put("speakerLabel", assignment.label)
                    json.put("speakerConfidence", assignment.confidence.toDouble())
                    json.put("speakerEmbeddingBase64", EmbeddingCodec.toBase64(embedding))
                    json.put("speakerDim", embedding.size)
                }
            } catch (e: Exception) {
                emitError("speaker embedding failed: ${e.message ?: e.javaClass.simpleName}", false, "speaker")
            }
        }
        emit("result", json)
    }

    private fun embed(audio: FloatArray): FloatArray? {
        val ex = extractor ?: return null
        if (audio.isEmpty()) return null
        val s = ex.createStream()
        try {
            s.acceptWaveform(audio, PcmConvert.SAMPLE_RATE)
            s.inputFinished()
            return if (ex.isReady(s)) ex.compute(s) else null
        } finally {
            s.release()
        }
    }

    private fun resultJson(u: SegmentTracker.Update): JSObject = JSObject()
        .put("segKey", u.segKey)
        .put("text", u.text)
        .put("isFinal", u.isFinal)
        .put("startMs", u.startMs)
        .put("endMs", u.endMs)

    private fun emitError(message: String, fatal: Boolean, code: String) {
        emit("error", JSObject().put("message", message).put("fatal", fatal).put("code", code))
    }

    companion object {
        /** ~30 s of backlog before the oldest audio is dropped */
        private const val QUEUE_CAPACITY_SAMPLES = 30 * PcmConvert.SAMPLE_RATE

        /** utterance audio kept for the speaker embedding: 20 s ring (1.28 MB) */
        private const val UTTERANCE_CAPACITY_SAMPLES = 20 * PcmConvert.SAMPLE_RATE
        private const val TAIL_PADDING_SAMPLES = PcmConvert.SAMPLE_RATE / 2
        private const val OVERRUN_NOTIFY_INTERVAL_NS = 5_000_000_000L
        private const val ABORT_JOIN_MS = 3_000L

        const val DEFAULT_SPEAKER_THRESHOLD = 0.5f

        /**
         * Loads the models from absolute file paths (no AssetManager); the worker begins with [start]. Throws on invalid /
         * unreadable models; nothing is left allocated in that case.
         */
        fun open(
            options: SherpaSessionOptions,
            emit: (String, JSObject) -> Unit,
            onClosed: (SherpaEngineSession) -> Unit,
        ): SherpaEngineSession {
            val config = OnlineRecognizerConfig(
                featConfig = FeatureConfig(sampleRate = PcmConvert.SAMPLE_RATE, featureDim = 80),
                modelConfig = OnlineModelConfig(
                    transducer = OnlineTransducerModelConfig(
                        encoder = options.asr.encoder.absolutePath,
                        decoder = options.asr.decoder.absolutePath,
                        joiner = options.asr.joiner.absolutePath,
                    ),
                    tokens = options.asr.tokens.absolutePath,
                    numThreads = options.numThreads,
                    provider = "cpu",
                    debug = false,
                ),
                endpointConfig = EndpointConfig(
                    // silence only: give up waiting after 2.4 s
                    rule1 = EndpointRule(false, 2.4f, 0f),
                    // after speech: 0.9 s pause ends the utterance (conversation turn-taking)
                    rule2 = EndpointRule(true, 0.9f, 0f),
                    // hard cap: no utterance longer than 15 s (keeps it inside the 20 s embedding buffer)
                    rule3 = EndpointRule(false, 0f, 15f),
                ),
                enableEndpoint = true,
                decodingMethod = "greedy_search",
            )
            val recognizer = OnlineRecognizer(assetManager = null, config = config)
            var extractor: SpeakerEmbeddingExtractor? = null
            try {
                if (options.speakerModel != null) {
                    extractor = SpeakerEmbeddingExtractor(
                        assetManager = null,
                        config = SpeakerEmbeddingExtractorConfig(
                            model = options.speakerModel.absolutePath,
                            numThreads = 1,
                            debug = false,
                            provider = "cpu",
                        ),
                    )
                }
            } catch (t: Throwable) {
                recognizer.release()
                throw t
            }
            val clusterer = if (extractor != null) OnlineSpeakerClusterer(options.speakerThreshold) else null
            return SherpaEngineSession(recognizer, extractor, clusterer, options.normalizeCase, emit, onClosed)
        }
    }
}
