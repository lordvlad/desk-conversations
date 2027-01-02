package com.github.lordvlad.deskconversations.plugins

import android.Manifest
import android.os.Build
import android.view.WindowManager
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.github.lordvlad.deskconversations.logic.ForegroundMode
import com.github.lordvlad.deskconversations.service.ForegroundAudioService

@CapacitorPlugin(
    name = "ForegroundAudioService",
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications")],
)
class ForegroundAudioServicePlugin : Plugin() {
    private val onStopRequested: () -> Unit = { notifyListeners("stopRequested", JSObject()) }

    override fun load() {
        ForegroundAudioService.Controller.stopRequested += onStopRequested
    }

    override fun handleOnDestroy() {
        ForegroundAudioService.Controller.stopRequested -= onStopRequested
        ForegroundAudioService.Controller.stop(context)
        setKeepScreenOn(false)
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val mode = ForegroundMode.parse(call.getString("mode")) ?: return call.reject("unknown mode", "invalid-argument")
        ForegroundAudioService.Controller
            .start(context, mode, call.getString("title"), call.getString("text"), call.getString("stopLabel"))
            .whenComplete { _, err -> if (err == null) call.resolve() else call.reject(err.message ?: "cannot start the foreground service", "start-failed") }
    }

    @PluginMethod
    fun update(call: PluginCall) {
        val mode = ForegroundAudioService.Controller.currentMode ?: return call.reject("not running", "not-running")
        ForegroundAudioService.Controller
            .start(context, mode, call.getString("title"), call.getString("text"), null)
            .whenComplete { _, err -> if (err == null) call.resolve() else call.reject(err.message ?: "cannot update", "start-failed") }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        ForegroundAudioService.Controller.stop(context)
        call.resolve()
    }

    @PluginMethod
    fun isRunning(call: PluginCall) {
        call.resolve(JSObject().put("running", ForegroundAudioService.Controller.running))
    }

    @PluginMethod
    fun keepScreenOn(call: PluginCall) {
        setKeepScreenOn(call.getBoolean("enabled", false) == true)
        call.resolve()
    }

    private fun setKeepScreenOn(on: Boolean) {
        val act = activity ?: return
        act.runOnUiThread {
            if (on) act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    /** Below Android 13 there is no notification permission: report it as granted. */
    override fun getPermissionStates(): MutableMap<String, PermissionState> {
        val states = super.getPermissionStates()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) states["notifications"] = PermissionState.GRANTED
        return states
    }
}
