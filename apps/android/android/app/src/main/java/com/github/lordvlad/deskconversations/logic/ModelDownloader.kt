package com.github.lordvlad.deskconversations.logic

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

/** Cooperative cancel flag shared between the plugin call and the downloading thread. */
class CancelToken {
    @Volatile
    var cancelled = false
        private set

    fun cancel() {
        cancelled = true
    }
}

/** Lets at most one event per [intervalMs] through; `force` (first / last event of a file) always passes. */
class ProgressThrottle(private val intervalMs: Long, private val nowMs: () -> Long) {
    private var last = Long.MIN_VALUE

    fun shouldEmit(force: Boolean = false): Boolean {
        val now = nowMs()
        if (!force && last != Long.MIN_VALUE && now - last < intervalMs) return false
        last = now
        return true
    }
}

data class DownloadProgress(val id: String, val file: String, val loaded: Long, val total: Long, val fileIndex: Int, val fileCount: Int)

/**
 * Resumable, verified model download over `HttpURLConnection` (no Android classes, JVM-testable):
 * per file `<name>.part` + `Range` resume, size + SHA-256 verification, atomic rename, free-space pre-check, redirects
 * followed manually (HF `resolve` redirects to a CDN; `Range` must survive it), cancel between reads and progress events
 * throttled to ~4/s. Files land in the store's staging dir; [ModelStore.commit] publishes the finished model.
 *
 * Failure codes ([DownloadException.code]): `checksum`, `network`, `space`, `cancelled`, `invalid`, `storage`. A cancelled
 * or failed network transfer keeps its `.part` file so the next attempt resumes.
 */
