package `fun`.yunle.support

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.AtomicFile
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONException

private const val CATALOG_LIMIT = 64 * 1024
private const val ICON_LIMIT = 1024 * 1024
private const val HOUR = 3_600_000L
private const val ASSET_DIR = "yunle-support"

internal class SupportRepository(
    context: Context,
    private val load: (String, Int) -> ByteArray = ::download,
) {
    private val assets = context.assets
    private val directory = File(context.cacheDir, "yunle-support/v1")

    fun recommendations(): Flow<List<Product>> = cached(
        file = File(directory, "catalog.json"),
        url = SupportCatalog.ENDPOINT,
        ttl = HOUR,
        limit = CATALOG_LIMIT,
        fallback = { SupportCatalog.products(bundled("recommendations.json", CATALOG_LIMIT)) },
        decode = SupportCatalog::products,
    )

    fun artwork(product: Product): Flow<Bitmap> {
        val url = product.icon?.let(SupportCatalog::official)
        val key = url?.let { address ->
            MessageDigest.getInstance("SHA-256").digest(address.toByteArray()).joinToString("") { "%02x".format(it) }
        }
        return cached(
            file = File(directory, "$key.png"),
            url = url,
            ttl = 24 * HOUR,
            limit = ICON_LIMIT,
            fallback = { decodeIcon(bundled("product-${product.id}.png", ICON_LIMIT)) },
            decode = ::decodeIcon,
        )
    }

    fun social(): Flow<List<SocialLink>> = flow {
        emit(SupportCatalog.social(bundled("social.json", CATALOG_LIMIT)))
    }.flowOn(Dispatchers.IO)

    private fun bundled(name: String, limit: Int): ByteArray =
        assets.open("$ASSET_DIR/$name").use { it.readLimited(limit) }

    private fun <T : Any> cached(
        file: File,
        url: String?,
        ttl: Long,
        limit: Int,
        fallback: () -> T,
        decode: (ByteArray) -> T,
    ): Flow<T> = flow {
        if (url == null) {
            optional(fallback)?.let { emit(it) }
            return@flow
        }
        val cache = AtomicFile(file)
        val lock = locks[file.name.hashCode().and(Int.MAX_VALUE) % locks.size]
        fun read() = optional { decode(cache.openRead().use { it.readLimited(limit) }) }
        fun fresh() = System.currentTimeMillis() - file.lastModified() in 0 until ttl

        // Render the last valid version immediately, even if the next request times out.
        val (saved, upToDate) = lock.withLock { read() to fresh() }
        (saved ?: optional(fallback))?.let { emit(it) }
        if (saved != null && upToDate) return@flow

        val updated = lock.withLock {
            // Another collector may already have refreshed the same file.
            if (fresh()) read()?.let { return@withLock it }
            currentCoroutineContext().ensureActive()
            val bytes = optional { load(url, limit) } ?: return@withLock null
            currentCoroutineContext().ensureActive()
            if (bytes.size > limit) return@withLock null
            val value = optional { decode(bytes) } ?: return@withLock null
            currentCoroutineContext().ensureActive()
            optional {
                val stream = cache.startWrite()
                try {
                    stream.write(bytes)
                    cache.finishWrite(stream)
                } catch (error: IOException) {
                    cache.failWrite(stream)
                    throw error
                }
            }
            value
        }
        if (updated != null) emit(updated)
    }.flowOn(Dispatchers.IO)

    private companion object {
        // Bound the number of locks even when catalog URLs change frequently.
        val locks = List(32) { Mutex() }
    }
}

private inline fun <T> optional(block: () -> T): T? = try {
    block()
} catch (error: CancellationException) {
    throw error
} catch (_: IOException) {
    null
} catch (_: JSONException) {
    null
} catch (_: IllegalArgumentException) {
    null
} catch (_: SecurityException) {
    null
}

internal fun InputStream.readLimited(limit: Int): ByteArray {
    val result = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        val count = read(buffer, 0, minOf(buffer.size, limit - result.size() + 1))
        if (count < 0) return result.toByteArray()
        if (count + result.size() > limit) throw IOException("Response too large")
        result.write(buffer, 0, count)
    }
}

private fun download(address: String, limit: Int): ByteArray {
    val connection = URL(address).openConnection() as HttpsURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 5_000
        connection.readTimeout = 5_000
        if (connection.responseCode != 200 || connection.contentLengthLong > limit) {
            throw IOException("Unexpected support response")
        }
        return connection.inputStream.use { it.readLimited(limit) }
    } finally {
        connection.disconnect()
    }
}

internal fun decodeIcon(bytes: ByteArray): Bitmap {
    // Android decoders may return a partial bitmap for truncated PNG data.
    require(bytes.size >= 45 && bytes.copyOfRange(bytes.size - 12, bytes.size).contentEquals(PNG_END))
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    require(options.outMimeType == "image/png" && options.outWidth in 1..4096 && options.outHeight in 1..4096)
    options.inJustDecodeBounds = false
    options.inSampleSize = 1
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 192) {
        options.inSampleSize *= 2
    }
    return requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
}

private val PNG_END = byteArrayOf(0, 0, 0, 0, 73, 69, 78, 68, -82, 66, 96, -126)
