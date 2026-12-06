package `fun`.yunle.auth

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent

object YunleAuthBrowser {
    /**
     * Launches the authorization request in Chrome Custom Tabs, falling back to `ACTION_VIEW`
     * when no Custom Tabs provider is available on the device.
     */
    fun launch(context: Context, request: PendingSignInRequest) {
        val uri = Uri.parse(request.authorizationUrl)
        val customTabs = CustomTabsIntent.Builder().setShowTitle(true).build()
        runCatching {
            customTabs.launchUrl(context, uri)
        }.onFailure {
            val fallback = Intent(Intent.ACTION_VIEW, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(fallback)
        }
    }

    /**
     * Extracts the callback URI from an Activity `Intent` (`onCreate` / `onNewIntent`) if and only if
     * its scheme/authority/path matches the configured [AuthRedirect].
     */
    fun extractCallbackUri(intent: Intent?, redirect: AuthRedirect): Uri? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val data = intent.data ?: return null
        return when (redirect) {
            is AuthRedirect.CustomScheme -> {
                if (!data.scheme.equals(redirect.scheme, ignoreCase = true)) return null
                if (!data.authority.isNullOrEmpty()) return null
                val expectedPath = if (redirect.path.startsWith("/")) redirect.path else "/${redirect.path}"
                val actualPath = data.path ?: data.schemeSpecificPart?.substringBefore('?')
                if (actualPath == expectedPath) data else null
            }
            is AuthRedirect.Https -> {
                val expected = Uri.parse(redirect.url)
                if (!data.scheme.equals(expected.scheme, ignoreCase = true)) return null
                if (!data.host.equals(expected.host, ignoreCase = true)) return null
                if (effectivePort(data) != effectivePort(expected)) return null
                if (data.path == expected.path) data else null
            }
        }
    }

    private fun effectivePort(uri: Uri): Int {
        if (uri.port != -1) return uri.port
        return when (uri.scheme?.lowercase()) {
            "https" -> 443
            "http" -> 80
            else -> -1
        }
    }
}
