package com.github.lordvlad.deskconversations

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import com.github.lordvlad.deskconversations.logic.IsolationHeaders

/**
 * Adds COOP/COEP to everything Capacitor serves from the app bundle, so `crossOriginIsolated` is true from the first
 * paint (SharedArrayBuffer audio rings, threaded WASM) without the PWA's service-worker reload trick.
 */
class IsolatingWebViewClient(bridge: Bridge) : BridgeWebViewClient(bridge) {
    override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
        val response = super.shouldInterceptRequest(view, request) ?: return null
        response.responseHeaders = IsolationHeaders.apply(response.responseHeaders)
        return response
    }
}
