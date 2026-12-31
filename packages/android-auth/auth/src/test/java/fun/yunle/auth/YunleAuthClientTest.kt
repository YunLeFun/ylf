package `fun`.yunle.auth

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

private class FakeHttpURLConnection(
    url: URL,
    private val responder: (method: String, url: String, body: String) -> Pair<Int, String>,
) : HttpURLConnection(url) {
    private val outBuffer = ByteArrayOutputStream()
    private var statusCode = 200
    private var responseBody = ""
    private var executed = false

    override fun connect() {}
    override fun disconnect() {}
    override fun usingProxy(): Boolean = false

    override fun getOutputStream(): OutputStream = outBuffer

    private fun ensureExecuted() {
        if (!executed) {
            executed = true
            val body = outBuffer.toString(Charsets.UTF_8.name())
            val (status, resp) = responder(requestMethod, url.toString(), body)
            statusCode = status
            responseBody = resp
        }
    }

    override fun getResponseCode(): Int {
        ensureExecuted()
        return statusCode
    }

    override fun getInputStream(): InputStream {
        ensureExecuted()
        return ByteArrayInputStream(responseBody.toByteArray(Charsets.UTF_8))
    }

    override fun getErrorStream(): InputStream {
        ensureExecuted()
        return ByteArrayInputStream(responseBody.toByteArray(Charsets.UTF_8))
    }
}

@RunWith(RobolectricTestRunner::class)
class YunleAuthClientTest {
    private fun makeConfig(
        redirect: AuthRedirect = AuthRedirect.CustomScheme("fun.yunle.todo", "/oauth/callback"),
        revocationEndpoint: String? = null,
    ) = YunleAuthConfig(
        issuer = "https://auth.yunle.fun/api/auth",
        endpointOverrides = AuthEndpointOverrides(revocationEndpoint = revocationEndpoint),
        clientId = "todo-android",
        redirect = redirect,
        resource = "https://todo-api.yunle.fun",
        scopes = listOf("openid", "offline_access", "todos:read"),
        storageNamespace = "official",
    )

    @Test
    fun `full sign-in verifies PKCE challenge, survives process restart, and blocks rejected callbacks without HTTP`() = runBlocking {
        var now = 1_700_000_000_000L
        val storage = InMemoryAuthStorage(nowMs = { now })
        val config = makeConfig()
        val recordedTokenBodies = CopyOnWriteArrayList<String>()
        val http = OAuthHttpClient(config) { url ->
            FakeHttpURLConnection(url) { _, target, body ->
                when {
                    target.endsWith("/oauth2/token") -> {
                        recordedTokenBodies.add(body)
                        200 to """{"access_token":"at_1","refresh_token":"rt_1","token_type":"Bearer","expires_in":300}"""
                    }
                    target.endsWith("/oauth2/userinfo") -> 200 to """{"sub":"uid-1","name":"YunYou","picture":"https://cdn.yunle.fun/a.png"}"""
                    else -> 404 to ""
                }
            }
        }

        val clientA = YunleAuthClient(config, storage, http, nowMs = { now })
        val req = clientA.beginSignIn(AuthSignInMode.Standard)
        assertTrue(req.authorizationUrl.contains("prompt=consent"))

        // Persisted code_verifier must match browser URL's code_challenge.
        val storedFlow = storage.consumePendingFlow(req.state, "official")!!
        storage.writePendingFlow(storedFlow, "official")
        val expectedChallenge = PkceUtils.computeCodeChallenge(storedFlow.codeVerifier)
        assertTrue(req.authorizationUrl.contains("code_challenge=$expectedChallenge"))

        // Rejected callback (issuer mismatch) must make ZERO token HTTP requests.
        val badCallback = clientA.completeCallback(
            "fun.yunle.todo:/oauth/callback?code=bad&state=${req.state}&iss=https%3A%2F%2Fevil.example%2Fauth",
        )
        assertTrue(badCallback.isFailure)
        assertEquals(0, recordedTokenBodies.size)

        // Start a fresh flow for process-restart test.
        val reqRestart = clientA.beginSignIn(AuthSignInMode.Standard)
        val clientB = YunleAuthClient(config, storage, http, nowMs = { now })
        val callback = "fun.yunle.todo:/oauth/callback?code=c1&state=${reqRestart.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth"
        val snap = clientB.completeCallback(callback).getOrThrow()
        assertEquals(AuthStatus.AUTHENTICATED, snap.status)
        assertEquals("uid-1", snap.uid)
        assertEquals("YunYou", snap.displayName)
        assertNotNull(snap.sessionId)
        assertEquals("at_1", clientB.getAccessToken())

        // Token exchange must send matching redirect_uri and resource.
        assertEquals(1, recordedTokenBodies.size)
        val tokenBody = recordedTokenBodies.first()
        assertTrue(tokenBody.contains("redirect_uri=fun.yunle.todo%3A%2Foauth%2Fcallback"))
        assertTrue(tokenBody.contains("resource=https%3A%2F%2Ftodo-api.yunle.fun"))

        val replay = clientB.completeCallback(callback)
        assertTrue(replay.isFailure)
        assertTrue(replay.exceptionOrNull() is YunleAuthException.StateMismatch)
    }

