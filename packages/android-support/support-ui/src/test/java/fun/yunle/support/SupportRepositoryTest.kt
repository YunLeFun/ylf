package `fun`.yunle.support

import android.content.Context
import java.io.IOException
import org.junit.Assert.assertThrows
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.single
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SupportRepositoryTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val cache get() = context.cacheDir.resolve("yunle-support/v1")
    private fun asset(file: String) = context.assets.open("yunle-support/$file").use { it.readBytes() }
    private fun bundled() = SupportCatalog.products(asset("recommendations.json"))
    private fun product(id: String) = bundled().first { it.id == id }
    private fun offline() = SupportRepository(context) { _, _ -> throw IOException("offline") }

    private fun document(vararg ids: String): ByteArray {
        val rows = JSONArray()
        for (id in ids) {
            rows.put(JSONObject().apply {
                put("id", id)
                put("name", "Example $id")
                put("subtitle", "New subtitle")
                put("systemImage", "star")
                put("accentStyle", "blue")
                put("websiteURL", "https://apps.yunle.fun/products/$id")
                put("iconURL", "https://apps.yunle.fun/$id.png")
            })
        }
        return JSONObject().put("schemaVersion", 1).put("items", rows).toString().toByteArray()
    }

    @Test
    fun offlineFirstOpenUsesTheSharedBundleAndExcludesCurrentProduct() = runBlocking {
        val repository = offline()
        val all = repository.recommendations().single()
        val visible = SupportCatalog.visible(all, "  Todo ")
        assertEquals(listOf("yunlefun", "cook", "life"), visible.map { it.id })
        assertEquals(all, SupportCatalog.visible(all, null))
        for (item in all) {
            val image = repository.artwork(item).single()
            assertTrue(image.width in 1..192 && image.height in 1..192)
        }
    }

    @Test
    fun socialActionsAndVectorMarksNeedNoNetwork() = runBlocking {
        val links = SupportRepository(context) { _, _ -> error("unexpected network") }.social().single()
        assertEquals(listOf("wechat", "github", "x", "bilibili", "website"), links.map { it.id })
        assertEquals("云乐坊工作室", links.first().value)
        assertEquals(null, links.first().url)
        assertTrue(links.drop(1).all { it.url?.startsWith("https://") == true })
        for (id in listOf(R.drawable.ylf_support_wechat, R.drawable.ylf_support_github,
            R.drawable.ylf_support_x, R.drawable.ylf_support_bilibili)) {
            assertNotNull(context.getDrawable(id))
        }
    }

    @Test
    fun firstRefreshThenRestartUsesCachedOrderWithoutRequest() = runBlocking {
        val repository = SupportRepository(context) { address, limit ->
            assertEquals(SupportCatalog.ENDPOINT, address)
            assertEquals(65536, limit)
            document("life", "other", "todo")
        }
        val results = repository.recommendations().toList()
        assertEquals(bundled(), results.first())
        val fresh = results.last()
        assertEquals(listOf("life", "other"), SupportCatalog.visible(fresh, "todo").map { it.id })
        val reopened = SupportRepository(context) { _, _ -> error("fresh cache hit expected") }
        assertEquals(fresh, reopened.recommendations().single())
        assertTrue(cache.resolve("catalog.json").setLastModified(System.currentTimeMillis() - 3_601_000))
        val changed = SupportRepository(context) { _, _ -> document("cook") }.recommendations().toList()
        assertEquals(fresh, changed.first())
        assertEquals(listOf("cook"), changed.last().map { it.id })
    }

    @Test
    fun retainsStaleCatalogAfterOfflineInvalidOrOversizedRefresh() = runBlocking {
        val file = cache.resolve("catalog.json")
        cache.mkdirs()
        val good = document("cook", "new-app")
        file.writeBytes(good)
        file.setLastModified(1)
        val previous = SupportCatalog.products(good)
        assertEquals(previous, offline().recommendations().single())
        for (bad in listOf(document("cook", "cook"), document("../path"), ByteArray(65537), "broken".toByteArray())) {
            val repository = SupportRepository(context) { _, _ -> bad }
            assertEquals(previous, repository.recommendations().single())
            assertTrue(good.contentEquals(file.readBytes()))
        }
        file.writeText("not JSON")
        assertEquals(bundled(), offline().recommendations().single())
    }

    @Test
    fun deliberateEmptyCatalogRemovesAllRows() = runBlocking {
        val results = SupportRepository(context) { _, _ -> document() }.recommendations().toList()
        assertTrue(results.first().isNotEmpty())
        assertTrue(results.last().isEmpty())
        assertTrue(offline().recommendations().single().isEmpty())
    }

    @Test
    fun rejectsInvalidAndOffOriginCatalogData() {
        val source = document("one", "two").decodeToString().replace("\\/", "/")
        for (invalid in listOf(
            "http://apps.yunle.fun", "https://fake-yunle.fun", "https://yunle.fun.example",
            "https://name@yunle.fun", "https://yunle.fun:443", "file:///tmp/one", "https://evil.test",
        )) {
            for (path in listOf("products/one", "one.png")) {
                val bad = source.replace("https://apps.yunle.fun/$path", "$invalid/$path")
                assertFalse(bad == source)
                assertThrows(IllegalArgumentException::class.java) { SupportCatalog.products(bad.toByteArray()) }
            }
        }
        assertThrows(IllegalArgumentException::class.java) { SupportCatalog.products(document(*Array(33) { "app$it" })) }
        assertThrows(IllegalArgumentException::class.java) { SupportCatalog.products(document("id", "id")) }
        assertThrows(IllegalArgumentException::class.java) { SupportCatalog.products(document("not/valid")) }
        assertThrows(IllegalArgumentException::class.java) { SupportCatalog.products(source.replace("blue", "unsupported").toByteArray()) }
        assertThrows(IllegalArgumentException::class.java) { SupportCatalog.products(source.replace("Version\":1", "Version\":2").toByteArray()) }
    }

    @Test
    fun iconsAreCachedByFullUrlAndCorruptRefreshDoesNotReplaceThem() = runBlocking {
        val image = asset("product-cook.png")
        val product = product("life")
        val repository = SupportRepository(context) { url, limit ->
            assertEquals(product.icon, url)
            assertEquals(1024 * 1024, limit)
            image
        }
        assertEquals(2, repository.artwork(product).toList().size)
        val file = cache.listFiles()!!.single { it.extension == "png" }
        assertTrue(file.readBytes().contentEquals(image))
        val reopened = SupportRepository(context) { _, _ -> error("unexpected refresh") }
        assertTrue(reopened.artwork(product).single().sameAs(decodeIcon(image)))
        val tomorrow = product.copy(icon = "https://life.yunle.fun/art-v2.png")
        assertTrue(offline().artwork(tomorrow).single().sameAs(decodeIcon(asset("product-life.png"))))
        val broken = SupportRepository(context) { _, _ -> image.copyOf(image.size - 4) }
        file.setLastModified(1)
        assertTrue(broken.artwork(product).single().sameAs(decodeIcon(image)))
        assertTrue(file.readBytes().contentEquals(image))
        file.writeText("broken")
        assertTrue(offline().artwork(product).single().sameAs(decodeIcon(asset("product-life.png"))))
    }

    @Test
    fun newProductsWorkWithoutBundledArtwork() = runBlocking {
        val newItem = SupportCatalog.products(document("new-item")).single()
        assertTrue(offline().artwork(newItem).toList().isEmpty())
        val repository = SupportRepository(context) { _, _ -> asset("product-todo.png") }
        assertTrue(repository.artwork(newItem).single().width > 0)
        assertTrue(offline().artwork(newItem).single().width > 0)
        assertTrue(repository.artwork(newItem.copy(icon = null)).toList().isEmpty())
    }

    @Test
    fun limitsApplyToUnknownLengthStreamsAndCancelledLoadsDoNotWrite() = runBlocking {
        assertEquals(16, ByteArray(16).inputStream().readLimited(16).size)
        assertThrows(IOException::class.java) { ByteArray(17).inputStream().readLimited(16) }
        try {
            SupportRepository(context) { _, _ -> throw CancellationException() }.recommendations().toList()
            error("cancellation was swallowed")
        } catch (_: CancellationException) {
            // Cancellation should reach the caller.
        }
        assertFalse(cache.resolve("catalog.json").exists())
    }
}
