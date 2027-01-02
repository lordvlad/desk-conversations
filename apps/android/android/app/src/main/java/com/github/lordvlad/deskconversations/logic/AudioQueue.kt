package com.github.lordvlad.deskconversations.logic

import java.util.ArrayDeque
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Bounded hand-over queue between the Capacitor bridge thread (producer, must never block) and the single decoding
 * worker (consumer). When the worker falls behind by more than [capacitySamples] the *oldest* audio is dropped and
 * counted, which bounds memory and keeps the transcript close to real time.
 */
class AudioQueue(private val capacitySamples: Int) {
    init {
        require(capacitySamples > 0) { "capacity must be positive" }
    }

    private val lock = ReentrantLock()
    private val notEmpty = lock.newCondition()
    private val chunks = ArrayDeque<ShortArray>()
    private var queued = 0
    private var closed = false

    val queuedSamples: Int get() = lock.withLock { queued }

    /** Enqueues [chunk] and returns the number of older samples that had to be dropped to make room. */
    fun offer(chunk: ShortArray): Int = lock.withLock {
        if (closed || chunk.isEmpty()) return 0
        var dropped = 0
        while (queued + chunk.size > capacitySamples && chunks.isNotEmpty()) {
            val old = chunks.pollFirst()
            queued -= old.size
            dropped += old.size
        }
        chunks.addLast(chunk)
        queued += chunk.size
        notEmpty.signal()
        dropped
    }

    /** Blocks until a chunk is available; returns null once the queue is closed *and* drained. */
    fun take(): ShortArray? = lock.withLock {
        while (chunks.isEmpty()) {
            if (closed) return null
            notEmpty.await()
        }
        val c = chunks.pollFirst()
        queued -= c.size
        c
    }

    /** Like [take] but gives up after [timeoutMs] (returns null on timeout as well; check [isClosed]). */
    fun poll(timeoutMs: Long): ShortArray? = lock.withLock {
        var nanos = TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (chunks.isEmpty()) {
            if (closed || nanos <= 0) return null
            nanos = notEmpty.awaitNanos(nanos)
        }
        val c = chunks.pollFirst()
        queued -= c.size
        c
    }

    val isClosed: Boolean get() = lock.withLock { closed }

    /** No more audio will arrive. With [discard] the backlog is dropped, otherwise the consumer drains it first. */
    fun close(discard: Boolean = false) = lock.withLock {
        closed = true
        if (discard) {
            chunks.clear()
            queued = 0
        }
        notEmpty.signalAll()
    }
}
