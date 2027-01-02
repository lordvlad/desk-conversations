package com.github.lordvlad.deskconversations.plugins

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.github.lordvlad.deskconversations.logic.SealedBox
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory

/**
 * Keystore-backed secrets. One non-exportable AES-256-GCM key lives in the Android Keystore (StrongBox when the
 * device has it, otherwise the TEE). It seals (a) a random 32-byte vault key that the web layer imports into
 * WebCrypto for the credential vault and (b) arbitrary small values for `platform.secureStorage`. Only ciphertext
 * touches disk (private SharedPreferences, excluded from backups).
 */
@CapacitorPlugin(name = "SecureStore")
class SecureStorePlugin : Plugin() {
    private val prefs: SharedPreferences by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
    private val lock = Any()

    @PluginMethod
    fun getVaultKey(call: PluginCall) {
        try {
            val bytes = synchronized(lock) {
                val stored = prefs.getString(VAULT_SLOT, null)
                if (stored != null) {
                    SealedBox.open(wrapKey(), Base64.decode(stored, Base64.NO_WRAP), VAULT_SLOT.toByteArray())
                } else {
                    val fresh = SealedBox.randomBytes(32)
                    prefs.edit().putString(VAULT_SLOT, Base64.encodeToString(SealedBox.seal(wrapKey(), fresh, VAULT_SLOT.toByteArray()), Base64.NO_WRAP)).apply()
                    fresh
                }
            }
            call.resolve(JSObject().put("key", Base64.encodeToString(bytes, Base64.NO_WRAP)).put("hardwareBacked", hardwareBacked()))
            bytes.fill(0)
        } catch (e: Exception) {
            call.reject("Keystore error: ${e.message}", "keystore")
        }
    }

    @PluginMethod
    fun get(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("key is required", "invalid-argument")
        try {
            val stored = prefs.getString(slot(key), null)
            val value = stored?.let { String(SealedBox.open(wrapKey(), Base64.decode(it, Base64.NO_WRAP), slot(key).toByteArray()), Charsets.UTF_8) }
            call.resolve(JSObject().put("value", value ?: JSObject.NULL))
        } catch (e: Exception) {
            call.reject("Keystore error: ${e.message}", "keystore")
        }
    }

    @PluginMethod
    fun set(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("key is required", "invalid-argument")
        val value = call.getString("value") ?: return call.reject("value is required", "invalid-argument")
        try {
            val sealed = SealedBox.seal(wrapKey(), value.toByteArray(Charsets.UTF_8), slot(key).toByteArray())
            prefs.edit().putString(slot(key), Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
            call.resolve()
        } catch (e: Exception) {
            call.reject("Keystore error: ${e.message}", "keystore")
        }
    }

    @PluginMethod
    fun remove(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("key is required", "invalid-argument")
        prefs.edit().remove(slot(key)).apply()
        call.resolve()
    }

    @PluginMethod
    fun isHardwareBacked(call: PluginCall) {
        call.resolve(JSObject().put("hardwareBacked", try { hardwareBacked() } catch (_: Exception) { false }))
    }

    private fun slot(key: String) = "kv:$key"

    private fun wrapKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return generate(strongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && context.packageManager.hasSystemFeature("android.hardware.strongbox_keystore"))
    }

    private fun generate(strongBox: Boolean): SecretKey {
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .apply { if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) setIsStrongBoxBacked(true) }
            .build()
        return try {
            KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).apply { init(spec) }.generateKey()
        } catch (e: StrongBoxUnavailableException) {
            generate(strongBox = false)
        }
    }

    private fun hardwareBacked(): Boolean {
        val key = wrapKey()
        val info = SecretKeyFactory.getInstance(key.algorithm, ANDROID_KEYSTORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT || info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX
        } else {
            @Suppress("DEPRECATION") info.isInsideSecureHardware
        }
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "dc_secure_store_v1"
        const val PREFS = "dc_secure_store"
        const val VAULT_SLOT = "vault-key"
    }
}
