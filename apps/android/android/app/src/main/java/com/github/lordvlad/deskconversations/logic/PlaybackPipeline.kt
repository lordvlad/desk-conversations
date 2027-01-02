package com.github.lordvlad.deskconversations.logic

/** Collects mono samples and hands them out in exact fixed-size chunks with their absolute start index. */
class PcmChunker(private val chunkSamples: Int = PcmConvert.SAMPLE_RATE / 10) {
    private var buf = ShortArray(chunkSamples * 2)
    private var size = 0
    private var emitted = 0L

    class Chunk(val samples: ShortArray, val startSample: Long)

    val pendingSamples: Int get() = size

    fun push(samples: ShortArray, length: Int = samples.size): List<Chunk> {
        if (size + length > buf.size) buf = buf.copyOf(maxOf(buf.size * 2, size + length))
        System.arraycopy(samples, 0, buf, size, length)
        size += length
        val out = ArrayList<Chunk>()
        var off = 0
        while (size - off >= chunkSamples) {
            out += Chunk(buf.copyOfRange(off, off + chunkSamples), emitted)
            emitted += chunkSamples
            off += chunkSamples
        }
        if (off > 0) {
            System.arraycopy(buf, off, buf, 0, size - off)
            size -= off
        }
        return out
    }
}

/**
 * Device capture format (interleaved PCM16, [channels], [inRate]) → 16 kHz mono 100 ms chunks, the wire format of
 * the `audio` events of PlaybackCapture.
 */
class PlaybackPipeline(inRate: Int, private val channels: Int) {
    init {
        require(channels in 1..2) { "only mono and stereo capture is supported" }
    }

    private val resampler = LinearResampler(inRate, PcmConvert.SAMPLE_RATE)
    private val chunker = PcmChunker()

    fun push(interleaved: ShortArray, length: Int = interleaved.size): List<PcmChunker.Chunk> {
        val usable = length - length % channels
        val src = if (usable == interleaved.size) interleaved else interleaved.copyOf(usable)
        val mono = if (channels == 2) PcmConvert.downmixStereo(src, usable / 2) else src
        return chunker.push(resampler.process(mono))
    }
}
