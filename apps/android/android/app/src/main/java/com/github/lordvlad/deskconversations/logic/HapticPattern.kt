package com.github.lordvlad.deskconversations.logic

/** Waveform for `VibrationEffect.createWaveform(timings, amplitudes, -1)`. */
class Waveform(val timings: LongArray, val amplitudes: IntArray) {
    override fun equals(other: Any?) =
        other is Waveform && timings.contentEquals(other.timings) && amplitudes.contentEquals(other.amplitudes)
    override fun hashCode() = timings.contentHashCode() * 31 + amplitudes.contentHashCode()
}

/**
 * Converts the web `navigator.vibrate` convention — `[vibrate, pause, vibrate, …]`, the first entry vibrates — to
 * the Android convention, where `timings[0]` is a delay before the first vibration. Optional `amplitudes` (1..255)
 * apply per *vibrate* entry; pauses always get amplitude 0. Total length is capped so a runaway pattern can't lock
 * the motor on.
 */
object HapticPattern {
    const val MAX_TOTAL_MS = 10_000L
    const val MAX_ENTRIES = 64

    fun toWaveform(pattern: List<Long>, amplitudes: List<Int>? = null): Waveform? {
        val clean = pattern.take(MAX_ENTRIES).map { it.coerceAtLeast(0) }
        if (clean.none { it > 0 }) return null
        val timings = ArrayList<Long>(clean.size + 1)
        val amps = ArrayList<Int>(clean.size + 1)
        timings += 0L
        amps += 0
        var total = 0L
        for ((i, ms) in clean.withIndex()) {
            val vibrate = i % 2 == 0
            val room = (MAX_TOTAL_MS - total).coerceAtLeast(0)
            val take = minOf(ms, room)
            timings += take
            amps += if (vibrate) (amplitudes?.getOrNull(i / 2)?.coerceIn(1, 255) ?: 255) else 0
            total += take
            if (take < ms) break
        }
        return Waveform(timings.toLongArray(), amps.toIntArray())
    }
}
