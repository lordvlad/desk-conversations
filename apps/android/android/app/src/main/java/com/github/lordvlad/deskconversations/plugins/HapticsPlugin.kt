package com.github.lordvlad.deskconversations.plugins

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.github.lordvlad.deskconversations.logic.HapticPattern

@CapacitorPlugin(name = "Haptics")
class HapticsPlugin : Plugin() {
    private val vibrator: Vibrator? by lazy {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION") context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }

    @PluginMethod
    fun hasVibrator(call: PluginCall) {
        call.resolve(JSObject().put("supported", vibrator?.hasVibrator() == true))
    }

    @PluginMethod
    fun vibrate(call: PluginCall) {
        val v = vibrator?.takeIf { it.hasVibrator() } ?: return call.reject("No vibrator", "unsupported")
        val pattern = try {
            call.getArray("pattern")?.toList<Any>()?.map { (it as Number).toLong() }
        } catch (_: Exception) {
            null
        } ?: return call.reject("pattern must be an array of numbers", "invalid-argument")
        val amplitudes = try {
            call.getArray("amplitudes")?.toList<Any>()?.map { (it as Number).toInt() }
        } catch (_: Exception) {
            null
        }
        val wave = HapticPattern.toWaveform(pattern, amplitudes) ?: return call.resolve()
        val withAmplitude = amplitudes != null && v.hasAmplitudeControl()
        v.vibrate(
            if (withAmplitude) VibrationEffect.createWaveform(wave.timings, wave.amplitudes, -1)
            else VibrationEffect.createWaveform(wave.timings, -1),
        )
        call.resolve()
    }

    @PluginMethod
    fun effect(call: PluginCall) {
        val v = vibrator?.takeIf { it.hasVibrator() } ?: return call.reject("No vibrator", "unsupported")
        val id = when (call.getString("name")) {
            "click" -> EFFECT_CLICK
            "doubleClick" -> EFFECT_DOUBLE_CLICK
            "heavyClick" -> EFFECT_HEAVY_CLICK
            "tick" -> EFFECT_TICK
            else -> return call.reject("unknown effect", "invalid-argument")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            v.vibrate(VibrationEffect.createPredefined(id))
        } else {
            val ms = when (id) { EFFECT_TICK -> 10L; EFFECT_HEAVY_CLICK -> 60L; else -> 30L }
            v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
        }
        call.resolve()
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        vibrator?.cancel()
        call.resolve()
    }

    private companion object {
        // VibrationEffect.EFFECT_* (API 29 constants, inlined so the class loads on API 26–28)
        const val EFFECT_CLICK = 0
        const val EFFECT_DOUBLE_CLICK = 1
        const val EFFECT_TICK = 2
        const val EFFECT_HEAVY_CLICK = 5
    }
}
