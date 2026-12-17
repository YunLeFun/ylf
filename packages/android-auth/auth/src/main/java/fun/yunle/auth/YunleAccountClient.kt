package `fun`.yunle.auth

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class YunleUsagePeriod(
    val kind: String,
    val timeZone: String,
    val startAt: Long,
    val endAt: Long,
)

data class YunleUsagePoints(
    val chargedMicroPoints: Long,
    val refundedMicroPoints: Long,
    val netChargedMicroPoints: Long,
    val transactionCount: Long,
)

data class YunleAccountUsageSummary(
    val schemaVersion: Long,
    val uid: String,
    val business: String,
    val period: YunleUsagePeriod,
    val aiPoints: YunleUsagePoints,
)

data class YunleUsageTransaction(
    val id: String,
    val type: String,
    val appId: String,
    val scope: String,
    val taskId: String?,
    val chargedMicroPoints: Long,
    val availableDelta: Long,
    val createdAt: Long,
)

data class YunleUsageTransactionPage(
    val schemaVersion: Long,
    val uid: String,
    val business: String,
    val items: List<YunleUsageTransaction>,
    val nextCursor: String?,
)

data class YunleAccountBalances(val uid: String, val coin: Long, val availableMicroPoints: Long) {
    val formattedPoints: String get() = java.math.BigDecimal.valueOf(availableMicroPoints, 3).stripTrailingZeros().toPlainString()
    companion object {
        const val HISTORY_URL = "https://www.yunle.fun/wallet?view=history&asset=ai-points"
    }
}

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

    private fun JSONObject.integer(key: String): Long {
        val value = get(key)
        require(value is Long || value is Int)
        return (value as Number).toLong()
    }

    private suspend fun usage(path: String, token: String, uid: String): JSONObject {
        require(normalizedPlatformOrigin == DEFAULT_PLATFORM_API_ORIGIN && token.isNotBlank() && uid.isNotBlank())
        val body = readAccount("usage/$path", token)
        require(body.integer("schemaVersion") == 1L && body.get("uid") == uid && body.get("business") in setOf("todo", "all"))
        return body
    }

    suspend fun fetchUsageSummary(accessToken: String, expectedUid: String): YunleAccountUsageSummary {
        val body = usage("summary", accessToken, expectedUid)
        val period = body.getJSONObject("period").run {
            YunleUsagePeriod(getString("kind"), getString("timeZone"), integer("startAt"), integer("endAt"))
        }
        require(period.kind == "month" && period.timeZone == "Asia/Shanghai" && period.startAt >= 0 && period.endAt > period.startAt)
        val points = body.getJSONObject("aiPoints").run {
            YunleUsagePoints(integer("chargedMicroPoints"), integer("refundedMicroPoints"), integer("netChargedMicroPoints"), integer("transactionCount"))
        }
        with(points) {
            require(chargedMicroPoints >= 0 && refundedMicroPoints >= 0 && transactionCount >= 0 &&
                netChargedMicroPoints == maxOf(0L, chargedMicroPoints - refundedMicroPoints))
        }
        return YunleAccountUsageSummary(1, expectedUid, body.getString("business"), period, points)
    }

    suspend fun listUsageTransactions(accessToken: String, expectedUid: String, cursor: String? = null, limit: Int = 20): YunleUsageTransactionPage {
        require(limit in 1..50)
        val suffix = cursor?.let { "&cursor=" + java.net.URLEncoder.encode(it, "UTF-8") }.orEmpty()
        val body = usage("transactions?limit=$limit$suffix", accessToken, expectedUid)
        val rows = body.getJSONArray("items")
        require(rows.length() <= limit)
        val business = body.getString("business")
        val items = List(rows.length()) { index ->
            with(rows.getJSONObject(index)) {
                YunleUsageTransaction(get("id") as String, getString("type"), getString("appId"), getString("scope"),
                    opt("taskId") as? String, integer("chargedMicroPoints"), integer("availableDelta"), integer("createdAt"))
            }
        }
        require(items.distinctBy { it.id }.size == items.size && items.all {
            it.id.isNotBlank() && it.createdAt >= 0 && (business != "todo" || it.appId in setOf("todo", "todo-vision")) &&
                (if (it.type == "settle") it.chargedMicroPoints > 0 else it.type == "refund" && it.availableDelta > 0 && it.chargedMicroPoints == -it.availableDelta)
        })
        val next = body.get("nextCursor").takeUnless { it == JSONObject.NULL } as String?
        require(next == null || (next.isNotBlank() && next != cursor && items.isNotEmpty()))
        return YunleUsageTransactionPage(1, expectedUid, business, items, next)
    }

    suspend fun fetchBalances(accessToken: String, expectedUid: String): YunleAccountBalances {
        val json = readAccount("balances", accessToken)
        fun amount(key: String): Long {
            val value = json.get(key)
            require(value is Int || value is Long)
            return (value as Number).toLong().also { require(it >= 0) }
        }
        require(expectedUid.isNotBlank() && json.get("uid") == expectedUid)
        return YunleAccountBalances(expectedUid, amount("coin"), amount("availableMicroPoints"))
    }

    private suspend fun readAccount(path: String, accessToken: String): JSONObject = withContext(ioDispatcher) {
        if (!OAuthProtocol.isSecureAuthUrl(normalizedPlatformOrigin, allowLocalhostHttp = config.allowLocalhostHttp) ||
            normalizedPlatformOrigin.contains("?")
        ) {
            throw YunleAuthException.InvalidConfiguration("Invalid platformApiOrigin: $platformApiOrigin")
        }

        val conn = connectionFactory(URL("$normalizedPlatformOrigin/v1/account/$path")).apply {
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

            JSONObject(body)
        } finally {
            conn.disconnect()
        }
    }

    suspend fun fetchAccountSnapshot(accessToken: String): YunleAccountSnapshot {
        val json = readAccount("me", accessToken)
        val coin = json.optInt("coin", 0)
        val memObj = json.optJSONObject("membership")
            ?: throw YunleAuthException.TokenRequestFailed(status = 502, code = "invalid_response", message = "账号权益响应格式无效")
        val isActive = memObj.optBoolean("isActive", false)
        val level = if (memObj.isNull("level")) null else memObj.optString("level").trim().ifEmpty { null }
        val expireAt = if (memObj.isNull("expireAt")) null else memObj.optLong("expireAt")
        return YunleAccountSnapshot(
            coin = coin,
            membership = YunleAccountMembership(
                isActive = isActive,
                level = level,
                expireAt = expireAt,
            ),
        )
    }
}
