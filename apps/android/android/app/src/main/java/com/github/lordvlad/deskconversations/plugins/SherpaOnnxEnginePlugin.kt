package com.github.lordvlad.deskconversations.plugins

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.github.lordvlad.deskconversations.logic.CancelToken
import com.github.lordvlad.deskconversations.logic.DownloadException
import com.github.lordvlad.deskconversations.logic.ModelDownloader
import com.github.lordvlad.deskconversations.logic.ModelFileSpec
import com.github.lordvlad.deskconversations.logic.ModelFiles
import com.github.lordvlad.deskconversations.logic.ModelStore
import com.github.lordvlad.deskconversations.logic.PcmConvert
import com.github.lordvlad.deskconversations.logic.SherpaText
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/**
 * Offline streaming ASR (sherpa-onnx `OnlineRecognizer`, zipformer transducers) with native speaker embedding and
 * online clustering. Models are downloaded on demand into `filesDir/models/<id>/` (SHA-256 verified, resumable).
 *
 * Codes of rejected calls (stable): `invalid`, `busy`, `checksum`, `network`, `space`, `storage`, `cancelled`,
 * `not-installed`, `unsupported`, `load-failed`, `not-started`.
 */
@CapacitorPlugin(name = "SherpaOnnxEngine")
class SherpaOnnxEnginePlugin : Plugin() {
    private val store: ModelStore by lazy { ModelStore(File(context.filesDir, "models").apply { mkdirs() }) }

