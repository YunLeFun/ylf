package `fun`.yunle.auth

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

object PkceUtils {
    private val secureRandom = SecureRandom()
    private val encoder = Base64.getUrlEncoder().withoutPadding()
    private val verifierRegex = Regex("^[A-Za-z0-9._~-]{43,128}$")

    fun generateRandomToken(byteCount: Int = 32): String {
        if (byteCount !in 16..256) {
            throw YunleAuthException.InvalidConfiguration("byteCount must be between 16 and 256")
        }
        val bytes = ByteArray(byteCount)
        secureRandom.nextBytes(bytes)
        return encoder.encodeToString(bytes)
    }

    fun isValidVerifier(value: String): Boolean = verifierRegex.matches(value)

    fun computeCodeChallenge(verifier: String): String {
        if (!isValidVerifier(verifier)) {
            throw YunleAuthException.InvalidConfiguration(
                "Invalid PKCE code_verifier: must be 43-128 unreserved characters",
            )
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.UTF_8))
        return encoder.encodeToString(digest)
    }
}
