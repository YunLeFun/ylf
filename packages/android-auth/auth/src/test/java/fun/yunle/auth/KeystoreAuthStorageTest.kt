package `fun`.yunle.auth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private class AesGcmJvmTestCryptoProvider : KeystoreCryptoProvider {
    private val keys = mutableMapOf<String, SecretKey>()
    private val rng = SecureRandom()
    var failTransiently: Boolean = false

    fun invalidateKey(alias: String) {
        keys.remove(alias)
    }

    override fun encrypt(alias: String, aad: ByteArray, plaintext: ByteArray): ByteArray {
        if (failTransiently) {
            throw YunleAuthException.StorageUnavailable("Transient KeyStore outage")
        }
        val key = keys.getOrPut(alias) {
            val raw = ByteArray(32).also { rng.nextBytes(it) }
            SecretKeySpec(raw, "AES")
        }
        val iv = ByteArray(12).also { rng.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        cipher.updateAAD(aad)
        val ct = cipher.doFinal(plaintext)
        return ByteArray(12 + ct.size).apply {
            System.arraycopy(iv, 0, this, 0, 12)
            System.arraycopy(ct, 0, this, 12, ct.size)
        }
    }

    override fun decrypt(alias: String, aad: ByteArray, blob: ByteArray): ByteArray {
        if (failTransiently) {
            throw YunleAuthException.StorageUnavailable("Transient KeyStore outage")
        }
        val key = keys[alias]
            ?: throw YunleAuthException.StorageKeyInvalidated("Key invalidated")
        if (blob.size <= 12) throw YunleAuthException.StorageCorrupted("Short ciphertext")
        val iv = blob.copyOfRange(0, 12)
        val ct = blob.copyOfRange(12, blob.size)
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            cipher.updateAAD(aad)
            cipher.doFinal(ct)
        } catch (e: AEADBadTagException) {
            throw YunleAuthException.StorageCorrupted("Tampered ciphertext or AAD mismatch", e)
        }
    }
}

@RunWith(RobolectricTestRunner::class)
class KeystoreAuthStorageTest {
    @Test
    fun `encrypts both session and pending flow in noBackupFilesDir with fresh IV and AAD isolation`() {
        val context = RuntimeEnvironment.getApplication()
        val crypto = AesGcmJvmTestCryptoProvider()
        val storage = KeystoreAuthStorage(context = context, cryptoProvider = crypto)

        val session = PersistedAuthSession(
            uid = "u1",
            sessionId = "s1",
            namespace = "official",
            issuer = "https://auth.yunle.fun/api/auth",
            clientId = "todo-android",
            resource = "https://todo-api.yunle.fun",
            refreshToken = "rt_secret",
            updatedAtMs = 1000L,
        )
        storage.writeSession(session, "official")
        val sessionFile = storage.sessionFileForNamespace("official")
        assertTrue(sessionFile.absolutePath.contains(context.noBackupFilesDir.absolutePath))
        val blob1 = sessionFile.readText(Charsets.UTF_8)
        assertTrue(blob1.startsWith("gcm:v1:"))

        // Writing same session again must use a fresh random IV.
        storage.writeSession(session, "official")
        val blob2 = sessionFile.readText(Charsets.UTF_8)
        assertNotEquals(blob1, blob2)
        assertEquals(session, storage.readSession("official"))

        // Pending flow is also encrypted in noBackupFilesDir (never plaintext verifier).
        val flow = PendingAuthFlow(
            attemptId = "a1",
            state = "state-1",
            nonce = "nonce-1",
            codeVerifier = "secret_verifier_12345678901234567890123456789012345",
            redirectUri = "fun.yunle.todo:/oauth/callback",
            issuer = "https://auth.yunle.fun/api/auth",
            clientId = "todo-android",
            resource = "https://todo-api.yunle.fun",
            namespace = "official",
            createdAtMs = System.currentTimeMillis(),
        )
        storage.writePendingFlow(flow, "official")
        val pendingFile = storage.pendingFileForNamespace("official")
        val pendingBlob = pendingFile.readText(Charsets.UTF_8)
        assertTrue(pendingBlob.startsWith("gcm:v1:"))
        assertTrue(!pendingBlob.contains("secret_verifier"))

        // Swapping pending ciphertext into session slot must fail AAD tag verification!
        sessionFile.writeText(pendingBlob, Charsets.UTF_8)
        try {
            storage.readSession("official")
            fail("Expected StorageCorrupted on AAD type mismatch")
        } catch (_: YunleAuthException.StorageCorrupted) {
            // expected
        }

        // Transient KeyStore unavailability must preserve pending ciphertext instead of deleting it.
        crypto.failTransiently = true
        try {
            storage.consumePendingFlow("state-1", "official")
            fail("Expected StorageUnavailable")
        } catch (_: YunleAuthException.StorageUnavailable) {
            assertTrue(pendingFile.exists())
        }
        crypto.failTransiently = false

        // Consuming pending flow returns original flow once.
        val consumed = storage.consumePendingFlow("state-1", "official")
        assertNotNull(consumed)
        assertEquals(flow.codeVerifier, consumed?.codeVerifier)
        assertNull(storage.consumePendingFlow("state-1", "official"))
    }

