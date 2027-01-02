package com.github.lordvlad.deskconversations.logic

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList

class ModelDownloaderTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private lateinit var server: HttpServer
    private lateinit var store: ModelStore
    private val payload = ByteArray(600_000) { (it * 31 + 7).toByte() }
    private val seen = CopyOnWriteArrayList<String>() // "<path> <Range header or ->"

    @Volatile
    private var ignoreRange = false

    @Volatile
    private var truncateAt = -1

    private val payloadSha = hex(MessageDigest.getInstance("SHA-256").digest(payload))

    @Before
    fun setUp() {
        store = ModelStore(tmp.newFolder("models"))
        server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        server.createContext("/model.bin") { serve(it) }
        server.createContext("/redirect") {
            seen.add("/redirect ${it.requestHeaders.getFirst("Range") ?: "-"}")
            it.responseHeaders.add("Location", "/model.bin")
            it.sendResponseHeaders(302, -1)
            it.close()
        }
        server.start()
    }

    @After
    fun tearDown() = server.stop(0)

    private fun url(path: String = "/model.bin") = "http://127.0.0.1:${server.address.port}$path"

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    private fun serve(ex: HttpExchange) {
        val range = ex.requestHeaders.getFirst("Range")
        seen.add("/model.bin ${range ?: "-"}")
        try {
            var start = 0
            var code = 200
            if (range != null && !ignoreRange) {
                start = range.removePrefix("bytes=").removeSuffix("-").toInt()
                if (start >= payload.size) {
                    ex.sendResponseHeaders(416, -1)
                    return
                }
                code = 206
                ex.responseHeaders.add("Content-Range", "bytes $start-${payload.size - 1}/${payload.size}")
            }
            val len = payload.size - start
            ex.sendResponseHeaders(code, len.toLong())
            val cut = if (truncateAt in 0 until len) truncateAt else len
            ex.responseBody.write(payload, start, cut)
            ex.responseBody.flush()
        } finally {
            try {
                ex.close()
            } catch (_: IOException) { // truncated body: "insufficient bytes written" is the point of the test
            }
        }
    }

    private fun spec(sha: String = payloadSha, path: String = "/model.bin", name: String = "model.bin") =
        ModelFileSpec(name, url(path), sha, payload.size.toLong())

    private fun downloader(
        interval: Long = 0,
        now: () -> Long = { System.nanoTime() / 1_000_000 },
        free: (File) -> Long = { Long.MAX_VALUE / 2 },
    ) = ModelDownloader(store, progressIntervalMs = interval, nowMs = now, freeSpace = free, bufferSize = 16 * 1024)

    private fun run(
        d: ModelDownloader = downloader(),
        files: List<ModelFileSpec> = listOf(spec()),
        cancel: CancelToken = CancelToken(),
        events: MutableList<DownloadProgress> = ArrayList(),
        onEvent: (DownloadProgress) -> Unit = {},
    ): List<DownloadProgress> {
        d.download("m1", "asr", files, cancel) {
            events.add(it)
            onEvent(it)
        }
        return events
    }

    private fun code(block: () -> Unit): String {
        try {
            block()
        } catch (e: DownloadException) {
            return e.code
        }
        fail("expected DownloadException")
        return ""
    }

    @Test
    fun downloadsVerifiesAndPublishesAtomically() {
        val events = run()
        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
        assertFalse(store.stagingDir("m1").exists())
        assertEquals(listOf(InstalledModel("m1", "asr", payload.size.toLong())), store.installedModels())
        val last = events.last()
        assertEquals(last.total, last.loaded)
        assertEquals(1, last.fileCount)
        assertEquals(0, last.fileIndex)
        assertEquals("model.bin", last.file)
        assertTrue(events.zipWithNext().all { (a, b) -> b.loaded >= a.loaded })
        assertEquals(listOf("/model.bin -"), seen)
    }

    @Test
    fun resumesAPartialFileWithARangeRequest() {
        val staging = store.stagingDir("m1").also { it.mkdirs() }
        File(staging, "model.bin.part").writeBytes(payload.copyOfRange(0, 250_000))

        val events = run()

        assertEquals(listOf("/model.bin bytes=250000-"), seen)
        assertEquals(250_000L, events.first().loaded) // progress starts where the previous run stopped
        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
    }

    @Test
    fun restartsFromScratchWhenTheServerIgnoresRange() {
        ignoreRange = true
        val staging = store.stagingDir("m1").also { it.mkdirs() }
        File(staging, "model.bin.part").writeBytes(ByteArray(1000) { 1 }) // stale bytes must not survive

        run()

        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
    }

    @Test
    fun keepsRangeAcrossRedirects() {
        val staging = store.stagingDir("m1").also { it.mkdirs() }
        File(staging, "model.bin.part").writeBytes(payload.copyOfRange(0, 1000))

        run(files = listOf(spec(path = "/redirect")))

        assertEquals(listOf("/redirect bytes=1000-", "/model.bin bytes=1000-"), seen)
        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
    }

    @Test
    fun checksumMismatchDeletesTheFileAndFailsWithChecksum() {
        assertEquals("checksum", code { run(files = listOf(spec(sha = "0".repeat(64)))) })
        val staging = store.stagingDir("m1")
        assertFalse(File(staging, "model.bin").exists())
        assertFalse(File(staging, "model.bin.part").exists())
        assertTrue(store.installedModels().isEmpty())
    }

    @Test
    fun interruptedTransferKeepsThePartAndTheNextAttemptResumes() {
        truncateAt = 300_000
        assertEquals("network", code { run() })
        val part = File(store.stagingDir("m1"), "model.bin.part")
        val partial = part.length()
        assertTrue(partial in 1 until payload.size.toLong())
        assertTrue(store.installedModels().isEmpty())

        truncateAt = -1
        seen.clear()
        run()

        assertEquals(listOf("/model.bin bytes=$partial-"), seen)
        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
    }

    @Test
    fun notEnoughFreeSpaceFailsBeforeAnyRequest() {
        assertEquals("space", code { run(d = downloader(free = { 1000L })) })
        assertTrue(seen.isEmpty())
    }

    @Test
    fun spaceCheckCountsOnlyTheBytesStillMissing() {
        val staging = store.stagingDir("m1").also { it.mkdirs() }
        File(staging, "model.bin.part").writeBytes(payload.copyOfRange(0, 590_000))
        // 10 000 bytes missing + margin fits; the full 600 000 would not
        val free = 10_000L + ModelDownloader.SPACE_MARGIN_BYTES
        run(d = downloader(free = { free }))
        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
    }

    @Test
    fun cancelStopsTheTransferKeepsThePartAndCanBeResumed() {
        val token = CancelToken()
        assertEquals(
            "cancelled",
            code { run(cancel = token) { if (it.loaded >= 100_000) token.cancel() } },
        )
        val part = File(store.stagingDir("m1"), "model.bin.part")
        val partial = part.length()
        assertTrue(partial in 100_000 until payload.size.toLong())
        assertTrue(store.installedModels().isEmpty())

        seen.clear()
        run()
        assertEquals(listOf("/model.bin bytes=$partial-"), seen)
        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
    }

    @Test
    fun alreadyVerifiedFilesAreNotDownloadedAgain() {
        val staging = store.stagingDir("m1").also { it.mkdirs() }
        File(staging, "model.bin").writeBytes(payload)

        val events = run()

        assertTrue(seen.isEmpty())
        assertEquals(1, events.size)
        assertEquals(payload.size.toLong(), events.single().loaded)
        assertEquals(1, store.installedModels().size)
    }

    @Test
    fun aCorruptStagedFileIsReplaced() {
        val staging = store.stagingDir("m1").also { it.mkdirs() }
        File(staging, "model.bin").writeBytes(ByteArray(payload.size)) // right size, wrong content
        run()
        assertArrayEquals(payload, File(store.dir("m1"), "model.bin").readBytes())
    }

    @Test
    fun multipleFilesReportFileIndexAndCount() {
        val events = run(files = listOf(spec(name = "a.bin"), spec(name = "b.bin")))
        assertEquals(setOf(0, 1), events.map { it.fileIndex }.toSet())
        assertTrue(events.all { it.fileCount == 2 })
        assertEquals(2L * payload.size, store.installedModels().single().bytes)
    }

    @Test
    fun httpErrorsAreNetworkFailures() {
        assertEquals("network", code { run(files = listOf(spec(path = "/nope"))) })
        assertTrue(store.installedModels().isEmpty())
    }

    @Test
    fun progressIsThrottledByTheClock() {
        // frozen clock: only the forced first event and the completion event get through
        val frozen = run(d = downloader(interval = 250, now = { 0L }))
        assertEquals(2, frozen.size)
        assertEquals(0L, frozen.first().loaded)
        assertEquals(payload.size.toLong(), frozen.last().loaded)

        store.delete("m1")
        // every read is "250 ms later": every chunk is reported
        var t = 0L
        val chatty = run(d = downloader(interval = 250, now = { t += 250; t }))
        assertTrue(chatty.size > 20)
    }

    @Test
    fun throttleLetsOneEventPerIntervalThrough() {
        var now = 1_000L
        val th = ProgressThrottle(250) { now }
        assertTrue(th.shouldEmit()) // first
        now += 100
        assertFalse(th.shouldEmit())
        assertTrue(th.shouldEmit(force = true))
        now += 249
        assertFalse(th.shouldEmit())
        now += 1
        assertTrue(th.shouldEmit())
    }

    @Test
    fun invalidArgumentsAreRejectedBeforeTouchingTheDisk() {
        assertEquals("invalid", code { downloader().download("../x", "asr", listOf(spec()), CancelToken()) {} })
        assertEquals("invalid", code { downloader().download("m1", "nope", listOf(spec()), CancelToken()) {} })
        assertEquals("invalid", code { downloader().download("m1", "asr", emptyList(), CancelToken()) {} })
        assertFalse(store.stagingDir("m1").exists())
    }
}
