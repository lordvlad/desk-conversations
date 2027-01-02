package com.github.lordvlad.deskconversations.logic

/**
 * Cross-origin isolation for the app origin (`https://localhost`): the web app needs `crossOriginIsolated` for its
 * SharedArrayBuffer audio rings and worker pipelines. The PWA gets the headers from its service worker; in the app
 * the WebView client adds them to every locally served response (`credentialless` keeps cross-origin model/CDN
 * fetches working, same choice as the PWA).
 */
object IsolationHeaders {
    private val required = linkedMapOf(
        "Cross-Origin-Opener-Policy" to "same-origin",
        "Cross-Origin-Embedder-Policy" to "credentialless",
    )

    fun apply(existing: Map<String, String>?): Map<String, String> {
        val out = LinkedHashMap<String, String>(existing ?: emptyMap())
        for ((name, value) in required) {
            out.keys.filter { it.equals(name, ignoreCase = true) }.forEach(out::remove)
            out[name] = value
        }
        return out
    }
}
