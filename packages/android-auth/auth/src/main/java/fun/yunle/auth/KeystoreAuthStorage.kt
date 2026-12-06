package `fun`.yunle.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal interface KeystoreCryptoProvider {
    fun encrypt(alias: String, aad: ByteArray, plaintext: ByteArray): ByteArray
    fun decrypt(alias: String, aad: ByteArray, blob: ByteArray): ByteArray
}

internal object AndroidKeystoreCryptoProvider : KeystoreCryptoProvider {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_IV_LENGTH = 12
    private const val GCM_TAG_BITS = 128

    override fun encrypt(alias: String, aad: ByteArray, plaintext: ByteArray): ByteArray {
        var key = getOrCreateSecretKey(alias, forceRegenerate = false)
        val cipher = try {
            Cipher.getInstance(TRANSFORMATION).apply {
                init(Cipher.ENCRYPT_MODE, key)
                updateAAD(aad)
            }
        } catch (_: KeyPermanentlyInvalidatedException) {
            // Re-signing or device lock state change permanently invalidated the old alias:
            // delete and regenerate a fresh key so re-authentication is not permanently blocked.
            key = getOrCreateSecretKey(alias, forceRegenerate = true)
            try {
                Cipher.getInstance(TRANSFORMATION).apply {
                    init(Cipher.ENCRYPT_MODE, key)
                    updateAAD(aad)
                }
            } catch (e: GeneralSecurityException) {
                throw YunleAuthException.StorageUnavailable("AndroidKeyStore 加密不可用", e)
            }
        } catch (e: GeneralSecurityException) {
            throw YunleAuthException.StorageUnavailable("AndroidKeyStore 加密不可用", e)
        }

        val iv = cipher.iv
        if (iv == null || iv.size != GCM_IV_LENGTH) {
            throw YunleAuthException.StorageUnavailable("AndroidKeyStore 返回了无效的随机 IV")
        }
        val ciphertext = try {
            cipher.doFinal(plaintext)
        } catch (e: GeneralSecurityException) {
            throw YunleAuthException.StorageUnavailable("安全凭据加密失败", e)
        }
        return ByteArray(GCM_IV_LENGTH + ciphertext.size).apply {
            System.arraycopy(iv, 0, this, 0, GCM_IV_LENGTH)
            System.arraycopy(ciphertext, 0, this, GCM_IV_LENGTH, ciphertext.size)
        }
    }

    override fun decrypt(alias: String, aad: ByteArray, blob: ByteArray): ByteArray {
        if (blob.size <= GCM_IV_LENGTH) {
            throw YunleAuthException.StorageCorrupted("安全凭据密文长度无效")
        }
        val key = getExistingSecretKey(alias)
            ?: throw YunleAuthException.StorageKeyInvalidated("安全密钥不存在，无法解密已保存凭据")
        val iv = blob.copyOfRange(0, GCM_IV_LENGTH)
        val ciphertext = blob.copyOfRange(GCM_IV_LENGTH, blob.size)
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(aad)
            cipher.doFinal(ciphertext)
        } catch (e: KeyPermanentlyInvalidatedException) {
            throw YunleAuthException.StorageKeyInvalidated("安全密钥已失效，请重新登录", e)
        } catch (e: AEADBadTagException) {
            throw YunleAuthException.StorageCorrupted("安全凭据校验失败或已被篡改", e)
        } catch (e: GeneralSecurityException) {
            throw YunleAuthException.StorageUnavailable("安全凭据解密不可用", e)
        }
    }

    private fun getExistingSecretKey(alias: String): SecretKey? {
        return try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            keyStore.getKey(alias, null) as? SecretKey
        } catch (e: Exception) {
            throw YunleAuthException.StorageUnavailable("AndroidKeyStore 不可用，无法读取安全密钥", e)
        }
    }

    private fun getOrCreateSecretKey(alias: String, forceRegenerate: Boolean): SecretKey {
        return try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (forceRegenerate) {
                runCatching { keyStore.deleteEntry(alias) }
            } else {
                val existing = keyStore.getKey(alias, null) as? SecretKey
                if (existing != null) return existing
            }

            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            generator.init(
                KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generator.generateKey()
        } catch (e: Exception) {
            throw YunleAuthException.StorageUnavailable("AndroidKeyStore 不可用，无法安全保存登录凭据", e)
        }
    }
}

