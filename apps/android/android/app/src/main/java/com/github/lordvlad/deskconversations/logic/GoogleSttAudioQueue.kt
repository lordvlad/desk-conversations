package com.github.lordvlad.deskconversations.logic

/**
 * Bounded FIFO of audio chunks waiting for gRPC flow control. When the network is slower than realtime the queue
 * would grow without limit, so the **oldest** audio is dropped to make room for the newest (captions should catch up
 * to "now" rather than lag further behind). Thread-safe.
 */
class GoogleSttAudioQueue(private val maxBytes: Int) {
    private val chunks = ArrayDeque<ByteArray>()
    private var bytes = 0

    init {
        require(maxBytes > 0) { "maxBytes must be positive" }
    }

    /** Appends [chunk]; returns how many bytes of older audio were dropped to stay within the bound. */
    @Synchronized
    fun offer(chunk: ByteArray): Int {
        if (chunk.isEmpty()) return 0
        if (chunk.size > maxBytes) return chunk.size // can never fit: dropped itself, queue untouched
        var dropped = 0
        while (chunks.isNotEmpty() && bytes + chunk.size > maxBytes) {
            val old = chunks.removeFirst()
            bytes -= old.size
            dropped += old.size
        }
        chunks.addLast(chunk)
        bytes += chunk.size
        return dropped
    }

    @Synchronized
    fun poll(): ByteArray? {
        val c = chunks.removeFirstOrNull() ?: return null
        bytes -= c.size
        return c
    }

    @get:Synchronized
    val isEmpty: Boolean get() = chunks.isEmpty()

    @get:Synchronized
    val sizeBytes: Int get() = bytes

    @Synchronized
    fun clear() {
        chunks.clear()
        bytes = 0
    }
}
