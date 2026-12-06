package `fun`.yunle.auth

import org.json.JSONObject
import java.net.URI
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets

sealed interface CallbackParseResult {
    data class Success(val code: String, val state: String, val iss: String?) : CallbackParseResult
    data class Failure(val error: YunleAuthException, val state: String? = null) : CallbackParseResult
}

object OAuthProtocol {
    private val loopbackHosts = setOf("localhost", "127.0.0.1", "[::1]", "::1")
    private val reservedCallbackKeys = setOf("code", "state", "iss", "error", "error_description")
    private val sdkOwnedAuthorizeKeys = setOf(
        "response_type",
        "client_id",
        "redirect_uri",
        "resource",
        "scope",
        "state",
        "nonce",
        "code_challenge_method",
        "code_challenge",
        "prompt",
    )
    private val inactiveAccountStatuses = setOf("banned", "disabled", "suspended", "deleted")
    private val schemeRegex = Regex("^[A-Za-z][A-Za-z0-9+.-]*$")

    fun isSecureAuthUrl(raw: String, allowLocalhostHttp: Boolean = false): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return false
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return false
        if (uri.rawFragment != null) return false
        if (!uri.rawUserInfo.isNullOrEmpty()) return false
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
        return when (scheme) {
            "https" -> true
            "http" -> allowLocalhostHttp && host in loopbackHosts
            else -> false
        }
    }

    /**
     * Validates and normalizes an issuer identifier by trimming trailing `/` characters
     * while preserving exact host/path casing and percent-encoding for RFC 9207 `iss` comparison.
     */
    fun normalizeIssuerUrl(raw: String, allowLocalhostHttp: Boolean = false): String {
        val trimmed = raw.trim()
        if (!isSecureAuthUrl(trimmed, allowLocalhostHttp)) {
            throw YunleAuthException.InvalidConfiguration("Invalid auth issuer URL: $raw")
        }
        val uri = URI(trimmed)
        if (uri.rawQuery != null) {
            throw YunleAuthException.InvalidConfiguration("Auth issuer URL must not contain query parameters: $raw")
        }
        return trimmed.replace(Regex("/+$"), "")
    }

    fun resolveEndpoints(config: YunleAuthConfig): ResolvedAuthEndpoints {
        val normalizedIssuer = normalizeIssuerUrl(config.issuer, config.allowLocalhostHttp)

        fun resolveEndpoint(override: String?, suffix: String, label: String): String {
            val candidate = override?.trim() ?: "$normalizedIssuer$suffix"
            if (!isSecureAuthUrl(candidate, config.allowLocalhostHttp)) {
                throw YunleAuthException.InvalidConfiguration("Invalid $label URL")
            }
            return candidate
        }

        val revocation = config.endpointOverrides.revocationEndpoint?.let { override ->
            val candidate = override.trim()
            if (!isSecureAuthUrl(candidate, config.allowLocalhostHttp)) {
                throw YunleAuthException.InvalidConfiguration("Invalid revocationEndpoint URL")
            }
            candidate
        }

        return ResolvedAuthEndpoints(
            issuer = normalizedIssuer,
            authorizationEndpoint = resolveEndpoint(
                config.endpointOverrides.authorizationEndpoint,
                "/oauth2/authorize",
                "authorizationEndpoint",
            ),
            tokenEndpoint = resolveEndpoint(
                config.endpointOverrides.tokenEndpoint,
                "/oauth2/token",
                "tokenEndpoint",
            ),
            userInfoEndpoint = resolveEndpoint(
                config.endpointOverrides.userInfoEndpoint,
                "/oauth2/userinfo",
                "userInfoEndpoint",
            ),
            revocationEndpoint = revocation,
        )
    }

    fun normalizeScopes(scopes: List<String>): String {
        val unique = LinkedHashSet<String>()
        for (raw in scopes) {
            for (token in raw.trim().split(Regex("\\s+"))) {
                if (token.isNotEmpty()) unique.add(token)
            }
        }
        return if (unique.isEmpty()) "openid" else unique.joinToString(" ")
    }

    fun validateRedirect(redirect: AuthRedirect, allowLocalhostHttp: Boolean) {
        when (redirect) {
            is AuthRedirect.Https -> {
                if (!isSecureAuthUrl(redirect.url, allowLocalhostHttp)) {
                    throw YunleAuthException.InvalidConfiguration("Invalid HTTPS redirect URI")
                }
                val rawQuery = runCatching { URI(redirect.url).rawQuery }.getOrNull()
                if (!rawQuery.isNullOrEmpty()) {
                    val pairs = parseQueryPairsStrict(rawQuery)
                        ?: throw YunleAuthException.InvalidConfiguration("Invalid HTTPS redirect URI query")
                    for ((k, _) in pairs) {
                        if (k in reservedCallbackKeys) {
                            throw YunleAuthException.InvalidConfiguration("HTTPS redirect URI must not pre-set '$k'")
                        }
                    }
                }
            }
            is AuthRedirect.CustomScheme -> {
                val trimmedScheme = redirect.scheme.trim()
                if (trimmedScheme.isEmpty() || !schemeRegex.matches(trimmedScheme)) {
                    throw YunleAuthException.InvalidConfiguration("Invalid custom callback scheme")
                }
                val normalizedPath = if (redirect.path.startsWith("/")) redirect.path else "/${redirect.path}"
                if (normalizedPath == "/" || normalizedPath.contains("?") || normalizedPath.contains("#")) {
                    throw YunleAuthException.InvalidConfiguration("Invalid custom callback path")
                }
            }
        }
    }

    fun buildAuthorizeUrl(
        config: YunleAuthConfig,
        state: String,
        nonce: String,
        codeChallenge: String,
        prompts: List<AuthPromptToken>,
    ): String {
        val clientId = config.clientId.trim()
        if (clientId.isEmpty()) {
            throw YunleAuthException.InvalidConfiguration("clientId is required")
        }
        val resource = config.resource.trim()
        if (!isSecureAuthUrl(resource, config.allowLocalhostHttp) || URI(resource).rawQuery != null) {
            throw YunleAuthException.InvalidConfiguration("Invalid resource indicator")
        }
        validateRedirect(config.redirect, config.allowLocalhostHttp)
        val endpoints = resolveEndpoints(config)
        val authUri = URI(endpoints.authorizationEndpoint)

        val existingParams = mutableListOf<Pair<String, String>>()
        val rawExistingQuery = authUri.rawQuery
        if (!rawExistingQuery.isNullOrEmpty()) {
            val parsed = parseQueryPairsStrict(rawExistingQuery)
                ?: throw YunleAuthException.InvalidConfiguration("Invalid authorizationEndpoint query")
            for ((k, v) in parsed) {
                if (k in sdkOwnedAuthorizeKeys) {
                    throw YunleAuthException.InvalidConfiguration("authorizationEndpoint must not pre-set '$k'")
                }
                existingParams.add(k to v)
            }
        }

        val params = buildList {
            addAll(existingParams)
            add("response_type" to "code")
            add("client_id" to clientId)
            add("redirect_uri" to config.redirect.uriString)
            add("resource" to resource)
            add("scope" to normalizeScopes(config.scopes))
            add("state" to state)
            add("nonce" to nonce)
            add("code_challenge_method" to "S256")
            add("code_challenge" to codeChallenge)
            val uniquePrompts = prompts.distinct()
            if (uniquePrompts.isNotEmpty()) {
                add("prompt" to uniquePrompts.joinToString(" ") { it.wireValue })
            }
        }

        val baseWithoutQuery = endpoints.authorizationEndpoint.substringBefore('?')
        return "$baseWithoutQuery?${encodeForm(params)}"
    }

    fun parseCallbackUrl(
        rawUrl: String,
        redirect: AuthRedirect,
        expectedIssuer: String,
        requireIss: Boolean,
    ): CallbackParseResult {
        val uri = runCatching { URI(rawUrl) }.getOrNull()
            ?: return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("invalid_callback", "回调地址格式无效"),
            )

        if (uri.rawFragment != null) {
            return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("invalid_callback", "回调地址不允许包含片段"),
            )
        }
        if (!uri.rawUserInfo.isNullOrEmpty()) {
            return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("invalid_callback", "回调地址格式无效"),
            )
        }

        var expectedFixedQuery: List<Pair<String, String>> = emptyList()

        when (redirect) {
            is AuthRedirect.CustomScheme -> {
                if (!uri.scheme.equals(redirect.scheme, ignoreCase = true)) {
                    return CallbackParseResult.Failure(
                        YunleAuthException.InvalidCallback("invalid_callback", "未知的回调协议"),
                    )
                }
                if (!uri.rawAuthority.isNullOrEmpty() || !uri.host.isNullOrEmpty() || uri.port != -1) {
                    return CallbackParseResult.Failure(
                        YunleAuthException.InvalidCallback("invalid_callback", "回调地址格式无效"),
                    )
                }
                val expectedPath = if (redirect.path.startsWith("/")) redirect.path else "/${redirect.path}"
                val actualPath = uri.rawPath ?: uri.rawSchemeSpecificPart?.substringBefore('?')
                if (actualPath != expectedPath) {
                    return CallbackParseResult.Failure(
                        YunleAuthException.InvalidCallback("invalid_callback", "回调路径不匹配"),
                    )
                }
            }
            is AuthRedirect.Https -> {
                val expectedUri = runCatching { URI(redirect.url) }.getOrNull()
                    ?: return CallbackParseResult.Failure(
                        YunleAuthException.InvalidCallback("invalid_callback", "回调配置无效"),
                    )
                if (!uri.scheme.equals(expectedUri.scheme, ignoreCase = true) ||
                    !uri.host.equals(expectedUri.host, ignoreCase = true) ||
                    effectivePort(uri) != effectivePort(expectedUri) ||
                    uri.rawPath != expectedUri.rawPath
                ) {
                    return CallbackParseResult.Failure(
                        YunleAuthException.InvalidCallback("invalid_callback", "回调地址不匹配"),
                    )
                }
                val rawExpectedQuery = expectedUri.rawQuery
                if (!rawExpectedQuery.isNullOrEmpty()) {
                    expectedFixedQuery = parseQueryPairsStrict(rawExpectedQuery)
                        ?: return CallbackParseResult.Failure(
                            YunleAuthException.InvalidCallback("invalid_callback", "回调配置无效"),
                        )
                }
            }
        }

        val rawQuery = uri.rawQuery ?: uri.rawSchemeSpecificPart?.substringAfter('?', "")
        if (rawQuery.isNullOrBlank()) {
            return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("invalid_callback", "回调参数为空"),
            )
        }

        val allPairs = parseQueryPairsStrict(rawQuery)
            ?: return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("invalid_callback", "回调参数格式无效"),
            )

        val params = linkedMapOf<String, String>()
        for ((k, v) in allPairs) {
            if (k in reservedCallbackKeys && params.containsKey(k)) {
                return CallbackParseResult.Failure(
                    YunleAuthException.InvalidCallback("invalid_callback", "回调参数存在重复键"),
                )
            }
            if (!params.containsKey(k)) {
                params[k] = v
            }
        }

        for ((fixedKey, fixedValue) in expectedFixedQuery) {
            val matching = allPairs.filter { it.first == fixedKey }.map { it.second }
            if (matching != listOf(fixedValue)) {
                return CallbackParseResult.Failure(
                    YunleAuthException.InvalidCallback("invalid_callback", "回调固定参数不匹配"),
                )
            }
        }

        val rawCode = params["code"]?.trim().orEmpty()
        val rawError = params["error"]?.trim().orEmpty()
        // Preserve opaque state value without trimming whitespace.
        val state = params["state"]?.takeIf { it.isNotEmpty() }

        if (rawCode.isNotEmpty() && rawError.isNotEmpty()) {
            return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("invalid_callback", "回调参数同时包含授权码与错误"),
                state = state,
            )
        }
        if (rawCode.isEmpty() && rawError.isEmpty()) {
            return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("invalid_callback", "回调参数缺少授权码或错误信息"),
                state = state,
            )
        }

        // RFC 9207 §2.4: exact decoded string comparison on both success and error callbacks.
        val rawIss = params["iss"]
        if (rawIss != null) {
            if (rawIss != expectedIssuer) {
                return CallbackParseResult.Failure(
                    YunleAuthException.IssuerMismatch(),
                    state = state,
                )
            }
        } else if (requireIss) {
            return CallbackParseResult.Failure(
                YunleAuthException.MissingIssuer(),
                state = state,
            )
        }

        if (rawError.isNotEmpty()) {
            val description = params["error_description"]?.trim().orEmpty()
            return CallbackParseResult.Failure(
                YunleAuthException.ProviderError(rawError, description.ifEmpty { rawError }),
                state = state,
            )
        }

        if (state == null) {
            return CallbackParseResult.Failure(
                YunleAuthException.InvalidCallback("missing_state", "回调参数缺少状态校验"),
                state = null,
            )
        }

        return CallbackParseResult.Success(code = rawCode, state = state, iss = rawIss)
    }

    fun sanitizeAvatarUrl(raw: String?, allowLocalhostHttp: Boolean = false): String? {
        val trimmed = raw?.trim() ?: return null
        if (trimmed.isEmpty() || trimmed.length > 512) return null
        if (!isSecureAuthUrl(trimmed, allowLocalhostHttp)) return null
        return runCatching { URI(trimmed).toASCIIString() }.getOrNull()
    }

    fun parseUserInfo(rawJson: String, allowLocalhostHttp: Boolean = false): AuthUserInfo {
        val obj = runCatching { JSONObject(rawJson) }.getOrNull()
            ?: throw YunleAuthException.TokenRequestFailed(502, "invalid_userinfo", "认证服务返回了无效的用户资料")
        val sub = (obj.opt("sub") as? String)?.trim().orEmpty()
        if (sub.isEmpty()) {
            throw YunleAuthException.TokenRequestFailed(502, "invalid_userinfo", "认证服务返回了无效的用户资料")
        }

        val isAnonymous = obj.optBoolean("isAnonymous", false) || obj.optBoolean("is_anonymous", false)
        val status = (obj.opt("status") as? String)?.trim()?.lowercase().orEmpty()
        val inactive = isAnonymous ||
            obj.optBoolean("banned", false) ||
            obj.optBoolean("disabled", false) ||
            obj.optBoolean("suspended", false) ||
            obj.optBoolean("deleted", false) ||
            (status.isNotEmpty() && status in inactiveAccountStatuses)
        if (inactive) {
            throw YunleAuthException.InactiveAccount()
        }

        val hasProfileClaims = obj.has("name") ||
            obj.has("nickname") ||
            obj.has("preferred_username") ||
            obj.has("picture")

        val displayName = listOf("name", "nickname", "preferred_username")
            .asSequence()
            .mapNotNull { (obj.opt(it) as? String)?.trim() }
            .firstOrNull { it.isNotEmpty() }

        val rawPicture = (obj.opt("picture") as? String)?.trim().orEmpty()
        val avatarUrl = sanitizeAvatarUrl(rawPicture, allowLocalhostHttp)
        val pictureRejected = rawPicture.isNotEmpty() && avatarUrl == null

        val email = (obj.opt("email") as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val phoneNumber = ((obj.opt("phone_number") as? String) ?: (obj.opt("phoneNumber") as? String))
            ?.trim()?.takeIf { it.isNotEmpty() }

        return AuthUserInfo(
            sub = sub,
            displayName = displayName,
            avatarUrl = avatarUrl,
            hasProfileClaims = hasProfileClaims,
            pictureRejected = pictureRejected,
            email = email,
            phoneNumber = phoneNumber,
        )
    }

    internal fun encodeForm(params: List<Pair<String, String>>): String =
        params.joinToString("&") { (k, v) ->
            "${URLEncoder.encode(k, StandardCharsets.UTF_8.name()).replace("+", "%20")}=${
                URLEncoder.encode(v, StandardCharsets.UTF_8.name()).replace("+", "%20")
            }"
        }

    private fun effectivePort(uri: URI): Int {
        if (uri.port != -1) return uri.port
        return when (uri.scheme?.lowercase()) {
            "https" -> 443
            "http" -> 80
            else -> -1
        }
    }

    private fun parseQueryPairsStrict(rawQuery: String): List<Pair<String, String>>? {
        val result = ArrayList<Pair<String, String>>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val rawKey = if (idx >= 0) pair.substring(0, idx) else pair
            val rawValue = if (idx >= 0) pair.substring(idx + 1) else ""
            val decodedKey = decodeFormComponentStrict(rawKey) ?: return null
            val decodedValue = decodeFormComponentStrict(rawValue) ?: return null
            result.add(decodedKey to decodedValue)
        }
        return result
    }

    private fun decodeFormComponentStrict(raw: String): String? {
        val bytes = ArrayList<Byte>(raw.length)
        var i = 0
        while (i < raw.length) {
            val ch = raw[i]
            when {
                ch == '+' -> {
                    bytes.add(' '.code.toByte())
                    i++
                }
                ch == '%' -> {
                    if (i + 2 >= raw.length) return null
                    val hi = Character.digit(raw[i + 1], 16)
                    val lo = Character.digit(raw[i + 2], 16)
                    if (hi == -1 || lo == -1) return null
                    bytes.add(((hi shl 4) or lo).toByte())
                    i += 3
                }
                else -> {
                    for (b in ch.toString().toByteArray(StandardCharsets.UTF_8)) {
                        bytes.add(b)
                    }
                    i++
                }
            }
        }
        val decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return runCatching {
            decoder.decode(ByteBuffer.wrap(bytes.toByteArray())).toString()
        }.getOrNull()
    }
}
