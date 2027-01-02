package com.github.lordvlad.deskconversations.logic

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/** Download failure with one of the stable codes the JS side switches on. */
class DownloadException(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause) {
    companion object {
        const val CHECKSUM = "checksum"
        const val NETWORK = "network"
        const val SPACE = "space"
        const val CANCELLED = "cancelled"
        const val INVALID = "invalid"
        const val STORAGE = "storage"
    }
}

/** One file of a model as the JS catalog describes it. */
data class ModelFileSpec(val name: String, val url: String, val sha256: String, val bytes: Long) {
    companion object {
        private val NAME = Regex("^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$")
        private val SHA256 = Regex("^[0-9a-f]{64}$")
        const val MARKER = "model.json"

        fun validate(f: ModelFileSpec) {
            if (!NAME.matches(f.name) || f.name == MARKER || f.name.endsWith(".part")) {
                throw DownloadException(DownloadException.INVALID, "invalid file name '${f.name}'")
            }
            if (f.url.isEmpty()) throw DownloadException(DownloadException.INVALID, "url of '${f.name}' is empty")
            if (!SHA256.matches(f.sha256)) throw DownloadException(DownloadException.INVALID, "sha256 of '${f.name}' must be 64 lower-case hex digits")
            if (f.bytes <= 0) throw DownloadException(DownloadException.INVALID, "bytes of '${f.name}' must be positive")
        }

        /** Parses and validates the `files` array of `downloadModel` (urls must be https). */
        fun parseAll(array: JSONArray?): List<ModelFileSpec> {
            if (array == null || array.length() == 0) throw DownloadException(DownloadException.INVALID, "files must not be empty")
            val out = ArrayList<ModelFileSpec>(array.length())
            for (i in 0 until array.length()) {
                val o = array.optJSONObject(i) ?: throw DownloadException(DownloadException.INVALID, "files[$i] is not an object")
                val f = ModelFileSpec(o.optString("name"), o.optString("url"), o.optString("sha256").lowercase(), o.optLong("bytes", 0))
                validate(f)
                if (!f.url.startsWith("https://")) throw DownloadException(DownloadException.INVALID, "url must be https: ${f.url}")
                out.add(f)
            }
            if (out.map { it.name }.toSet().size != out.size) throw DownloadException(DownloadException.INVALID, "duplicate file names")
            return out
        }
    }
}

data class InstalledModel(val id: String, val kind: String, val bytes: Long)

/**
 * `<root>/<id>/` holds an installed model: its files plus a `model.json` marker (id, kind, files with size + sha256)
 * that is written last. Downloads happen in `<root>/<id>.partial/` and are published with one atomic directory rename,
 * so a model is either fully verified or not listed at all - an interrupted download can only leave a `.partial` dir
 * that the next attempt resumes from.
 */
class ModelStore(val root: File) {
    fun dir(id: String): File = File(root, requireValidId(id))

    fun stagingDir(id: String): File = File(root, requireValidId(id) + PARTIAL_SUFFIX)

    fun installedModels(): List<InstalledModel> {
        val dirs = root.listFiles { f -> f.isDirectory && !f.name.endsWith(PARTIAL_SUFFIX) && !f.name.endsWith(OLD_SUFFIX) } ?: return emptyList()
        return dirs.sortedBy { it.name }.mapNotNull { readMarker(it) }
    }

    fun get(id: String): InstalledModel? = readMarker(dir(id))

    /** Writes the marker, drops stray files and atomically publishes the staging dir as `<id>`. */
    fun commit(id: String, kind: String, files: List<ModelFileSpec>) {
        val staging = stagingDir(id)
        val marker = JSONObject()
            .put("id", id)
            .put("kind", kind)
            .put(
                "files",
                JSONArray(files.map { JSONObject().put("name", it.name).put("bytes", it.bytes).put("sha256", it.sha256) }),
            )
        val keep = files.map { it.name }.toSet() + ModelFileSpec.MARKER
        staging.listFiles()?.forEach { if (it.name !in keep) it.deleteRecursively() }
        File(staging, ModelFileSpec.MARKER).writeText(marker.toString())

        val target = dir(id)
        val old = File(root, "$id$OLD_SUFFIX")
        old.deleteRecursively()
        if (target.exists()) Files.move(target.toPath(), old.toPath(), StandardCopyOption.ATOMIC_MOVE)
        Files.move(staging.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
        old.deleteRecursively()
    }

    /** Removes the installed model and any partial download. */
    fun delete(id: String) {
        dir(id).deleteRecursively()
        stagingDir(id).deleteRecursively()
        File(root, "$id$OLD_SUFFIX").deleteRecursively()
    }

    private fun readMarker(dir: File): InstalledModel? {
        val m = File(dir, ModelFileSpec.MARKER)
        if (!m.isFile) return null
        return try {
            val o = JSONObject(m.readText())
            val files = o.getJSONArray("files")
            var total = 0L
            for (i in 0 until files.length()) {
                val f = files.getJSONObject(i)
                val disk = File(dir, f.getString("name"))
                if (!disk.isFile || disk.length() != f.getLong("bytes")) return null
                total += disk.length()
            }
            val kind = o.getString("kind")
            if (o.getString("id") != dir.name || (kind != KIND_ASR && kind != KIND_SPEAKER)) null else InstalledModel(dir.name, kind, total)
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        const val KIND_ASR = "asr"
        const val KIND_SPEAKER = "speaker"
        const val PARTIAL_SUFFIX = ".partial"
        const val OLD_SUFFIX = ".old"
        private val ID = Regex("^[a-z0-9][a-z0-9._-]{0,63}$")

        fun requireValidId(id: String): String {
            if (!ID.matches(id) || id.endsWith(PARTIAL_SUFFIX) || id.endsWith(OLD_SUFFIX)) {
                throw DownloadException(DownloadException.INVALID, "invalid model id '$id'")
            }
            return id
        }

        fun requireValidKind(kind: String): String {
            if (kind != KIND_ASR && kind != KIND_SPEAKER) throw DownloadException(DownloadException.INVALID, "invalid model kind '$kind'")
            return kind
        }
    }
}

/** Files of a streaming zipformer transducer inside an installed model directory. */
data class TransducerFiles(val encoder: File, val decoder: File, val joiner: File, val tokens: File)

object ModelFiles {
    /**
     * Picks `encoder*.onnx`, `decoder*.onnx`, `joiner*.onnx` and `tokens.txt`. If several variants are present the
     * int8 one wins, then the shortest name (deterministic). Returns null when a part is missing.
     */
    fun resolveTransducer(dir: File): TransducerFiles? {
        val names = dir.list()?.toList() ?: return null
        val encoder = pick(names, "encoder") ?: return null
        val decoder = pick(names, "decoder") ?: return null
        val joiner = pick(names, "joiner") ?: return null
        if ("tokens.txt" !in names) return null
        return TransducerFiles(File(dir, encoder), File(dir, decoder), File(dir, joiner), File(dir, "tokens.txt"))
    }

    /** The single `.onnx` of a speaker-embedding model directory. */
    fun resolveSpeakerModel(dir: File): File? {
        val onnx = dir.list()?.filter { it.endsWith(".onnx") }?.sorted() ?: return null
        return onnx.singleOrNull()?.let { File(dir, it) }
    }

    private fun pick(names: List<String>, prefix: String): String? =
        names.filter { it.startsWith(prefix) && it.endsWith(".onnx") }
            .sortedWith(compareBy({ if (it.contains(".int8.")) 0 else 1 }, { it.length }, { it }))
            .firstOrNull()
}
