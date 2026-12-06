package `fun`.yunle.auth

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class OAuthHttpClient(
    val config: YunleAuthConfig,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val connectionFactory: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    suspend fun exchangeAuthorizationCode(
        code: String,
        redirectUri: String,
        codeVerifier: String,
    ): AuthTokenResponse = withContext(ioDispatcher) {
        postTokenForm(
            listOf(
                "grant_type" to "authorization_code",
                "client_id" to config.clientId.trim(),
                "resource" to config.resource.trim(),
                "redirect_uri" to redirectUri,
                "code" to code,
                "code_verifier" to codeVerifier,
            ),
        )
    }

    suspend fun refreshAccessToken(refreshToken: String): AuthTokenResponse = withContext(ioDispatcher) {
        postTokenForm(
            listOf(
                "grant_type" to "refresh_token",
                "client_id" to config.clientId.trim(),
                "resource" to config.resource.trim(),
                "refresh_token" to refreshToken,
            ),
        )
    }

    suspend fun fetchUserInfo(accessToken: String): AuthUserInfo = withContext(ioDispatcher) {
        val endpoints = OAuthProtocol.resolveEndpoints(config)
        val conn = connectionFactory(URL(endpoints.userInfoEndpoint)).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            useCaches = false
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Authorization", "Bearer $accessToken")
            setRequestProperty("Accept", "application/json")
        }
        try {
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (status !in 200..299) {
                throw YunleAuthException.TokenRequestFailed(
                    status = status,
                    code = "userinfo_failed",
                    message = "获取账号资料失败（HTTP $status）",
                )
            }
            OAuthProtocol.parseUserInfo(body, allowLocalhostHttp = config.allowLocalhostHttp)
        } finally {
            conn.disconnect()
        }
    }

    suspend fun revokeToken(token: String, tokenTypeHint: String = "refresh_token") = withContext(ioDispatcher) {
        val endpoints = OAuthProtocol.resolveEndpoints(config)
        val revocationUrl = endpoints.revocationEndpoint ?: return@withContext
        val encodedBody = OAuthProtocol.encodeForm(
            listOf(
                "token" to token,
                "token_type_hint" to tokenTypeHint,
                "client_id" to config.clientId.trim(),
            ),
        )
        val conn = connectionFactory(URL(revocationUrl)).apply {
            requestMethod = "POST"
            instanceFollowRedirects = false
            useCaches = false
            connectTimeout = 10_000
            readTimeout = 10_000
            doOutput = true
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            setRequestProperty("Accept", "application/json")
        }
        try {
            conn.outputStream.use { it.write(encodedBody.toByteArray(Charsets.UTF_8)) }
            val status = conn.responseCode
            if (status !in 200..299) {
                throw YunleAuthException.TokenRequestFailed(
                    status = status,
                    code = "revocation_failed",
                    message = "注销令牌失败（HTTP $status）",
                )
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun postTokenForm(params: List<Pair<String, String>>): AuthTokenResponse {
        val endpoints = OAuthProtocol.resolveEndpoints(config)
        val encodedBody = OAuthProtocol.encodeForm(params)
        val conn = connectionFactory(URL(endpoints.tokenEndpoint)).apply {
            requestMethod = "POST"
            instanceFollowRedirects = false
            useCaches = false
            connectTimeout = 12_000
            readTimeout = 20_000
            doOutput = true
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            setRequestProperty("Accept", "application/json")
        }
        try {
            conn.outputStream.use { it.write(encodedBody.toByteArray(Charsets.UTF_8)) }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (status !in 200..299) {
                var code = "token_request_failed"
                var description = "HTTP $status"
                runCatching {
                    val obj = JSONObject(body)
                    obj.optString("error", "").trim().takeIf { it.isNotEmpty() }?.let { code = it }
                    obj.optString("error_description", "").trim().takeIf { it.isNotEmpty() }?.let { description = it }
                }
                throw YunleAuthException.TokenRequestFailed(status, code, description)
            }
            val obj = runCatching { JSONObject(body) }.getOrElse {
                throw YunleAuthException.TokenRequestFailed(502, "invalid_token_response", "认证服务返回了无效的令牌响应")
            }
            val accessToken = obj.optString("access_token", "").trim()
            val refreshToken = if (obj.isNull("refresh_token")) null else obj.optString("refresh_token", "").trim().takeIf { it.isNotEmpty() }
            val tokenType = obj.optString("token_type", "Bearer").trim().ifEmpty { "Bearer" }
            val expiresIn = obj.optLong("expires_in", 300L)
            val idToken = if (obj.isNull("id_token")) null else obj.optString("id_token", "").trim().takeIf { it.isNotEmpty() }
            val scope = if (obj.isNull("scope")) null else obj.optString("scope", "").trim().takeIf { it.isNotEmpty() }
            if (accessToken.isEmpty() || expiresIn <= 0L) {
                throw YunleAuthException.TokenRequestFailed(502, "invalid_token_response", "认证服务返回了无效的令牌响应")
            }
            return AuthTokenResponse(
                accessToken = accessToken,
                refreshToken = refreshToken,
                tokenType = tokenType,
                expiresIn = expiresIn,
                idToken = idToken,
                scope = scope,
            )
        } finally {
            conn.disconnect()
        }
    }
}
