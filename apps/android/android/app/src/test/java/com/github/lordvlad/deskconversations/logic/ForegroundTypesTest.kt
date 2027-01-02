package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ForegroundTypesTest {
    @Test
    fun modeParsingUsesTheWireNames() {
        assertEquals(ForegroundMode.MIC_AND_PLAYBACK, ForegroundMode.parse("mic+playback"))
        assertNull(ForegroundMode.parse("video"))
        assertNull(ForegroundMode.parse(null))
    }

    @Test
    fun typeMaskDependsOnModeAndApiLevel() {
        assertNull(ForegroundTypes.forMode(ForegroundMode.MIC, 28))
        assertEquals(ForegroundTypes.TYPE_MANIFEST, ForegroundTypes.forMode(ForegroundMode.MIC, 29))
        assertEquals(ForegroundTypes.TYPE_MICROPHONE, ForegroundTypes.forMode(ForegroundMode.MIC, 34))
        assertEquals(ForegroundTypes.TYPE_MEDIA_PROJECTION, ForegroundTypes.forMode(ForegroundMode.PLAYBACK, 34))
        assertEquals(
            ForegroundTypes.TYPE_MEDIA_PROJECTION or ForegroundTypes.TYPE_MICROPHONE,
            ForegroundTypes.forMode(ForegroundMode.MIC_AND_PLAYBACK, 34),
        )
        assertEquals(ForegroundTypes.TYPE_MEDIA_PROJECTION, ForegroundTypes.forMode(ForegroundMode.MIC_AND_PLAYBACK, 29))
    }
}
