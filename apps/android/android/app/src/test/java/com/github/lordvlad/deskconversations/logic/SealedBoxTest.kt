package com.github.lordvlad.deskconversations.logic

import java.security.GeneralSecurityException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class SealedBoxTest {
    private fun key(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    @Test
    fun roundTripWithAad() {
        val k = key()
        val plain = "secret-api-key".toByteArray()
        val sealed = SealedBox.seal(k, plain, "slot:deepgram".toByteArray())
        assertEquals(SealedBox.IV_BYTES + plain.size + 16, sealed.size)
        assertArrayEquals(plain, SealedBox.open(k, sealed, "slot:deepgram".toByteArray()))
    }

    @Test
    fun everySealUsesAFreshIv() {
        val k = key()
        val a = SealedBox.seal(k, ByteArray(8))
        val b = SealedBox.seal(k, ByteArray(8))
        assertFalse(a.copyOfRange(0, 12).contentEquals(b.copyOfRange(0, 12)))
    }

    @Test
    fun wrongKeyWrongAadOrTamperingIsRejected() {
        val k = key()
        val sealed = SealedBox.seal(k, "x".repeat(32).toByteArray(), "a".toByteArray())
        assertThrows(GeneralSecurityException::class.java) { SealedBox.open(key(), sealed, "a".toByteArray()) }
        assertThrows(GeneralSecurityException::class.java) { SealedBox.open(k, sealed, "b".toByteArray()) }
        val tampered = sealed.copyOf().also { it[20] = (it[20].toInt() xor 1).toByte() }
        assertThrows(GeneralSecurityException::class.java) { SealedBox.open(k, tampered, "a".toByteArray()) }
    }

    @Test
    fun truncatedPayloadIsRejectedBeforeDecrypting() {
        assertThrows(IllegalArgumentException::class.java) { SealedBox.open(key(), ByteArray(20)) }
    }
}
