package `fun`.yunle.support

import java.net.URI
import java.util.Locale
import org.json.JSONObject

internal data class Product(
    val id: String,
    val name: String,
    val subtitle: String,
    val website: String,
    val icon: String?,
)

internal data class SocialLink(
    val id: String,
    val title: String,
    val value: String?,
    val url: String?,
)

internal object SupportCatalog {
    const val ENDPOINT = "https://raw.githubusercontent.com/YunLeFun/ylf/main/packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json"

    private val productId = Regex("[a-z0-9][a-z0-9-]{0,63}")
    private val storeId = Regex("[0-9]{1,18}")
    private val accents = setOf("indigo", "orange", "blue", "cyan")

    fun visible(products: List<Product>, currentProductId: String?): List<Product> {
        val excluded = currentProductId?.trim()?.lowercase(Locale.ROOT)
        return products.filterNot { it.id == excluded }
    }

    // Accept the same v1 fields as the Apple client, including fields only used on Apple.
    fun products(data: ByteArray): List<Product> {
        val document = JSONObject(data.decodeToString(throwOnInvalidSequence = true))
        require(document.get("schemaVersion") == 1)
        val items = document.getJSONArray("items")
        require(items.length() <= 32)
        val seen = mutableSetOf<String>()
        return List(items.length()) { index ->
            val row = items.getJSONObject(index)
            val id = row.text("id")
            val name = row.text("name")
            val subtitle = row.text("subtitle")
            require(productId.matches(id) && seen.add(id))
            require(name.isNotBlank() && name.length <= 48 && subtitle.length <= 160)
            require(row.text("accentStyle") in accents)
            row.text("systemImage")
            row.optionalText("appStoreID")?.let { require(storeId.matches(it)) }
            Product(id, name, subtitle, official(row.text("websiteURL")), row.optionalText("iconURL")?.let(::official))
        }
    }

    fun official(raw: String): String {
        val uri = URI.create(raw)
        val host = requireNotNull(uri.host).lowercase(Locale.ROOT)
        require(uri.scheme == "https" && uri.rawAuthority.equals(uri.host, ignoreCase = true))
        require(host == "yunle.fun" || host.endsWith(".yunle.fun"))
        return raw
    }

    // These actions are read exclusively from the signed application bundle.
    fun social(data: ByteArray): List<SocialLink> {
        val document = JSONObject(data.decodeToString())
        require(document.get("schemaVersion") == 1)
        val items = document.getJSONArray("items")
        return List(items.length()) { index ->
            val row = items.getJSONObject(index)
            val entry = SocialLink(row.text("id"), row.text("title"), row.optionalText("value"), row.optionalText("url"))
            if (entry.id == "wechat") {
                require(entry.url == null && !entry.value.isNullOrBlank())
            } else {
                val uri = URI.create(requireNotNull(entry.url))
                require(uri.scheme == "https" && uri.host != null)
            }
            entry
        }
    }

    private fun JSONObject.text(key: String) = requireNotNull(opt(key) as? String)
    private fun JSONObject.optionalText(key: String) = if (isNull(key)) null else text(key)
}
