package `fun`.yunle.auth

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

object PkceUtils {
    private val secureRandom = SecureRandom()
    private val encoder = Base64.getUrlEncoder().withoutPadding()
    private val unpaddedBase64UrlRegex = Regex("^[A-Za-z0-9_-]+$")
    private val verifierRegex = Regex("^[A-Za-z0-9._~-]{43,128}$")

    fun generateRandomToken(byteCount: Int = 32): String {
        if (byteCount !in 16..256) {
            throw YunleAuthException.InvalidConfiguration("byteCount must be between 16 and 256")
        }
        val bytes = ByteArray(byteCount)
        secureRandom.nextBytes(bytes)
        return encodeBase64Url(bytes)
    }

    fun isValidVerifier(value: String): Boolean = verifierRegex.matches(value)

    fun computeCodeChallenge(verifier: String): String {
        if (!isValidVerifier(verifier)) {
            throw YunleAuthException.InvalidConfiguration(
                "Invalid PKCE code_verifier: must be 43-128 unreserved characters",
            )
        }
        return sha256Base64Url(verifier.toByteArray(Charsets.UTF_8))
    }

    fun sha256Base64Url(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return encodeBase64Url(digest)
    }

    fun encodeBase64Url(bytes: ByteArray): String = encoder.encodeToString(bytes)

    fun decodeBase64Url(value: String): ByteArray? {
        if (value.isEmpty() || value.length % 4 == 1 || !unpaddedBase64UrlRegex.matches(value)) {
            return null
        }
        return runCatching { Base64.getUrlDecoder().decode(value) }.getOrNull()
    }
}
