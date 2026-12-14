package `fun`.yunle.auth

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Lightweight client for YunLeFun unified account endpoints (`/v1/account/me`).
 */
class YunleAccountClient(
    val config: YunleAuthConfig,
    val platformApiOrigin: String = DEFAULT_PLATFORM_API_ORIGIN,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val connectionFactory: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    companion object {
        const val DEFAULT_PLATFORM_API_ORIGIN = "https://api.yunle.fun"
    }

    private val normalizedPlatformOrigin = platformApiOrigin.trim().trimEnd('/')

    suspend fun fetchAccountSnapshot(accessToken: String): YunleAccountSnapshot = withContext(ioDispatcher) {
        if (!OAuthProtocol.isSecureAuthUrl(normalizedPlatformOrigin, allowLocalhostHttp = config.allowLocalhostHttp) ||
            normalizedPlatformOrigin.contains("?")
        ) {
            throw YunleAuthException.InvalidConfiguration("Invalid platformApiOrigin: $platformApiOrigin")
        }

        val conn = connectionFactory(URL("$normalizedPlatformOrigin/v1/account/me")).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            useCaches = false
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Authorization", "Bearer ${accessToken.trim()}")
            setRequestProperty("Accept", "application/json")
        }
        try {
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (status !in 200..299) {
                val errObj = runCatching { JSONObject(body) }.getOrNull()
                val code = errObj?.optString("code")?.trim()?.ifEmpty { null } ?: "account_snapshot_failed"
                val message = errObj?.optString("error")?.trim()?.ifEmpty { null } ?: "获取账号权益失败（HTTP $status）"
                throw YunleAuthException.TokenRequestFailed(status = status, code = code, message = message)
            }

            val json = JSONObject(body)
            val coin = json.optInt("coin", 0)
            val memObj = json.optJSONObject("membership")
                ?: throw YunleAuthException.TokenRequestFailed(status = 502, code = "invalid_response", message = "账号权益响应格式无效")
            val isActive = memObj.optBoolean("isActive", false)
            val level = if (memObj.isNull("level")) null else memObj.optString("level").trim().ifEmpty { null }
            val expireAt = if (memObj.isNull("expireAt")) null else memObj.optLong("expireAt")
            YunleAccountSnapshot(
                coin = coin,
                membership = YunleAccountMembership(
                    isActive = isActive,
                    level = level,
                    expireAt = expireAt,
                ),
            )
        } finally {
            conn.disconnect()
        }
    }
}