    /** start / stop are serialised here; model loading takes seconds and must not run on the bridge thread */
    private val control: ExecutorService = Executors.newSingleThreadExecutor { r -> Thread(r, "sherpa-control").apply { isDaemon = true } }
    private val io: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "sherpa-io").apply { isDaemon = true } }

    private val activeDownloads = ConcurrentHashMap<String, CancelToken>()
    private val session = AtomicReference<SherpaEngineSession?>(null)

    @Volatile
    private var sessionModelIds: Set<String> = emptySet()

    // ---- models ------------------------------------------------------------------------------------------------

    @PluginMethod
    fun getInstalledModels(call: PluginCall) {
        io.execute {
            try {
                val models = JSArray()
                for (m in store.installedModels()) {
                    models.put(JSObject().put("id", m.id).put("kind", m.kind).put("bytes", m.bytes))
                }
                call.resolve(JSObject().put("models", models).put("freeBytes", store.root.usableSpace))
            } catch (e: Exception) {
                call.reject(e.message ?: "cannot list models", "storage")
            }
        }
    }

    @PluginMethod
    fun downloadModel(call: PluginCall) {
        val id: String
        val kind: String
        val files: List<ModelFileSpec>
        try {
            id = ModelStore.requireValidId(call.getString("id") ?: "")
            kind = ModelStore.requireValidKind(call.getString("kind") ?: "")
            files = ModelFileSpec.parseAll(call.getArray("files"))
        } catch (e: DownloadException) {
            call.reject(e.message, e.code)
            return
        }
        val token = CancelToken()
        if (activeDownloads.putIfAbsent(id, token) != null) {
            call.reject("download of '$id' is already running", "busy")
            return
        }
        io.execute {
            try {
                ModelDownloader(store).download(id, kind, files, token) { p ->
                    notifyListeners(
                        "downloadProgress",
                        JSObject()
                            .put("id", p.id)
                            .put("file", p.file)
                            .put("loaded", p.loaded)
                            .put("total", p.total)
                            .put("fileIndex", p.fileIndex)
                            .put("fileCount", p.fileCount),
                    )
                }
                call.resolve()
            } catch (e: DownloadException) {
                call.reject(e.message, e.code)
            } catch (e: Exception) {
                call.reject(e.message ?: e.javaClass.simpleName, "storage")
            } finally {
                activeDownloads.remove(id)
            }
        }
    }

    @PluginMethod
    fun cancelDownload(call: PluginCall) {
        call.getString("id")?.let { activeDownloads[it]?.cancel() }
        call.resolve()
    }

    @PluginMethod
    fun deleteModel(call: PluginCall) {
        val id = try {
            ModelStore.requireValidId(call.getString("id") ?: "")
        } catch (e: DownloadException) {
            call.reject(e.message, e.code)
            return
        }
        if (activeDownloads.containsKey(id) || (session.get() != null && id in sessionModelIds)) {
            call.reject("model '$id' is in use", "busy")
            return
        }
        io.execute {
            try {
                store.delete(id)
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: "cannot delete model", "storage")
            }
        }
    }

    // ---- recognition -------------------------------------------------------------------------------------------

    @PluginMethod
    fun start(call: PluginCall) {
        val asrId = call.getString("asrModelId") ?: ""
        val asrKind = call.getString("asrKind") ?: ""
        val speakerId = call.getString("speakerModelId")
        val diarize = call.getBoolean("diarize") ?: false
        val threads = call.getInt("numThreads")
        val threshold = call.getFloat("speakerThreshold")
        control.execute {
            try {
                call.resolve(startSession(asrId, asrKind, speakerId, diarize, threads, threshold))
            } catch (e: DownloadException) {
                call.reject(e.message, e.code)
            } catch (e: Throwable) {
                call.reject("cannot load models: ${e.message ?: e.javaClass.simpleName}", "load-failed")
            }
        }
    }

    private fun startSession(asrId: String, asrKind: String, speakerId: String?, diarize: Boolean, threads: Int?, threshold: Float?): JSObject {
        if (session.get() != null) throw DownloadException("busy", "already running")
        if (asrKind != "zipformer-transducer") throw DownloadException("unsupported", "asrKind '$asrKind' is not supported")
        ModelStore.requireValidId(asrId)
        if (store.get(asrId)?.kind != ModelStore.KIND_ASR) throw DownloadException("not-installed", "ASR model '$asrId' is not installed")
        val asr = ModelFiles.resolveTransducer(store.dir(asrId))
            ?: throw DownloadException("not-installed", "ASR model '$asrId' lacks encoder/decoder/joiner/tokens files")

        var speakerFile: File? = null
        if (diarize) {
            if (speakerId.isNullOrEmpty()) throw DownloadException("invalid", "speakerModelId is required when diarize is true")
            ModelStore.requireValidId(speakerId)
            if (store.get(speakerId)?.kind != ModelStore.KIND_SPEAKER) throw DownloadException("not-installed", "speaker model '$speakerId' is not installed")
            speakerFile = ModelFiles.resolveSpeakerModel(store.dir(speakerId))
                ?: throw DownloadException("not-installed", "speaker model '$speakerId' has no .onnx file")
        }

        val cores = Runtime.getRuntime().availableProcessors()
        val options = SherpaSessionOptions(
            asr = asr,
            speakerModel = speakerFile,
            numThreads = (threads ?: (cores / 2)).coerceIn(1, 4),
            speakerThreshold = (threshold ?: SherpaEngineSession.DEFAULT_SPEAKER_THRESHOLD).coerceIn(0.05f, 0.95f),
            normalizeCase = SherpaText.isUppercaseOnlyVocabulary(asr.tokens.readText()),
        )
        val opened = SherpaEngineSession.open(
            options,
            emit = { event, data -> notifyListeners(event, data) },
            onClosed = { closed ->
                if (session.compareAndSet(closed, null)) sessionModelIds = emptySet()
            },
        )
        sessionModelIds = setOfNotNull(asrId, speakerId.takeIf { diarize })
        session.set(opened)
        opened.start()
        return JSObject().put("sampleRate", PcmConvert.SAMPLE_RATE)
    }

    @PluginMethod
    fun acceptAudio(call: PluginCall) {
        val s = session.get()
        if (s == null) {
            call.reject("engine is not started", "not-started")
            return
        }
        val pcm = try {
            PcmConvert.base64ToPcm16(call.getString("pcm16Base64") ?: "")
        } catch (e: IllegalArgumentException) {
            call.reject("pcm16Base64 is not valid base64", "invalid")
            return
        }
        s.accept(pcm)
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        control.execute {
            val s = session.get()
            if (s != null) {
                s.stop(STOP_TIMEOUT_MS)
                session.compareAndSet(s, null)
                sessionModelIds = emptySet()
            }
            call.resolve()
        }
    }

    override fun handleOnDestroy() {
        activeDownloads.values.forEach { it.cancel() }
        session.getAndSet(null)?.abort()
        sessionModelIds = emptySet()
        control.shutdownNow()
        io.shutdownNow()
        super.handleOnDestroy()
    }

    private companion object {
        const val STOP_TIMEOUT_MS = 10_000L
    }
}
