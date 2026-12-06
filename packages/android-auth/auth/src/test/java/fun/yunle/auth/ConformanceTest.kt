package `fun`.yunle.auth

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

@RunWith(RobolectricTestRunner::class)
class ConformanceTest {
    private fun loadFixtures(): JSONObject {
        val candidates = listOf(
            File("../../auth-conformance/fixtures.json"),
            File("../auth-conformance/fixtures.json"),
            File("../../packages/auth-conformance/fixtures.json"),
            File("packages/auth-conformance/fixtures.json"),
        )
        val file = candidates.firstOrNull { it.isFile }
            ?: error("Could not locate auth-conformance/fixtures.json from ${File(".").absolutePath}")
        return JSONObject(file.readText(Charsets.UTF_8))
    }

    private fun JSONObject.appliesToAndroid(): Boolean {
        val arr = getJSONArray("appliesTo")
        return (0 until arr.length()).any { arr.getString(it) == "android" }
    }

    @Test
    fun `pkce vectors match conformance fixtures`() {
        val cases = loadFixtures().getJSONArray("pkce")
        for (i in 0 until cases.length()) {
            val tc = cases.getJSONObject(i)
            if (!tc.appliesToAndroid()) continue
            val id = tc.getString("id")
            val verifier = tc.getString("verifier")
            val expectedValid = tc.getBoolean("expectedValid")

            assertEquals(id, expectedValid, PkceUtils.isValidVerifier(verifier))
            if (expectedValid && tc.has("expectedChallenge") && !tc.isNull("expectedChallenge")) {
                assertEquals(id, tc.getString("expectedChallenge"), PkceUtils.computeCodeChallenge(verifier))
            } else if (!expectedValid) {
                try {
                    PkceUtils.computeCodeChallenge(verifier)
                    fail("Expected InvalidConfiguration for $id")
                } catch (_: YunleAuthException.InvalidConfiguration) {
                    // expected
                }
            }
        }
    }

    @Test
    fun `urlSecurity vectors match conformance fixtures`() {
        val cases = loadFixtures().getJSONArray("urlSecurity")
        for (i in 0 until cases.length()) {
            val tc = cases.getJSONObject(i)
            if (!tc.appliesToAndroid()) continue
            val id = tc.getString("id")
            val url = tc.getString("url")
            val allowLocalhost = tc.getBoolean("allowLocalhostHttp")

            assertEquals(id, tc.getBoolean("expectedSecure"), OAuthProtocol.isSecureAuthUrl(url, allowLocalhost))
            if (tc.isNull("expectedNormalizedIssuer")) {
                try {
                    OAuthProtocol.normalizeIssuerUrl(url, allowLocalhost)
                    fail("Expected normalizeIssuerUrl to throw for $id")
                } catch (_: YunleAuthException.InvalidConfiguration) {
                    // expected
                }
            } else {
                assertEquals(
                    id,
                    tc.getString("expectedNormalizedIssuer"),
                    OAuthProtocol.normalizeIssuerUrl(url, allowLocalhost),
                )
            }
        }
    }

    @Test
    fun `nativeCallbacks vectors match conformance fixtures`() {
        val cases = loadFixtures().getJSONArray("nativeCallbacks")
        for (i in 0 until cases.length()) {
            val tc = cases.getJSONObject(i)
            if (!tc.appliesToAndroid()) continue
            val id = tc.getString("id")
            val redirectObj = tc.getJSONObject("redirect")
            val redirect = when (redirectObj.getString("type")) {
                "https" -> AuthRedirect.Https(redirectObj.getString("url"))
                else -> AuthRedirect.CustomScheme(redirectObj.getString("scheme"), redirectObj.getString("path"))
            }

            val actual = OAuthProtocol.parseCallbackUrl(
                rawUrl = tc.getString("callbackUrl"),
                redirect = redirect,
                expectedIssuer = tc.getString("expectedIssuer"),
                requireIss = tc.getBoolean("requireIss"),
            )
            val expected = tc.getJSONObject("expected")
            if (expected.getBoolean("ok")) {
                val success = actual as? CallbackParseResult.Success
                    ?: fail("Expected success for $id, got $actual")
                if (success is CallbackParseResult.Success) {
                    assertEquals(id, expected.getString("code"), success.code)
                    assertEquals(id, expected.getString("state"), success.state)
                    if (expected.has("iss") && !expected.isNull("iss")) {
                        assertEquals(id, expected.getString("iss"), success.iss)
                    }
                }
            } else {
                val failure = actual as? CallbackParseResult.Failure
                    ?: fail("Expected failure for $id, got $actual")
                if (failure is CallbackParseResult.Failure) {
                    if (expected.has("state") && !expected.isNull("state")) {
                        assertEquals(id, expected.getString("state"), failure.state)
                    }
                    when (expected.getString("reason")) {
                        "invalid_callback" -> assertTrue(id, failure.error is YunleAuthException.InvalidCallback)
                        "issuer_mismatch" -> assertTrue(id, failure.error is YunleAuthException.IssuerMismatch)
                        "missing_issuer" -> assertTrue(id, failure.error is YunleAuthException.MissingIssuer)
                        "provider_error" -> {
                            val err = failure.error as? YunleAuthException.ProviderError
                                ?: fail("Expected ProviderError for $id")
                            if (err is YunleAuthException.ProviderError) {
                                assertEquals(id, expected.getString("error"), err.code)
                                if (expected.has("errorDescription") && !expected.isNull("errorDescription")) {
                                    assertEquals(id, expected.getString("errorDescription"), err.description)
                                }
                            }
                        }
                        else -> fail("Unknown reason in fixture $id")
                    }
                }
            }
        }
    }

    @Test
    fun `userinfo vectors match conformance fixtures`() {
        val cases = loadFixtures().getJSONArray("userinfo")
        for (i in 0 until cases.length()) {
            val tc = cases.getJSONObject(i)
            if (!tc.appliesToAndroid()) continue
            val id = tc.getString("id")
            val allowLocalhost = tc.getBoolean("allowLocalhostHttp")
            val payload = tc.getJSONObject("payload").toString()
            val expected = tc.getJSONObject("expected")

            if (expected.getBoolean("ok")) {
                val info = OAuthProtocol.parseUserInfo(payload, allowLocalhost)
                assertEquals(id, expected.getString("sub"), info.sub)
                val expectedName = if (expected.isNull("displayName")) null else expected.getString("displayName")
                val expectedAvatar = if (expected.isNull("avatarUrl")) null else expected.getString("avatarUrl")
                assertEquals(id, expectedName, info.displayName)
                assertEquals(id, expectedAvatar, info.avatarUrl)
                if (expected.has("hasProfileClaims")) {
                    assertEquals(id, expected.getBoolean("hasProfileClaims"), info.hasProfileClaims)
                }
                if (expected.has("pictureRejected")) {
                    assertEquals(id, expected.getBoolean("pictureRejected"), info.pictureRejected)
                }
            } else {
                try {
                    OAuthProtocol.parseUserInfo(payload, allowLocalhost)
                    fail("Expected failure for $id")
                } catch (e: YunleAuthException) {
                    if (expected.getString("reason") == "inactive_account") {
                        assertTrue(id, e is YunleAuthException.InactiveAccount)
                    }
                }
            }
        }
    }
}
