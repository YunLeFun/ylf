package `fun`.yunle.auth

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
import java.net.URL

private class AccountFakeHttpURLConnection(
    url: URL,
    private val responder: (method: String, url: String, authHeader: String?) -> Pair<Int, String>,
) : HttpURLConnection(url) {
    private val outBuffer = ByteArrayOutputStream()
    private var statusCode = 200
    private var responseBody = ""
    private var executed = false
    private val headers = mutableMapOf<String, String>()

    override fun connect() {}
    override fun disconnect() {}
    override fun usingProxy(): Boolean = false

    override fun setRequestProperty(key: String?, value: String?) {
        if (key != null && value != null) {
            headers[key] = value
        }
        super.setRequestProperty(key, value)
    }

    override fun getOutputStream(): OutputStream = outBuffer

    private fun ensureExecuted() {
        if (!executed) {
            executed = true
            val (status, resp) = responder(requestMethod, url.toString(), headers["Authorization"])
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
class YunleAccountClientTest {
    private fun makeConfig() = YunleAuthConfig(
        issuer = "https://auth.yunle.fun/api/auth",
        clientId = "todo-android",
        redirect = AuthRedirect.CustomScheme("fun.yunle.todo", "/oauth/callback"),
        resource = "https://todo-api.yunle.fun",
    )

    @Test
    fun `usage validates account and cursor`() = runBlocking {
        val client = YunleAccountClient(makeConfig()) { url ->
            AccountFakeHttpURLConnection(url) { _, target, _ ->
                200 to if (target.endsWith("summary")) """{"uid":"u","schemaVersion":1,"business":"todo","period":{"kind":"month","timeZone":"Asia/Shanghai","startAt":1,"endAt":2},"aiPoints":{"chargedMicroPoints":30,"refundedMicroPoints":10,"netChargedMicroPoints":20,"transactionCount":2}}""" else """{"uid":"u","schemaVersion":1,"business":"todo","items":[{"id":"i","type":"refund","scope":"s","taskId":null,"appId":"todo","chargedMicroPoints":-10,"availableDelta":10,"createdAt":1}],"nextCursor":"next"}"""
            }
        }
        assertEquals(20L, client.fetchUsageSummary("test", "u").aiPoints.netChargedMicroPoints)
        assertEquals(-10L, client.listUsageTransactions("test", "u").items.first().chargedMicroPoints)
        assertTrue(runCatching { client.listUsageTransactions("test", "u", "next") }.isFailure)
        assertTrue(runCatching { client.fetchUsageSummary("test", "other") }.isFailure)
    }

    @Test
    fun `balances reject a different account`() = runBlocking {
        val client = YunleAccountClient(makeConfig()) { url ->
            AccountFakeHttpURLConnection(url) { _, target, _ ->
                assertEquals("https://api.yunle.fun/v1/account/balances", target)
                200 to """{"uid":"u","coin":0,"availableMicroPoints":301}"""
            }
        }
        assertEquals("0.301", client.fetchBalances("test", "u").formattedPoints)
        assertTrue(runCatching { client.fetchBalances("test", "other") }.isFailure)
    }

    @Test
    fun `fetchAccountSnapshot parses member, free, and HTTP error responses`() = runBlocking {
        var nextStatus = 200
        var nextBody = """{"coin":42,"membership":{"isActive":true,"level":"pro","expireAt":1800000000000}}"""
        val client = YunleAccountClient(makeConfig()) { url ->
            AccountFakeHttpURLConnection(url) { method, target, auth ->
                assertEquals("GET", method)
                assertEquals("https://api.yunle.fun/v1/account/me", target)
                assertEquals("Bearer token-android", auth)
                nextStatus to nextBody
            }
        }

        val member = client.fetchAccountSnapshot("token-android")
        assertEquals(42, member.coin)
        assertTrue(member.membership.isActive)
        assertEquals("pro", member.membership.level)
        assertEquals(1800000000000L, member.membership.expireAt)

        nextBody = """{"coin":0,"membership":{"isActive":false,"level":null,"expireAt":null}}"""
        val free = client.fetchAccountSnapshot("token-android")
        assertFalse(free.membership.isActive)
        assertNull(free.membership.level)
        assertNull(free.membership.expireAt)

        nextStatus = 401
        nextBody = """{"error":"unauthorized","code":"invalid_token"}"""
        val failure = runCatching { client.fetchAccountSnapshot("token-android") }.exceptionOrNull()
        assertTrue(failure is YunleAuthException.TokenRequestFailed)
        val tokenErr = failure as YunleAuthException.TokenRequestFailed
        assertEquals(401, tokenErr.status)
        assertEquals("invalid_token", tokenErr.code)
    }
}