class ModelDownloader(
    private val store: ModelStore,
    private val connectTimeoutMs: Int = 15_000,
    private val readTimeoutMs: Int = 30_000,
    private val progressIntervalMs: Long = 250,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
    private val freeSpace: (File) -> Long = { it.usableSpace },
    private val bufferSize: Int = 64 * 1024,
) {
    fun download(
        id: String,
        kind: String,
        files: List<ModelFileSpec>,
        cancel: CancelToken,
        onProgress: (DownloadProgress) -> Unit,
    ) {
        ModelStore.requireValidId(id)
        ModelStore.requireValidKind(kind)
        if (files.isEmpty()) throw DownloadException(DownloadException.INVALID, "files must not be empty")
        files.forEach(ModelFileSpec::validate)

        val staging = store.stagingDir(id)
        if (!staging.isDirectory && !staging.mkdirs()) throw DownloadException(DownloadException.STORAGE, "cannot create ${staging.path}")

        // 1. what is still missing? verified files are kept, partial ones resumed
        val done = BooleanArray(files.size)
        var remaining = 0L
        files.forEachIndexed { i, f ->
            val target = File(staging, f.name)
            if (target.isFile) {
                if (target.length() == f.bytes && sha256(target) == f.sha256) done[i] = true else target.delete()
            }
            if (!done[i]) {
                val part = File(staging, f.name + PART)
                remaining += f.bytes - if (part.isFile && part.length() <= f.bytes) part.length() else 0L
            }
        }
        if (freeSpace(staging) < remaining + SPACE_MARGIN_BYTES) {
            throw DownloadException(DownloadException.SPACE, "need ${remaining + SPACE_MARGIN_BYTES} bytes, ${freeSpace(staging)} free")
        }

        // 2. fetch
        files.forEachIndexed { i, f ->
            if (cancel.cancelled) throw DownloadException(DownloadException.CANCELLED, "cancelled")
            if (done[i]) {
                onProgress(DownloadProgress(id, f.name, f.bytes, f.bytes, i, files.size))
            } else {
                fetch(id, f, i, files.size, staging, cancel, onProgress)
            }
        }

        // 3. publish
        try {
            store.commit(id, kind, files)
        } catch (e: IOException) {
            throw DownloadException(DownloadException.STORAGE, "cannot publish model: ${e.message}", e)
        }
    }

    private fun fetch(
        id: String,
        spec: ModelFileSpec,
        index: Int,
        count: Int,
        staging: File,
        cancel: CancelToken,
        onProgress: (DownloadProgress) -> Unit,
    ) {
        val part = File(staging, spec.name + PART)
        val target = File(staging, spec.name)
        val throttle = ProgressThrottle(progressIntervalMs, nowMs)
        var restarted = false

        while (true) {
            var offset = if (part.isFile) part.length() else 0L
            if (offset > spec.bytes) {
                part.delete()
                offset = 0
            }
            if (offset == spec.bytes) break // complete from an earlier run, verify below

            val conn = open(spec.url, offset)
            try {
                val code = conn.responseCode
                val append: Boolean
                when {
                    code == 206 && contentRangeStart(conn) == offset -> append = true
                    code == 200 -> { // server ignored Range (or fresh start): restart the file
                        append = false
                        offset = 0
                    }
                    code == 206 || code == 416 -> { // unusable range: one clean restart, then give up
                        if (restarted) throw DownloadException(DownloadException.NETWORK, "server cannot serve ranges for ${spec.name}")
                        restarted = true
                        part.delete()
                        continue
                    }
                    else -> throw DownloadException(DownloadException.NETWORK, "HTTP $code for ${spec.name}")
                }
                copy(id, spec, index, count, conn.inputStream, part, append, offset, cancel, throttle, onProgress)
            } catch (e: DownloadException) {
                throw e
            } catch (e: IOException) {
                throw ioFailure(e)
            } finally {
                conn.disconnect()
            }
            break
        }

        if (part.length() < spec.bytes) {
            throw DownloadException(DownloadException.NETWORK, "connection closed after ${part.length()} of ${spec.bytes} bytes of ${spec.name}")
        }
        if (part.length() > spec.bytes || sha256(part) != spec.sha256) {
            part.delete()
            throw DownloadException(DownloadException.CHECKSUM, "checksum mismatch for ${spec.name}")
        }
        try {
            Files.move(part.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
        } catch (e: IOException) {
            throw ioFailure(e)
        }
        onProgress(DownloadProgress(id, spec.name, spec.bytes, spec.bytes, index, count))
    }

    private fun copy(
        id: String,
        spec: ModelFileSpec,
        index: Int,
        count: Int,
        input: InputStream,
        part: File,
        append: Boolean,
        startOffset: Long,
        cancel: CancelToken,
        throttle: ProgressThrottle,
        onProgress: (DownloadProgress) -> Unit,
    ) {
        var loaded = startOffset
        val buf = ByteArray(bufferSize)
        FileOutputStream(part, append).use { out ->
            input.use { ins ->
                if (throttle.shouldEmit(force = true)) onProgress(DownloadProgress(id, spec.name, loaded, spec.bytes, index, count))
                while (true) {
                    if (cancel.cancelled) throw DownloadException(DownloadException.CANCELLED, "cancelled")
                    val n = ins.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    loaded += n
                    if (loaded >= spec.bytes) break
                    if (throttle.shouldEmit()) onProgress(DownloadProgress(id, spec.name, loaded, spec.bytes, index, count))
                }
            }
        }
    }

    /** GET with `Range` (when resuming); redirects are followed by hand so the header is preserved. */
    private fun open(url: String, offset: Long): HttpURLConnection {
        var current = url
        for (hop in 0..MAX_REDIRECTS) {
            val conn = try {
                URL(current).openConnection() as HttpURLConnection
            } catch (e: IOException) {
                throw ioFailure(e)
            }
            conn.instanceFollowRedirects = false
            conn.connectTimeout = connectTimeoutMs
            conn.readTimeout = readTimeoutMs
            conn.setRequestProperty("Accept-Encoding", "identity")
            conn.setRequestProperty("User-Agent", "DeskConversations-Android")
            if (offset > 0) conn.setRequestProperty("Range", "bytes=$offset-")
            try {
                val code = conn.responseCode
                if (code in 301..303 || code == 307 || code == 308) {
                    val location = conn.getHeaderField("Location")
                    conn.disconnect()
                    if (location == null) throw DownloadException(DownloadException.NETWORK, "redirect without Location")
                    current = URI(current).resolve(location).toString()
                    continue
                }
                return conn
            } catch (e: DownloadException) {
                throw e
            } catch (e: IOException) {
                conn.disconnect()
                throw ioFailure(e)
            }
        }
        throw DownloadException(DownloadException.NETWORK, "too many redirects")
    }

    private fun contentRangeStart(conn: HttpURLConnection): Long {
        val h = conn.getHeaderField("Content-Range") ?: return -1
        val m = Regex("^bytes (\\d+)-").find(h) ?: return -1
        return m.groupValues[1].toLong()
    }

    private fun ioFailure(e: IOException): DownloadException {
        val msg = e.message ?: ""
        return if (msg.contains("No space left", ignoreCase = true) || msg.contains("ENOSPC")) {
            DownloadException(DownloadException.SPACE, "disk full: $msg", e)
        } else {
            DownloadException(DownloadException.NETWORK, msg.ifEmpty { e.javaClass.simpleName }, e)
        }
    }

    companion object {
        const val PART = ".part"
        const val SPACE_MARGIN_BYTES = 16L * 1024 * 1024
        private const val MAX_REDIRECTS = 5

        fun sha256(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(64 * 1024)
            file.inputStream().use { ins ->
                while (true) {
                    val n = ins.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
