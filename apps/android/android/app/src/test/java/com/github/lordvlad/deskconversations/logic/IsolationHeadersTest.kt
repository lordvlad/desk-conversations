package com.github.lordvlad.deskconversations.logic

import org.junit.Assert.assertEquals
import org.junit.Test

class IsolationHeadersTest {
    @Test
    fun addsBothHeadersAndKeepsTheRest() {
        val out = IsolationHeaders.apply(mapOf("Content-Type" to "text/html"))
        assertEquals("same-origin", out["Cross-Origin-Opener-Policy"])
        assertEquals("credentialless", out["Cross-Origin-Embedder-Policy"])
        assertEquals("text/html", out["Content-Type"])
    }

    @Test
    fun nullHeadersAndCaseInsensitiveReplacement() {
        assertEquals(2, IsolationHeaders.apply(null).size)
        val out = IsolationHeaders.apply(mapOf("cross-origin-embedder-policy" to "require-corp"))
        assertEquals(2, out.size)
        assertEquals("credentialless", out["Cross-Origin-Embedder-Policy"])
    }
}
