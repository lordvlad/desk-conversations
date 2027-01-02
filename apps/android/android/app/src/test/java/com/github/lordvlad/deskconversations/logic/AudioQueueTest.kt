package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class AudioQueueTest {
    @Test
    fun deliversChunksInOrder() {
        val q = AudioQueue(100)
        assertEquals(0, q.offer(shortArrayOf(1, 2)))
        assertEquals(0, q.offer(shortArrayOf(3)))
        assertEquals(3, q.queuedSamples)
        assertArrayEquals(shortArrayOf(1, 2), q.take())
        assertArrayEquals(shortArrayOf(3), q.take())
        assertEquals(0, q.queuedSamples)
    }

    @Test
    fun overflowDropsTheOldestAudioAndReportsIt() {
        val q = AudioQueue(10)
        q.offer(ShortArray(4) { 1 })
        q.offer(ShortArray(4) { 2 })
        val dropped = q.offer(ShortArray(4) { 3 }) // 12 > 10: the first chunk goes
        assertEquals(4, dropped)
        assertEquals(8, q.queuedSamples)
        assertEquals(2, q.take()!![0].toInt())
        assertEquals(3, q.take()!![0].toInt())
    }

    @Test
    fun oversizedChunkReplacesEverythingButIsKept() {
        val q = AudioQueue(5)
        q.offer(ShortArray(3))
        val dropped = q.offer(ShortArray(8) { 9 })
        assertEquals(3, dropped)
        assertEquals(8, q.take()!!.size)
    }

    @Test
    fun closeLetsTheConsumerDrainThenEnds() {
        val q = AudioQueue(10)
        q.offer(shortArrayOf(7))
        q.close()
        assertTrue(q.isClosed)
        assertEquals(0, q.offer(shortArrayOf(8))) // ignored after close
        assertArrayEquals(shortArrayOf(7), q.take())
        assertNull(q.take())
    }

    @Test
    fun closeWithDiscardEndsImmediately() {
        val q = AudioQueue(10)
        q.offer(shortArrayOf(7))
        q.close(discard = true)
        assertNull(q.take())
    }

    @Test
    fun takeBlocksUntilAudioArrives() {
        val q = AudioQueue(10)
        val got = AtomicReference<ShortArray?>()
        val started = CountDownLatch(1)
        val t = Thread {
            started.countDown()
            got.set(q.take())
        }
        t.start()
        started.await()
        t.join(100)
        assertTrue("consumer must still be waiting", t.isAlive)
        q.offer(shortArrayOf(5))
        t.join(2000)
        assertFalse(t.isAlive)
        assertArrayEquals(shortArrayOf(5), got.get())
    }

    @Test
    fun closeWakesABlockedConsumer() {
        val q = AudioQueue(10)
        val result = AtomicReference<ShortArray?>(shortArrayOf(1))
        val done = CountDownLatch(1)
        Thread {
            result.set(q.take())
            done.countDown()
        }.start()
        Thread.sleep(50)
        q.close()
        assertTrue(done.await(2, TimeUnit.SECONDS))
        assertNull(result.get())
    }

    @Test
    fun pollTimesOutOnAnEmptyOpenQueue() {
        val q = AudioQueue(10)
        assertNull(q.poll(20))
        assertFalse(q.isClosed)
    }
}
