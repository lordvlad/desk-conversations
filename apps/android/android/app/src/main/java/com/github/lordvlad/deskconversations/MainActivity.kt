package com.github.lordvlad.deskconversations

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import com.getcapacitor.BridgeActivity
import com.github.lordvlad.deskconversations.plugins.PluginRegistry

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        PluginRegistry.all.forEach { registerPlugin(it) }
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
    }

    override fun load() {
        super.load()
        // Capacitor starts loading inside load(); swap the client and reload so the first document already carries
        // the isolation headers (a local-asset reload costs a few milliseconds).
        bridge.webViewClient = IsolatingWebViewClient(bridge)
        bridge.reload()
    }
}