    @Test
    fun `distinct punctuation namespaces do not collide`() {
        val context = RuntimeEnvironment.getApplication()
        val crypto = AesGcmJvmTestCryptoProvider()
        val storage = KeystoreAuthStorage(context = context, cryptoProvider = crypto)

        val encodedSlash = storage.encodeNamespace("a/b")
        val encodedColon = storage.encodeNamespace("a:b")
        val encodedUnderscore = storage.encodeNamespace("a_b")
        assertNotEquals(encodedSlash, encodedColon)
        assertNotEquals(encodedSlash, encodedUnderscore)
        assertNotEquals(encodedColon, encodedUnderscore)

        val base = PersistedAuthSession(
            uid = "u1",
            sessionId = "s1",
            namespace = "a/b",
            issuer = "https://auth.yunle.fun/api/auth",
            clientId = "c1",
            resource = "https://api.yunle.fun",
            refreshToken = "rt_slash",
            updatedAtMs = 1L,
        )
        storage.writeSession(base, "a/b")
        storage.writeSession(base.copy(uid = "u2", namespace = "a:b", refreshToken = "rt_colon"), "a:b")
        assertEquals("u1", storage.readSession("a/b")?.uid)
        assertEquals("u2", storage.readSession("a:b")?.uid)
    }

    @Test
    fun `invalidated key throws StorageKeyInvalidated and default keystore fails closed under robolectric`() {
        val context = RuntimeEnvironment.getApplication()
        val crypto = AesGcmJvmTestCryptoProvider()
        val storage = KeystoreAuthStorage(context = context, cryptoProvider = crypto)

        storage.writeSession(
            PersistedAuthSession(
                uid = "u1",
                sessionId = "s1",
                namespace = "ns",
                issuer = "https://auth.yunle.fun/api/auth",
                clientId = "c1",
                resource = "https://api.yunle.fun",
                refreshToken = "rt",
                updatedAtMs = 1L,
            ),
            "ns",
        )
        crypto.invalidateKey("yunle_auth_key_v1_ns")
        try {
            storage.readSession("ns")
            fail("Expected StorageKeyInvalidated")
        } catch (_: YunleAuthException.StorageKeyInvalidated) {
            // expected
        }

        val defaultStorage = KeystoreAuthStorage(context = context)
        try {
            defaultStorage.writePendingFlow(
                PendingAuthFlow(
                    attemptId = "a1",
                    state = "st",
                    nonce = "nn",
                    codeVerifier = "verifier_1234567890123456789012345678901234567890",
                    redirectUri = "fun.yunle.todo:/oauth/callback",
                    issuer = "https://auth.yunle.fun/api/auth",
                    clientId = "c1",
                    resource = "https://api.yunle.fun",
                    namespace = "ns2",
                    createdAtMs = 1L,
                ),
                "ns2",
            )
            fail("Expected fail-closed StorageUnavailable when AndroidKeyStore is missing")
        } catch (_: YunleAuthException.StorageUnavailable) {
            // expected
        }
    }
}
