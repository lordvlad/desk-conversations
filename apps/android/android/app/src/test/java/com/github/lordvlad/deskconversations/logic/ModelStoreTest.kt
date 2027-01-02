package com.github.lordvlad.deskconversations.logic

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class ModelStoreTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val sha = "a".repeat(64)

    private fun json(vararg files: JSONObject) = JSONArray(files.toList())

    private fun file(name: String = "encoder.onnx", url: String = "https://huggingface.co/x/resolve/abc/encoder.onnx", sha256: String = sha, bytes: Long = 5) =
        JSONObject().put("name", name).put("url", url).put("sha256", sha256).put("bytes", bytes)

    private fun invalidCode(block: () -> Unit): String {
        try {
            block()
        } catch (e: DownloadException) {
            return e.code
        }
        fail("expected DownloadException")
        return ""
    }

    @Test
    fun parseAllAcceptsTheCatalogShapeAndNormalisesHexCase() {
        val specs = ModelFileSpec.parseAll(json(file(sha256 = sha.uppercase()), file(name = "tokens.txt")))
        assertEquals(2, specs.size)
        assertEquals(sha, specs[0].sha256)
        assertEquals(5L, specs[0].bytes)
    }

    @Test
    fun parseAllRejectsUnsafeOrIncompleteSpecs() {
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(JSONArray()) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(null) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(url = "http://insecure.example/x"))) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(name = "../evil.onnx"))) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(name = "a/b.onnx"))) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(name = "model.json"))) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(name = "x.onnx.part"))) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(sha256 = "abc"))) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(bytes = 0))) })
        assertEquals("invalid", invalidCode { ModelFileSpec.parseAll(json(file(), file())) })
    }

    @Test
    fun speakerModelFileNamesWithPlusAreAccepted() {
        val specs = ModelFileSpec.parseAll(json(file(name = "wespeaker_en_voxceleb_CAM++.onnx")))
        assertEquals("wespeaker_en_voxceleb_CAM++.onnx", specs.single().name)
    }

    @Test
    fun modelIdsCannotEscapeTheStore() {
        for (bad in listOf("../x", "a/b", "A", "", ".hidden", "x.partial", "x.old", "x".repeat(65))) {
            assertEquals(bad, "invalid", invalidCode { ModelStore.requireValidId(bad) })
        }
        assertEquals("zipformer-en-2023-06-26", ModelStore.requireValidId("zipformer-en-2023-06-26"))
        assertEquals("invalid", invalidCode { ModelStore.requireValidKind("tts") })
    }

    private fun stage(store: ModelStore, id: String, content: Map<String, String>): List<ModelFileSpec> {
        val staging = store.stagingDir(id)
        staging.mkdirs()
        return content.map { (n, c) ->
            File(staging, n).writeText(c)
            ModelFileSpec(n, "https://x/$n", sha, c.length.toLong())
        }
    }

    @Test
    fun commitPublishesAtomicallyAndListsKindAndSize() {
        val store = ModelStore(tmp.newFolder("models"))
        val specs = stage(store, "m1", mapOf("a.onnx" to "12345", "tokens.txt" to "ab"))
        File(store.stagingDir("m1"), "stray.tmp").writeText("junk")
        assertTrue(store.installedModels().isEmpty()) // a staged download is not installed

        store.commit("m1", "asr", specs)

        assertFalse(store.stagingDir("m1").exists())
        assertFalse(File(store.dir("m1"), "stray.tmp").exists())
        assertEquals(listOf(InstalledModel("m1", "asr", 7)), store.installedModels())
        assertEquals("asr", store.get("m1")?.kind)
    }

    @Test
    fun recommitReplacesAnInstalledModel() {
        val store = ModelStore(tmp.newFolder("models"))
        store.commit("m1", "speaker", stage(store, "m1", mapOf("old.onnx" to "old")))
        store.commit("m1", "speaker", stage(store, "m1", mapOf("new.onnx" to "newer")))
        assertFalse(File(store.dir("m1"), "old.onnx").exists())
        assertEquals(5L, store.get("m1")!!.bytes)
        assertFalse(File(store.root, "m1.old").exists())
    }

    @Test
    fun damagedOrPartialModelsAreNotListed() {
        val store = ModelStore(tmp.newFolder("models"))
        store.commit("m1", "asr", stage(store, "m1", mapOf("a.onnx" to "12345")))
        File(store.dir("m1"), "a.onnx").writeText("123") // truncated on disk
        assertNull(store.get("m1"))
        store.commit("m2", "asr", stage(store, "m2", mapOf("a.onnx" to "12345")))
        File(store.dir("m2"), "a.onnx").delete()
        assertTrue(store.installedModels().isEmpty())
        File(store.root, "m3").mkdirs() // no marker
        stage(store, "m4", mapOf("a.onnx" to "1")) // only staged
        assertTrue(store.installedModels().isEmpty())
    }

    @Test
    fun deleteRemovesInstalledAndPartialData() {
        val store = ModelStore(tmp.newFolder("models"))
        store.commit("m1", "asr", stage(store, "m1", mapOf("a.onnx" to "12345")))
        stage(store, "m1", mapOf("b.onnx.part" to "zz"))
        store.delete("m1")
        assertFalse(store.dir("m1").exists())
        assertFalse(store.stagingDir("m1").exists())
        assertTrue(store.installedModels().isEmpty())
    }

    private fun touch(dir: File, vararg names: String) = names.forEach { File(dir, it).writeText("x") }

    @Test
    fun transducerResolverPrefersInt8AndNeedsAllParts() {
        val dir = tmp.newFolder("asr")
        touch(dir, "encoder-epoch-99.onnx", "encoder-epoch-99.int8.onnx", "decoder-epoch-99.onnx", "joiner-epoch-99.int8.onnx", "tokens.txt")
        val files = ModelFiles.resolveTransducer(dir)!!
        assertEquals("encoder-epoch-99.int8.onnx", files.encoder.name)
        assertEquals("decoder-epoch-99.onnx", files.decoder.name)
        assertEquals("joiner-epoch-99.int8.onnx", files.joiner.name)
        assertEquals("tokens.txt", files.tokens.name)

        File(dir, "tokens.txt").delete()
        assertNull(ModelFiles.resolveTransducer(dir))
        touch(dir, "tokens.txt")
        File(dir, "joiner-epoch-99.int8.onnx").delete()
        assertNull(ModelFiles.resolveTransducer(dir))
    }

    @Test
    fun transducerResolverHandlesPlainKrokoNames() {
        val dir = tmp.newFolder("kroko")
        touch(dir, "encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt", "model.json")
        assertNotNull(ModelFiles.resolveTransducer(dir))
    }

    @Test
    fun speakerResolverNeedsExactlyOneOnnx() {
        val dir = tmp.newFolder("spk")
        touch(dir, "model.json")
        assertNull(ModelFiles.resolveSpeakerModel(dir))
        touch(dir, "wespeaker_en_voxceleb_CAM++.onnx")
        assertEquals("wespeaker_en_voxceleb_CAM++.onnx", ModelFiles.resolveSpeakerModel(dir)!!.name)
        touch(dir, "other.onnx")
        assertNull(ModelFiles.resolveSpeakerModel(dir))
    }
}
