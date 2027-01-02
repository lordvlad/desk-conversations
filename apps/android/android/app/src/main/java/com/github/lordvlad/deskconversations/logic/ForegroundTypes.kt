package com.github.lordvlad.deskconversations.logic

/** `mode` strings of the ForegroundAudioService plugin and the foreground-service type mask each needs. */
enum class ForegroundMode(val wire: String, val microphone: Boolean, val projection: Boolean) {
    MIC("mic", true, false),
    PLAYBACK("playback", false, true),
    MIC_AND_PLAYBACK("mic+playback", true, true);

    companion object {
        fun parse(wire: String?): ForegroundMode? = entries.firstOrNull { it.wire == wire }
    }
}

object ForegroundTypes {
    // android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_*
    const val TYPE_MANIFEST = -1
    const val TYPE_MEDIA_PROJECTION = 0x20
    const val TYPE_MICROPHONE = 0x80

    /**
     * Type argument for `startForeground(id, notification, type)`. Types arrived in API 29 (mediaProjection) and
     * API 30 (microphone); below 29 the untyped overload is used (`null`), on 29 the microphone bit does not exist
     * and the manifest declaration applies.
     */
    fun forMode(mode: ForegroundMode, sdk: Int): Int? {
        if (sdk < 29) return null
        var mask = 0
        if (mode.projection) mask = mask or TYPE_MEDIA_PROJECTION
        if (mode.microphone && sdk >= 30) mask = mask or TYPE_MICROPHONE
        return if (mask == 0) TYPE_MANIFEST else mask
    }
}
