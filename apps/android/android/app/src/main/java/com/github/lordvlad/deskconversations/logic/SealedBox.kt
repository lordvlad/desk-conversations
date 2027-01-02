package com.github.lordvlad.deskconversations.logic

import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * AES-256-GCM envelope `iv(12) ‖ ciphertext ‖ tag(16)` used by SecureStore. The key is an Android Keystore key in
 * production (non-exportable, hardware-backed where possible) and a plain software key in unit tests.
 * `aad` binds the ciphertext to its storage slot, so a value cannot be moved to another entry.
 */
object SealedBox {
    const val IV_BYTES = 12
    private const val TAG_BITS = 128
    private val random = SecureRandom()

    fun seal(key: SecretKey, plain: ByteArray, aad: ByteArray = ByteArray(0)): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        // Keystore keys generate their own IV when none is given (randomized encryption is required by the key
        // spec); software keys get a fresh random IV. Either way the IV that was used is read back from the cipher.
        cipher.init(Cipher.ENCRYPT_MODE, key)
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        val ct = cipher.doFinal(plain)
        val iv = cipher.iv
        require(iv.size == IV_BYTES) { "unexpected IV length ${iv.size}" }
        return iv + ct
    }

    /** @throws java.security.GeneralSecurityException for a wrong key, wrong `aad` or tampered data */
    fun open(key: SecretKey, sealed: ByteArray, aad: ByteArray = ByteArray(0)): ByteArray {
        require(sealed.size > IV_BYTES + TAG_BITS / 8) { "sealed payload too short" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES))
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
    }

    fun randomBytes(n: Int): ByteArray = ByteArray(n).also(random::nextBytes)
}
