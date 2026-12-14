package `fun`.yunle.auth

import java.net.URI

enum class AuthStatus {
    GUEST,
    AUTHENTICATED,
    REAUTH_REQUIRED,
}

/**
 * Public, non-sensitive authentication state exposed to UI.
 * Never carries access tokens or refresh tokens.
 */
data class AuthSnapshot(
    val status: AuthStatus = AuthStatus.GUEST,
    val uid: String? = null,
    val sessionId: String? = null,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    val profileUpdatedAt: Long? = null,
    val busy: Boolean = false,
    val errorMessage: String? = null,
)

sealed interface AuthRedirect {
    val uriString: String

    data class Https(val url: String) : AuthRedirect {
        override val uriString: String = url
    }

    data class CustomScheme(val scheme: String, val path: String) : AuthRedirect {
        override val uriString: String
            get() {
                val normalizedPath = if (path.startsWith("/")) path else "/$path"
                return "$scheme:$normalizedPath"
            }
    }
}

enum class AuthPromptToken(val wireValue: String) {
    LOGIN("login"),
    CONSENT("consent"),
    SELECT_ACCOUNT("select_account"),
}

data class AuthPromptPolicy(
    val standard: List<AuthPromptToken>,
    val switchAccount: List<AuthPromptToken>,
) {
    companion object {
        val VERIFIED_HTTPS = AuthPromptPolicy(
            standard = emptyList(),
            switchAccount = listOf(AuthPromptToken.LOGIN, AuthPromptToken.SELECT_ACCOUNT),
        )

        val EXPLICIT_CONSENT = AuthPromptPolicy(
            standard = listOf(AuthPromptToken.CONSENT),
            switchAccount = listOf(
                AuthPromptToken.LOGIN,
                AuthPromptToken.CONSENT,
                AuthPromptToken.SELECT_ACCOUNT,
            ),
        )
    }
}

sealed interface AuthSignInMode {
    data object Standard : AuthSignInMode
    data object SwitchAccount : AuthSignInMode
    data class Custom(val prompts: List<AuthPromptToken>) : AuthSignInMode
}

data class AuthEndpointOverrides(
    val authorizationEndpoint: String? = null,
    val tokenEndpoint: String? = null,
    val userInfoEndpoint: String? = null,
    val revocationEndpoint: String? = null,
)

data class YunleAuthConfig(
    val issuer: String = DEFAULT_ISSUER,
    val endpointOverrides: AuthEndpointOverrides = AuthEndpointOverrides(),
    val clientId: String,
    val redirect: AuthRedirect,
    val resource: String,
    val scopes: List<String> = listOf("openid", "offline_access"),
    val storageNamespace: String = "default",
    val promptPolicy: AuthPromptPolicy = when (redirect) {
        is AuthRedirect.Https -> AuthPromptPolicy.VERIFIED_HTTPS
        is AuthRedirect.CustomScheme -> AuthPromptPolicy.EXPLICIT_CONSENT
    },
    val requireIss: Boolean = true,
    val allowLocalhostHttp: Boolean = false,
) {
    companion object {
        const val DEFAULT_ISSUER = "https://auth.yunle.fun/api/auth"
    }
}

data class ResolvedAuthEndpoints(
    val issuer: String,
    val authorizationEndpoint: String,
    val tokenEndpoint: String,
    val userInfoEndpoint: String,
    val revocationEndpoint: String? = null,
)

data class AuthTokenResponse(
    val accessToken: String,
    val refreshToken: String? = null,
    val tokenType: String = "Bearer",
    val expiresIn: Long = 300L,
    val idToken: String? = null,
    val scope: String? = null,
)

data class AuthUserInfo(
    val sub: String,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    val hasProfileClaims: Boolean = true,
    val pictureRejected: Boolean = false,
    val email: String? = null,
    val phoneNumber: String? = null,
)

sealed interface AuthProfileRefreshOutcome {
    data object Skipped : AuthProfileRefreshOutcome
    data class Updated(val snapshot: AuthSnapshot) : AuthProfileRefreshOutcome
    data object PreservedOnTransientError : AuthProfileRefreshOutcome
    data class SubjectMismatch(val expected: String, val actual: String) : AuthProfileRefreshOutcome
    data object InactiveAccount : AuthProfileRefreshOutcome
}

data class PendingSignInRequest(
    val attemptId: String,
    val authorizationUrl: String,
    val redirect: AuthRedirect,
    val state: String,
)

data class PersistedAuthSession(
    val version: Int = 1,
    val uid: String,
    val sessionId: String,
    val namespace: String,
    val issuer: String,
    val clientId: String,
    val resource: String,
    val refreshToken: String,
    val reauthRequired: Boolean = false,
    val updatedAtMs: Long,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    val profileUpdatedAtMs: Long? = null,
)

data class YunleAccountMembership(
    val isActive: Boolean,
    val level: String? = null,
    val expireAt: Long? = null,
)

data class YunleAccountSnapshot(
    val coin: Int,
    val membership: YunleAccountMembership,
)

data class PendingAuthFlow(
    val version: Int = 1,
    val attemptId: String,
    val state: String,
    val nonce: String,
    val codeVerifier: String,
    val redirectUri: String,
    val issuer: String,
    val clientId: String,
    val resource: String,
    val namespace: String,
    val createdAtMs: Long,
)

sealed class YunleAuthException(override val message: String, cause: Throwable? = null) : RuntimeException(message, cause) {
    class InvalidConfiguration(message: String) : YunleAuthException(message)
    class InvalidCallback(val code: String, message: String) : YunleAuthException(message)
    class ProviderError(val code: String, val description: String) : YunleAuthException(
        if (description.isBlank()) "授权未完成：$code" else "授权未完成：$description",
    )
    class StateMismatch(message: String = "授权会话已过期或状态不匹配，请重新发起登录") : YunleAuthException(message)
    class IssuerMismatch(message: String = "授权签发方不匹配") : YunleAuthException(message)
    class MissingIssuer(message: String = "授权回调缺少签发方标识（iss）") : YunleAuthException(message)
    class MissingRefreshToken(message: String = "认证服务未返回离线刷新令牌") : YunleAuthException(message)
    class TokenRequestFailed(val status: Int, val code: String, message: String) : YunleAuthException(message)
    class ReauthRequired(message: String = "需要重新授权云乐坊账号") : YunleAuthException(message)
    class SessionSwitched(message: String = "账号会话已切换") : YunleAuthException(message)
    class StorageUnavailable(message: String, cause: Throwable? = null) : YunleAuthException(message, cause)
    class StorageKeyInvalidated(message: String, cause: Throwable? = null) : YunleAuthException(message, cause)
    class StorageCorrupted(message: String, cause: Throwable? = null) : YunleAuthException(message, cause)
    class InactiveAccount(message: String = "当前账号已被停用或处于注销状态") : YunleAuthException(message)
    class SubjectMismatch(message: String = "账号主体核对不一致") : YunleAuthException(message)
    class Cancelled(message: String = "授权已取消") : YunleAuthException(message)
}

typealias SubjectValidator = suspend (AuthTokenResponse) -> String