    @Test
    fun `subject validator rejection does not commit session`() = runBlocking {
        val storage = InMemoryAuthStorage()
        val config = makeConfig()
        val http = OAuthHttpClient(config) { url ->
            FakeHttpURLConnection(url) { _, _, _ ->
                200 to """{"access_token":"at_1","refresh_token":"rt_1","token_type":"Bearer","expires_in":300}"""
            }
        }
        val client = YunleAuthClient(
            config = config,
            storage = storage,
            httpClient = http,
            subjectValidator = {
                throw YunleAuthException.TokenRequestFailed(403, "forbidden", "尚未开通访问权限")
            },
        )

        val req = client.beginSignIn()
        val res = client.completeCallback("fun.yunle.todo:/oauth/callback?code=c1&state=${req.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")
        assertTrue(res.isFailure)
        assertEquals(AuthStatus.GUEST, client.snapshot.value.status)
        assertNull(storage.readSession("official"))
    }

    @Test
    fun `refresh forbidden preserves subject and requires reauthorization`() = runBlocking {
        val config = makeConfig()
        val http = OAuthHttpClient(config) { url ->
            FakeHttpURLConnection(url) { _, target, body ->
                when {
                    body.contains("grant_type=refresh_token") -> 403 to """{"error":"ADMISSION_INCONSISTENT"}"""
                    target.endsWith("/oauth2/token") -> 200 to """{"access_token":"at","refresh_token":"rt","token_type":"Bearer","expires_in":300}"""
                    else -> 200 to """{"sub":"uid-1"}"""
                }
            }
        }
        val client = YunleAuthClient(config, InMemoryAuthStorage(), http)
        val req = client.beginSignIn()
        client.completeCallback("fun.yunle.todo:/oauth/callback?code=c1&state=${req.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth").getOrThrow()
        val result = runCatching { client.getAccessToken(forceRefresh = true) }
        assertTrue(result.exceptionOrNull() is YunleAuthException.ReauthRequired)
        assertEquals(AuthStatus.REAUTH_REQUIRED, client.snapshot.value.status)
        assertEquals("uid-1", client.snapshot.value.uid)
    }

    @Test
    fun `refresh 503 invalid_grant and non-terminal 400 preserve session while 400 invalid_grant requires reauth`() = runBlocking {
        val responses = ArrayDeque(
            listOf(
                503 to """{"error":"invalid_grant","error_description":"db unavailable"}""",
                400 to """{"error":"invalid_request","error_description":"malformed"}""",
                400 to """{"error":"invalid_grant","error_description":"revoked"}""",
            ),
        )
        val config = makeConfig()
        val http = OAuthHttpClient(config) { url ->
            FakeHttpURLConnection(url) { _, target, body ->
                when {
                    body.contains("grant_type=refresh_token") -> responses.removeFirst()
                    target.endsWith("/oauth2/token") -> 200 to """{"access_token":"at","refresh_token":"rt","token_type":"Bearer","expires_in":300}"""
                    else -> 200 to """{"sub":"uid-1"}"""
                }
            }
        }
        val client = YunleAuthClient(config, InMemoryAuthStorage(), http)
        val req = client.beginSignIn()
        client.completeCallback("fun.yunle.todo:/oauth/callback?code=c1&state=${req.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth").getOrThrow()

        val first = runCatching { client.getAccessToken(forceRefresh = true) }.exceptionOrNull()
        assertTrue(first is YunleAuthException.TokenRequestFailed && first.status == 503 && first.code == "invalid_grant")
        assertEquals(AuthStatus.AUTHENTICATED, client.snapshot.value.status)

        val second = runCatching { client.getAccessToken(forceRefresh = true) }.exceptionOrNull()
        assertTrue(second is YunleAuthException.TokenRequestFailed && second.status == 400 && second.code == "invalid_request")
        assertEquals(AuthStatus.AUTHENTICATED, client.snapshot.value.status)

        val third = runCatching { client.getAccessToken(forceRefresh = true) }.exceptionOrNull()
        assertTrue(third is YunleAuthException.ReauthRequired)
        assertEquals(AuthStatus.REAUTH_REQUIRED, client.snapshot.value.status)
        assertEquals("uid-1", client.snapshot.value.uid)
    }