/**
 * Persists both OAuth refresh credentials and pending PKCE flows encrypted via AES-256-GCM
 * inside [Context.getNoBackupFilesDir] (excluded from Android Auto Backup & device transfers),
 * bound to namespace + record type AAD. Fails closed if KeyStore encryption is unavailable.
 */
class KeystoreAuthStorage internal constructor(
    context: Context,
    private val flowTtlMs: Long = AuthSessionStorage.DEFAULT_FLOW_TTL_MS,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val cryptoProvider: KeystoreCryptoProvider = AndroidKeystoreCryptoProvider,
) : AuthSessionStorage {

    constructor(
        context: Context,
        flowTtlMs: Long = AuthSessionStorage.DEFAULT_FLOW_TTL_MS,
        nowMs: () -> Long = { System.currentTimeMillis() },
    ) : this(context, flowTtlMs, nowMs, AndroidKeystoreCryptoProvider)

    private val storageRoot = File(context.applicationContext.noBackupFilesDir, "yunle_auth")

    @Synchronized
    override fun readSession(namespace: String): PersistedAuthSession? {
        val ns = encodeNamespace(namespace)
        val file = sessionFile(ns)
        if (!file.exists()) return null
        val raw = try {
            file.readText(Charsets.UTF_8)
        } catch (e: IOException) {
            throw YunleAuthException.StorageUnavailable("无法读取安全凭据文件", e)
        }
        val plaintext = decryptString(ns, RECORD_TYPE_SESSION, raw)
        return try {
            val obj = JSONObject(plaintext)
            val uid = obj.optString("uid", "").trim()
            val sessionId = obj.optString("sessionId", "").trim()
            val refreshToken = obj.optString("refreshToken", "")
            val issuer = obj.optString("issuer", "").trim()
            val clientId = obj.optString("clientId", "").trim()
            val resource = obj.optString("resource", "").trim()
            if (uid.isEmpty() || sessionId.isEmpty() || issuer.isEmpty() || clientId.isEmpty() || resource.isEmpty()) {
                throw YunleAuthException.StorageCorrupted("已保存的登录会话缺少必要字段")
            }
            PersistedAuthSession(
                version = obj.optInt("version", 1),
                uid = uid,
                sessionId = sessionId,
                namespace = obj.optString("namespace", namespace),
                issuer = issuer,
                clientId = clientId,
                resource = resource,
                refreshToken = refreshToken,
                reauthRequired = obj.optBoolean("reauthRequired", false),
                updatedAtMs = obj.optLong("updatedAtMs", 0L),
                displayName = if (obj.isNull("displayName")) null else obj.optString("displayName", "").takeIf { it.isNotBlank() },
                avatarUrl = if (obj.isNull("avatarUrl")) null else obj.optString("avatarUrl", "").takeIf { it.isNotBlank() },
                profileUpdatedAtMs = if (obj.has("profileUpdatedAtMs") && !obj.isNull("profileUpdatedAtMs")) {
                    obj.optLong("profileUpdatedAtMs")
                } else {
                    null
                },
            )
        } catch (e: YunleAuthException) {
            throw e
        } catch (e: JSONException) {
            throw YunleAuthException.StorageCorrupted("已保存的登录会话格式无效", e)
        }
    }

    @Synchronized
    override fun writeSession(session: PersistedAuthSession?, namespace: String) {
        val ns = encodeNamespace(namespace)
        val file = sessionFile(ns)
        if (session == null) {
            deleteFileStrictly(file, "无法清理安全登录凭据")
            return
        }
        val json = JSONObject().apply {
            put("version", session.version)
            put("uid", session.uid)
            put("sessionId", session.sessionId)
            put("namespace", session.namespace)
            put("issuer", session.issuer)
            put("clientId", session.clientId)
            put("resource", session.resource)
            put("refreshToken", session.refreshToken)
            put("reauthRequired", session.reauthRequired)
            put("updatedAtMs", session.updatedAtMs)
            if (!session.displayName.isNullOrBlank()) put("displayName", session.displayName)
            if (!session.avatarUrl.isNullOrBlank()) put("avatarUrl", session.avatarUrl)
            if (session.profileUpdatedAtMs != null) put("profileUpdatedAtMs", session.profileUpdatedAtMs)
        }.toString()
        val encrypted = encryptString(ns, RECORD_TYPE_SESSION, json)
        writeAtomic(file, encrypted, "无法保存安全登录凭据")
    }

    @Synchronized
    override fun writePendingFlow(flow: PendingAuthFlow, namespace: String) {
        val ns = encodeNamespace(namespace)
        val json = JSONObject().apply {
            put("version", flow.version)
            put("attemptId", flow.attemptId)
            put("state", flow.state)
            put("nonce", flow.nonce)
            put("codeVerifier", flow.codeVerifier)
            put("redirectUri", flow.redirectUri)
            put("issuer", flow.issuer)
            put("clientId", flow.clientId)
            put("resource", flow.resource)
            put("namespace", flow.namespace)
            put("createdAtMs", flow.createdAtMs)
        }.toString()
        val encrypted = encryptString(ns, RECORD_TYPE_PENDING, json)
        writeAtomic(pendingFile(ns), encrypted, "无法保存授权事务")
    }

    @Synchronized
    override fun consumePendingFlow(state: String, namespace: String): PendingAuthFlow? {
        val ns = encodeNamespace(namespace)
        val file = pendingFile(ns)
        if (!file.exists()) return null
        val raw = try {
            file.readText(Charsets.UTF_8)
        } catch (e: IOException) {
            throw YunleAuthException.StorageUnavailable("无法读取授权事务", e)
        }

        val flow = try {
            val json = decryptString(ns, RECORD_TYPE_PENDING, raw)
            val obj = JSONObject(json)
            PendingAuthFlow(
                version = obj.optInt("version", 1),
                attemptId = obj.getString("attemptId"),
                state = obj.getString("state"),
                nonce = obj.getString("nonce"),
                codeVerifier = obj.getString("codeVerifier"),
                redirectUri = obj.getString("redirectUri"),
                issuer = obj.getString("issuer"),
                clientId = obj.getString("clientId"),
                resource = obj.getString("resource"),
                namespace = obj.optString("namespace", namespace),
                createdAtMs = obj.getLong("createdAtMs"),
            )
        } catch (e: YunleAuthException.StorageCorrupted) {
            runCatching { file.delete() }
            return null
        } catch (_: JSONException) {
            runCatching { file.delete() }
            return null
        }

        val ageMs = nowMs() - flow.createdAtMs
        if (ageMs < 0L || ageMs > flowTtlMs) {
            runCatching { file.delete() }
            return null
        }
        if (flow.state != state) {
            // Preserve newer active flow so a stale delayed callback cannot cancel it.
            return null
        }
        deleteFileStrictly(file, "无法消费授权事务")
        return flow
    }

    @Synchronized
    override fun clearPendingFlow(namespace: String, attemptId: String?) {
        val ns = encodeNamespace(namespace)
        val file = pendingFile(ns)
        if (!file.exists()) return
        if (attemptId != null) {
            val raw = try {
                file.readText(Charsets.UTF_8)
            } catch (e: IOException) {
                throw YunleAuthException.StorageUnavailable("无法读取待清理的授权事务", e)
            }
            val existingAttemptId = try {
                val json = decryptString(ns, RECORD_TYPE_PENDING, raw)
                JSONObject(json).optString("attemptId", "")
            } catch (_: YunleAuthException.StorageCorrupted) {
                null
            } catch (_: JSONException) {
                null
            }
            if (existingAttemptId != null && existingAttemptId != attemptId) {
                return
            }
        }
        deleteFileStrictly(file, "无法清理授权事务")
    }

    private fun encryptString(ns: String, recordType: String, plaintext: String): String {
        val alias = keyAlias(ns)
        val aad = buildAad(ns, recordType)
        val cipherBytes = cryptoProvider.encrypt(alias, aad, plaintext.toByteArray(Charsets.UTF_8))
        return PREFIX_GCM + Base64.encodeToString(cipherBytes, Base64.NO_WRAP)
    }

    private fun decryptString(ns: String, recordType: String, blob: String): String {
        if (!blob.startsWith(PREFIX_GCM)) {
            throw YunleAuthException.StorageCorrupted("安全凭据格式不受支持")
        }
        val combined = try {
            Base64.decode(blob.removePrefix(PREFIX_GCM), Base64.NO_WRAP)
        } catch (e: IllegalArgumentException) {
            throw YunleAuthException.StorageCorrupted("安全凭据编码无效", e)
        }
        val alias = keyAlias(ns)
        val aad = buildAad(ns, recordType)
        return cryptoProvider.decrypt(alias, aad, combined).toString(Charsets.UTF_8)
    }

    private fun writeAtomic(target: File, content: String, errorMessage: String) {
        val parent = target.parentFile
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw YunleAuthException.StorageUnavailable(errorMessage)
        }
        val tmp = File(parent, "${target.name}.tmp")
        try {
            tmp.writeText(content, Charsets.UTF_8)
            if (target.exists() && !target.delete()) {
                throw YunleAuthException.StorageUnavailable(errorMessage)
            }
            if (!tmp.renameTo(target)) {
                throw YunleAuthException.StorageUnavailable(errorMessage)
            }
        } catch (e: YunleAuthException) {
            runCatching { tmp.delete() }
            throw e
        } catch (e: IOException) {
            runCatching { tmp.delete() }
            throw YunleAuthException.StorageUnavailable(errorMessage, e)
        }
    }

    private fun deleteFileStrictly(target: File, errorMessage: String) {
        if (target.exists() && !target.delete()) {
            throw YunleAuthException.StorageUnavailable(errorMessage)
        }
    }

    internal fun sessionFileForNamespace(namespace: String): File = sessionFile(encodeNamespace(namespace))
    internal fun pendingFileForNamespace(namespace: String): File = pendingFile(encodeNamespace(namespace))

    private fun sessionFile(encodedNs: String): File = File(File(storageRoot, encodedNs), FILE_SESSION)
    private fun pendingFile(encodedNs: String): File = File(File(storageRoot, encodedNs), FILE_PENDING)

    private fun keyAlias(encodedNs: String): String = "yunle_auth_key_v1_$encodedNs"

    private fun buildAad(encodedNs: String, recordType: String): ByteArray =
        "$encodedNs:$recordType".toByteArray(Charsets.UTF_8)

    internal fun encodeNamespace(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return "default"
        val out = StringBuilder(trimmed.length)
        for (byte in trimmed.toByteArray(Charsets.UTF_8)) {
            val ch = byte.toInt().toChar()
            when {
                ch in '0'..'9' || ch in 'A'..'Z' || ch in 'a'..'z' || ch == '.' || ch == '-' -> out.append(ch)
                ch == '_' -> out.append("__")
                else -> out.append(String.format("_%02x_", byte.toInt() and 0xFF))
            }
        }
        return out.toString()
    }

    companion object {
        private const val PREFIX_GCM = "gcm:v1:"
        private const val FILE_SESSION = "session.v1.enc"
        private const val FILE_PENDING = "pending.v1.enc"
        private const val RECORD_TYPE_SESSION = "session"
        private const val RECORD_TYPE_PENDING = "pending"
    }
}
