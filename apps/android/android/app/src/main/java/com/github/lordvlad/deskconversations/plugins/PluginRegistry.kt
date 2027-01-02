package com.github.lordvlad.deskconversations.plugins

import com.getcapacitor.Plugin

/** Every native plugin of the app; `MainActivity` registers them before the bridge starts. */
object PluginRegistry {
    val all: List<Class<out Plugin>> = listOf(
        NativeSpeechRecognizerPlugin::class.java,
        SherpaOnnxEnginePlugin::class.java,
        GoogleSttPlugin::class.java,
        PlaybackCapturePlugin::class.java,
        ForegroundAudioServicePlugin::class.java,
        SecureStorePlugin::class.java,
        HapticsPlugin::class.java,
    )
}