    @Test
    fun `single-flight refresh survives read-and-write failure and coroutine cancellation`() = runBlocking {
        var now = 1_700_000_000_000L
        val storage = InMemoryAuthStorage(nowMs = { now })
        val refreshCount = AtomicInteger(0)
        val config = makeConfig()
        val http = OAuthHttpClient(config) { url ->
            FakeHttpURLConnection(url) { _, target, body ->
                when {
                    target.endsWith("/oauth2/token") && body.contains("grant_type=authorization_code") ->
                        200 to """{"access_token":"at_initial","refresh_token":"rt_1","token_type":"Bearer","expires_in":60}"""
                    target.endsWith("/oauth2/token") -> {
                        val n = refreshCount.incrementAndGet()
                        Thread.sleep(40)
                        storage.readError = YunleAuthException.StorageUnavailable("KeyStore busy")
                        200 to """{"access_token":"at_rot_$n","refresh_token":"rt_rot_$n","token_type":"Bearer","expires_in":300}"""
                    }
                    else -> 200 to """{"sub":"uid-1"}"""
                }
            }
        }

        val client = YunleAuthClient(config, storage, http, nowMs = { now })
        val req = client.beginSignIn()
        val initialSnap = client.completeCallback(
            "fun.yunle.todo:/oauth/callback?code=c1&state=${req.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth",
        ).getOrThrow()

        now += 61_000L
        storage.writeError = YunleAuthException.StorageUnavailable("KeyStore busy")

        val callerToCancel = launch {
            client.getAccessToken()
        }
        val survivor = async { client.getAccessToken() }
        delay(10)
        callerToCancel.cancel()

        assertEquals("at_rot_1", survivor.await())
        assertEquals(1, refreshCount.get())

        // reloadFromStorage while storage is unavailable must preserve pendingDurableSession.
        val reloaded = client.reloadFromStorage()
        assertEquals(AuthStatus.AUTHENTICATED, reloaded.status)
        assertEquals(initialSnap.sessionId, reloaded.sessionId)

        storage.writeError = null
        storage.readError = null
        client.getAccessToken()
        assertEquals("rt_rot_1", storage.readSession("official")?.refreshToken)
    }

    @Test
    fun `logout or cancel during in-flight exchange cannot resurrect session`() = runBlocking {
        val storage = InMemoryAuthStorage()
        val config = makeConfig()
        val http = OAuthHttpClient(config) { url ->
            FakeHttpURLConnection(url) { _, target, _ ->
                if (target.endsWith("/oauth2/token")) {
                    Thread.sleep(50)
                    200 to """{"access_token":"at_late","refresh_token":"rt_late","token_type":"Bearer","expires_in":300}"""
                } else {
                    200 to """{"sub":"uid-late"}"""
                }
            }
        }

        val client = YunleAuthClient(config, storage, http)
        val req1 = client.beginSignIn()
        val job1 = async {
            client.completeCallback(
                "fun.yunle.todo:/oauth/callback?code=c1&state=${req1.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth",
                attemptId = req1.attemptId,
            )
        }
        delay(15)
        client.cancelSignIn(attemptId = req1.attemptId)
        val res1 = job1.await()
        assertTrue(res1.isFailure)
        assertEquals(AuthStatus.GUEST, client.snapshot.value.status)
        assertNull(storage.readSession("official"))

        val req2 = client.beginSignIn()
        val job2 = async {
            client.completeCallback(
                "fun.yunle.todo:/oauth/callback?code=c2&state=${req2.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth",
                attemptId = req2.attemptId,
            )
        }
        delay(15)
        assertTrue(client.signOut())
        val res2 = job2.await()
        assertTrue(res2.isFailure)
        assertEquals(AuthStatus.GUEST, client.snapshot.value.status)
        assertNull(storage.readSession("official"))
    }

