package com.github.lordvlad.deskconversations.logic

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.Locale

/** float32 little-endian base64 codec for speaker embeddings on the wire (`speakerEmbeddingBase64`). */
object EmbeddingCodec {
    fun toBase64(v: FloatArray): String {
        val buf = ByteBuffer.allocate(v.size * 4).order(ByteOrder.LITTLE_ENDIAN)
        buf.asFloatBuffer().put(v)
        return Base64.getEncoder().encodeToString(buf.array())
    }

    fun fromBase64(b64: String): FloatArray {
        val bytes = Base64.getDecoder().decode(b64)
        require(bytes.size % 4 == 0) { "embedding byte length must be a multiple of 4" }
        val out = FloatArray(bytes.size / 4)
        ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(out)
        return out
    }
}

/**
 * Several icefall English models were trained on upper-case transcripts (LibriSpeech/GigaSpeech BPE: `▁THE`, `▁AND`).
 * Their output is normalised to sentence case so it matches the cased output of the other engines; models whose
 * vocabulary has lower-case pieces (e.g. the German Kroko model) are left untouched.
 */
object SherpaText {
    /**
     * True when no ordinary vocabulary entry of `tokens.txt` contains a lower-case letter. Special entries such as
     * `<blk>` / `<unk>` are ignored. Each line is `<token> <id>`.
     */
    fun isUppercaseOnlyVocabulary(tokensTxt: String): Boolean {
        var sawLetter = false
        for (line in tokensTxt.lineSequence()) {
            val sp = line.lastIndexOf(' ')
            val token = if (sp > 0) line.substring(0, sp) else line
            if (token.isEmpty() || token.startsWith("<")) continue
            for (ch in token) {
                if (ch.isLowerCase()) return false
                if (ch.isUpperCase()) sawLetter = true
            }
        }
        return sawLetter
    }

    private val standaloneI = Regex("\\bi\\b")

    /** "HELLO I'M HERE" → "Hello I'm here" (English only: standalone pronoun I is re-capitalised). */
    fun sentenceCase(text: String): String {
        if (text.isEmpty()) return text
        val lower = text.lowercase(Locale.ROOT)
        val withI = standaloneI.replace(lower, "I")
        val first = withI.indexOfFirst { it.isLetter() }
        if (first < 0) return withI
        return withI.substring(0, first) + withI[first].uppercaseChar() + withI.substring(first + 1)
    }
}
