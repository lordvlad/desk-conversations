package com.github.lordvlad.deskconversations.logic

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlin.math.roundToInt

/**
 * PCM helpers shared by every native audio plugin. The wire format between the WebView and the plugins is always
 * **16 kHz mono signed 16-bit little-endian**, base64-encoded (`pcm16Base64`). No Android classes: JVM-testable.
 */
object PcmConvert {
    const val SAMPLE_RATE = 16_000

    /** base64 → samples (little-endian). A trailing odd byte is dropped. */
    fun base64ToPcm16(b64: String): ShortArray {
        val bytes = Base64.getDecoder().decode(b64)
        return bytesToPcm16(bytes, bytes.size)
    }

    fun bytesToPcm16(bytes: ByteArray, length: Int = bytes.size): ShortArray {
        val n = length / 2
        val out = ShortArray(n)
        ByteBuffer.wrap(bytes, 0, n * 2).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(out)
        return out
    }

    fun pcm16ToBytes(samples: ShortArray, offset: Int = 0, length: Int = samples.size - offset): ByteArray {
        val buf = ByteBuffer.allocate(length * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (i in offset until offset + length) buf.putShort(samples[i])
        return buf.array()
    }

    fun pcm16ToBase64(samples: ShortArray, offset: Int = 0, length: Int = samples.size - offset): String =
        Base64.getEncoder().encodeToString(pcm16ToBytes(samples, offset, length))

    /** Normalised floats in [-1, 1) as expected by sherpa-onnx `acceptWaveform`. */
    fun pcm16ToFloat(samples: ShortArray): FloatArray = FloatArray(samples.size) { samples[it] / 32768f }

    fun floatToPcm16(samples: FloatArray): ShortArray = ShortArray(samples.size) {
        (samples[it].coerceIn(-1f, 1f) * 32767f).roundToInt().toShort()
    }

    /** Interleaved stereo → mono by averaging the channels. */
    fun downmixStereo(interleaved: ShortArray, frames: Int = interleaved.size / 2): ShortArray =
        ShortArray(frames) { ((interleaved[2 * it].toInt() + interleaved[2 * it + 1].toInt()) / 2).toShort() }

    /** Root-mean-square of a block, 0..1 (for level meters on the native side). */
    fun rms(samples: ShortArray, length: Int = samples.size): Double {
        if (length == 0) return 0.0
        var acc = 0.0
        for (i in 0 until length) {
            val v = samples[i] / 32768.0
            acc += v * v
        }
        return kotlin.math.sqrt(acc / length)
    }
}

/**
 * Streaming linear-interpolation resampler for mono PCM16. Keeps the fractional read position and the last input
 * sample between calls, so chunk boundaries are seamless. Good enough for speech (the web side applies the same
 * kind of resampling in its worklet); for downsampling by more than 2× a simple box pre-average avoids aliasing.
 */
class LinearResampler(private val inRate: Int, private val outRate: Int) {
    init {
        require(inRate > 0 && outRate > 0) { "rates must be positive" }
    }

    private val step = inRate.toDouble() / outRate
    private var pos = 0.0 // read position relative to the start of the next chunk; −1 means "between prev and chunk[0]"
    private var prev = 0
    private var hasPrev = false

    fun process(input: ShortArray): ShortArray {
        if (input.isEmpty()) return ShortArray(0)
        if (inRate == outRate) return input.copyOf()
        val src = if (inRate >= outRate * 2) boxFilter(input, inRate / outRate) else input
        val effectiveIn = if (src === input) inRate else inRate / (inRate / outRate)
        val st = effectiveIn.toDouble() / outRate
        val out = ArrayList<Short>((src.size / st).toInt() + 2)
        // virtual signal: [prev, src[0], src[1], …]; index −1 is prev
        var p = pos
        while (true) {
            val i0 = Math.floor(p).toInt()
            if (i0 + 1 >= src.size) break
            val frac = p - i0
            val a = if (i0 < 0) (if (hasPrev) prev else src[0].toInt()) else src[i0].toInt()
            val b = src[i0 + 1].toInt()
            out.add((a + (b - a) * frac).roundToInt().toShort())
            p += st
        }
        prev = src[src.size - 1].toInt()
        hasPrev = true
        pos = p - src.size
        return out.toShortArray()
    }

    private fun boxFilter(input: ShortArray, factor: Int): ShortArray {
        val n = input.size / factor
        // the remainder (< factor samples) is dropped; at 48→16 kHz that is < 0.1 ms per call and keeps state trivial
        return ShortArray(n) {
            var s = 0
            for (k in 0 until factor) s += input[it * factor + k]
            (s / factor).toShort()
        }
    }
}