    @Test
    fun `profile refresh TTL, 401 retry once, inactive account, and signOut revocation`() = runBlocking {
        var now = 1_700_000_000_000L
        val storage = InMemoryAuthStorage(nowMs = { now })
        val userInfoAttempt = AtomicInteger(0)
        var revoked = false
        val config = makeConfig(
            redirect = AuthRedirect.Https("https://life.yunle.fun/auth/callback"),
            revocationEndpoint = "https://auth.yunle.fun/api/auth/oauth2/revoke",
        )
        val http = OAuthHttpClient(config) { url ->
            FakeHttpURLConnection(url) { _, target, body ->
                when {
                    target.endsWith("/oauth2/revoke") -> {
                        revoked = true
                        200 to ""
                    }
                    target.endsWith("/oauth2/token") && body.contains("grant_type=authorization_code") ->
                        200 to """{"access_token":"at_1","refresh_token":"rt_1","token_type":"Bearer","expires_in":300}"""
                    target.endsWith("/oauth2/token") ->
                        200 to """{"access_token":"at_2","refresh_token":"rt_2","token_type":"Bearer","expires_in":300}"""
                    target.endsWith("/oauth2/userinfo") -> when (userInfoAttempt.incrementAndGet()) {
                        1 -> 200 to """{"sub":"uid-1","name":"Initial"}"""
                        2 -> 401 to ""
                        3 -> 200 to """{"sub":"uid-1","name":"Updated"}"""
                        else -> 200 to """{"sub":"uid-1","banned":true}"""
                    }
                    else -> 404 to ""
                }
            }
        }

        val client = YunleAuthClient(config, storage, http, nowMs = { now })
        val req = client.beginSignIn(AuthSignInMode.SwitchAccount)
        assertTrue(req.authorizationUrl.contains("prompt=login%20select_account"))

        client.completeCallback(
            "https://life.yunle.fun/auth/callback?code=c1&state=${req.state}&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth",
        ).getOrThrow()

        assertEquals(AuthProfileRefreshOutcome.Skipped, client.refreshProfileIfNeeded())

        now += 16 * 60 * 1000L
        val updated = client.refreshProfileIfNeeded() as AuthProfileRefreshOutcome.Updated
        assertEquals("Updated", updated.snapshot.displayName)

        assertEquals(AuthProfileRefreshOutcome.InactiveAccount, client.refreshProfileIfNeeded(force = true))

        assertTrue(client.signOut(revokeRemote = true))
        assertTrue(revoked)
        assertEquals(AuthStatus.GUEST, client.snapshot.value.status)
    }

    @Test
    fun `async initialize surfaces storage failure as reauthRequired instead of guest`() = runBlocking {
        val storage = InMemoryAuthStorage()
        storage.readError = YunleAuthException.StorageUnavailable("KeyStore unavailable")
        val client = YunleAuthClient(makeConfig(), storage)
        // Non-blocking constructor starts as GUEST without doing main-thread IO.
        assertEquals(AuthStatus.GUEST, client.snapshot.value.status)

        val initialized = client.initialize()
        assertEquals(AuthStatus.REAUTH_REQUIRED, initialized.status)
        assertNotNull(initialized.errorMessage)

        storage.readError = null
        val reloaded = client.reloadFromStorage()
        assertEquals(AuthStatus.GUEST, reloaded.status)
    }

    @Test
    fun `pkce base64url and sha256 helpers validate strictly and match RFC 7636`() {
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        val expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        assertEquals(expectedChallenge, PkceUtils.computeCodeChallenge(verifier))
        assertEquals(expectedChallenge, PkceUtils.sha256Base64Url(verifier.toByteArray(Charsets.UTF_8)))

        val raw = byteArrayOf(0x00, 0xFF.toByte(), 0x3E, 0x7F, 0x42)
        val encoded = PkceUtils.encodeBase64Url(raw)
        assertFalse(encoded.contains("="))
        assertTrue(raw.contentEquals(PkceUtils.decodeBase64Url(encoded)))

        assertEquals(null, PkceUtils.decodeBase64Url(""))
        assertEquals(null, PkceUtils.decodeBase64Url("A"))
        assertEquals(null, PkceUtils.decodeBase64Url("YQ=="))
        assertEquals(null, PkceUtils.decodeBase64Url("YQ+a"))
        assertEquals(null, PkceUtils.decodeBase64Url("YQ/a"))
    }
}
