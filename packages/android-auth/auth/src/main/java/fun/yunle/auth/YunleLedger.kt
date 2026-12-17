package `fun`.yunle.auth

import org.json.JSONObject

data class YunleCoinTransaction(
    val id: String, val userId: String, val type: String, val amount: Long,
    val balanceAfter: Long, val createdAtMillis: Long, val appId: String?,
)
data class YunleCoinPage(val items: List<YunleCoinTransaction>, val nextSkip: Int?)
data class YunleAiPointTransaction(
    val id: String, val type: String, val appId: String, val scope: String, val taskId: String?,
    val availableDelta: Long, val reservedDelta: Long, val chargedMicroPoints: Long,
    val availableAfter: Long, val reservedAfter: Long, val createdAtMillis: Long,
)
data class YunleAiPointPage(val items: List<YunleAiPointTransaction>, val nextCursor: String?)

/** Provide an authenticated GET bound to the current session. */
object YunleLedger {
    class InvalidPage : Exception("Invalid account transaction page")
    private const val MAX = 9_007_199_254_740_991L
    private const val LAST_DATE = 253_402_300_799_000L
    private val cursorPattern = Regex("[a-zA-Z0-9_-]{1,256}")
    private fun valid(condition: Boolean) { if (!condition) throw InvalidPage() }
    private fun JSONObject.text(key: String) = (opt(key) as? String)?.takeIf { it.isNotBlank() } ?: throw InvalidPage()
    private fun JSONObject.number(key: String, min: Long = -MAX, max: Long = MAX): Long {
        val value = opt(key)
        valid(value is Int || value is Long)
        return (value as Number).toLong().also { valid(it in min..max) }
    }
    private fun <T> JSONObject.items(limit: Int, parse: (JSONObject) -> T): List<T> {
        val array = optJSONArray("items") ?: throw InvalidPage()
        valid(array.length() <= limit)
        return List(array.length()) { parse(array.optJSONObject(it) ?: throw InvalidPage()) }
    }

    suspend fun listCoinTransactions(
        expectedUid: String, skip: Int = 0, limit: Int = 20, get: suspend (String) -> JSONObject,
    ): YunleCoinPage {
        require(expectedUid.isNotBlank() && skip in 0..1_000_000 && limit in 1..100)
        val page = get("/v1/billing/transactions?skip=$skip&limit=$limit")
        val ids = mutableSetOf<String>()
        val entries = page.items(limit) { row ->
            val id = row.text(if (row.has("_id")) "_id" else "id")
            valid(id.length <= 200 && ids.add(id) && row.text("userId") == expectedUid)
            YunleCoinTransaction(id, expectedUid, row.text("type"), row.number("amount"),
                row.number("balanceAfter", 0), row.number("createdAt", 0, LAST_DATE), row.opt("appId") as? String)
        }
        val next = if (page.isNull("nextSkip")) null else page.number("nextSkip", 0).also {
            valid(entries.size == limit && it == (skip + limit).toLong())
        }.toInt()
        return YunleCoinPage(entries, next)
    }

    suspend fun listAiPointTransactions(
        cursor: String? = null, limit: Int = 20, get: suspend (String) -> JSONObject,
    ): YunleAiPointPage {
        require(limit in 1..50 && (cursor == null || cursorPattern.matches(cursor)))
        val query = cursor?.let { "&cursor=$it" }.orEmpty()
        val page = get("/v1/billing/ai-points/transactions?limit=$limit$query")
        valid(page.number("schemaVersion") == 2L)
        val ids = mutableSetOf<String>()
        val entries = page.items(limit) { row ->
            val id = row.text("id")
            valid(ids.add(id))
            YunleAiPointTransaction(id, row.text("type"), row.text("appId"), row.text("scope"),
                if (row.isNull("taskId")) null else row.text("taskId"),
                row.number("availableDelta"), row.number("reservedDelta"), row.number("chargedMicroPoints"),
                row.number("availableAfter", 0), row.number("reservedAfter", 0), row.number("createdAt", 0, LAST_DATE))
        }
        val next = if (page.isNull("nextCursor")) null else page.text("nextCursor").also {
            valid(entries.size == limit && it != cursor && cursorPattern.matches(it))
        }
        return YunleAiPointPage(entries, next)
    }
}
