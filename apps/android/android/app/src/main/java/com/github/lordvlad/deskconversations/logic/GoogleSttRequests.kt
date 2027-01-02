package com.github.lordvlad.deskconversations.logic

import com.google.cloud.speech.v2.ExplicitDecodingConfig
import com.google.cloud.speech.v2.RecognitionConfig
import com.google.cloud.speech.v2.RecognitionFeatures
import com.google.cloud.speech.v2.StreamingRecognitionConfig
import com.google.cloud.speech.v2.StreamingRecognitionFeatures
import com.google.cloud.speech.v2.StreamingRecognizeRequest
import com.google.protobuf.ByteString

/**
 * Builders for the `google.cloud.speech.v2.Speech/StreamingRecognize` request stream.
 *
 * Protocol (Cloud Speech-to-Text v2): the **first** message carries `recognizer` + `streaming_config` and no audio;
 * every following message carries only `audio`. Audio is raw PCM described by an `explicit_decoding_config`
 * (LINEAR16, 16 kHz, mono). The service rejects messages above 25 KiB of audio, so writes are split far below that.
 */
object GoogleSttRequests {
    /** Documented hard limit is 25 KiB (25,600 B) per message; stay well below it. */
    const val MAX_AUDIO_CHUNK_BYTES = 15 * 1024

    const val SAMPLE_RATE_HERTZ = PcmConvert.SAMPLE_RATE

    /** Model used when the caller passes none; supported by the implicit recognizer in every location with streaming. */
    const val DEFAULT_MODEL = "long"

    /** First message of a stream: recognizer path plus the streaming configuration. */
    fun config(
        recognizerPath: String,
        languageCode: String,
        model: String,
        sampleRateHertz: Int = SAMPLE_RATE_HERTZ,
    ): StreamingRecognizeRequest {
        require(languageCode.isNotBlank()) { "languageCode must not be blank" }
        require(sampleRateHertz > 0) { "sampleRateHertz must be positive" }
        val recognition = RecognitionConfig.newBuilder()
            .setExplicitDecodingConfig(
                ExplicitDecodingConfig.newBuilder()
                    .setEncoding(ExplicitDecodingConfig.AudioEncoding.LINEAR16)
                    .setSampleRateHertz(sampleRateHertz)
                    .setAudioChannelCount(1),
            )
            .addLanguageCodes(languageCode.trim())
            .setModel(model.trim().ifEmpty { DEFAULT_MODEL })
            .setFeatures(RecognitionFeatures.newBuilder().setEnableAutomaticPunctuation(true))
        return StreamingRecognizeRequest.newBuilder()
            .setRecognizer(recognizerPath)
            .setStreamingConfig(
                StreamingRecognitionConfig.newBuilder()
                    .setConfig(recognition)
                    .setStreamingFeatures(StreamingRecognitionFeatures.newBuilder().setInterimResults(true)),
            )
            .build()
    }

    /** An audio-only message (no recognizer, no config). */
    fun audio(bytes: ByteArray): StreamingRecognizeRequest =
        StreamingRecognizeRequest.newBuilder().setAudio(ByteString.copyFrom(bytes)).build()

    /**
     * Splits [bytes] into chunks of at most [max] bytes. Chunk sizes are always even so no PCM16 sample is cut in
     * half; a trailing odd byte of the input is dropped (same rule as [PcmConvert.bytesToPcm16]).
     */
    fun chunkAudio(bytes: ByteArray, max: Int = MAX_AUDIO_CHUNK_BYTES): List<ByteArray> {
        require(max >= 2) { "max chunk size must be at least 2 bytes" }
        val usable = bytes.size and 1.inv()
        if (usable == 0) return emptyList()
        val step = max and 1.inv()
        if (usable <= step) return listOf(if (usable == bytes.size) bytes else bytes.copyOf(usable))
        val out = ArrayList<ByteArray>((usable + step - 1) / step)
        var offset = 0
        while (offset < usable) {
            val end = minOf(offset + step, usable)
            out.add(bytes.copyOfRange(offset, end))
            offset = end
        }
        return out
    }
}
