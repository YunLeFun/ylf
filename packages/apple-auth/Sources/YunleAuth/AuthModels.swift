import Foundation

public enum AuthStatus: String, Sendable, Equatable, Codable {
    case guest
    case authenticated
    case reauthRequired
}

/// Public, non-sensitive authentication state exposed to UI and extensions.
/// Never carries access tokens or refresh tokens.
public struct AuthSnapshot: Equatable, Sendable {
    public var status: AuthStatus
    public var uid: String?
    public var sessionID: String?
    public var displayName: String?
    public var avatarURL: String?
    public var profileUpdatedAt: Int64?
    public var busy: Bool
    public var errorMessage: String?

    public init(
        status: AuthStatus = .guest,
        uid: String? = nil,
        sessionID: String? = nil,
        displayName: String? = nil,
        avatarURL: String? = nil,
        profileUpdatedAt: Int64? = nil,
        busy: Bool = false,
        errorMessage: String? = nil
    ) {
        self.status = status
        self.uid = uid
        self.sessionID = sessionID
        self.displayName = displayName
        self.avatarURL = avatarURL
        self.profileUpdatedAt = profileUpdatedAt
        self.busy = busy
        self.errorMessage = errorMessage
    }
}

public enum AuthRedirect: Sendable, Equatable {
    case https(URL)
    case customScheme(scheme: String, path: String)

    public var uriString: String {
        switch self {
        case .https(let url):
            return url.absoluteString
        case .customScheme(let scheme, let path):
            let normalizedPath = path.hasPrefix("/") ? path : "/\(path)"
            return "\(scheme):\(normalizedPath)"
        }
    }
}

public enum AuthPromptToken: String, Sendable, Equatable, Codable {
    case login
    case consent
    case selectAccount = "select_account"
}

public struct AuthPromptPolicy: Sendable, Equatable {
    public var standard: [AuthPromptToken]
    public var switchAccount: [AuthPromptToken]

    public init(standard: [AuthPromptToken], switchAccount: [AuthPromptToken]) {
        self.standard = standard
        self.switchAccount = switchAccount
    }

    public static let verifiedHTTPS = AuthPromptPolicy(
        standard: [],
        switchAccount: [.login, .selectAccount]
    )

    public static let explicitConsent = AuthPromptPolicy(
        standard: [.consent],
        switchAccount: [.login, .consent, .selectAccount]
    )
}

public enum AuthSignInMode: Sendable, Equatable {
    case standard
    case switchAccount
    case custom([AuthPromptToken])
}

public struct AuthEndpointOverrides: Sendable, Equatable {
    public var authorizationEndpoint: URL?
    public var tokenEndpoint: URL?
    public var userInfoEndpoint: URL?
    public var revocationEndpoint: URL?

    public init(
        authorizationEndpoint: URL? = nil,
        tokenEndpoint: URL? = nil,
        userInfoEndpoint: URL? = nil,
        revocationEndpoint: URL? = nil
    ) {
        self.authorizationEndpoint = authorizationEndpoint
        self.tokenEndpoint = tokenEndpoint
        self.userInfoEndpoint = userInfoEndpoint
        self.revocationEndpoint = revocationEndpoint
    }
}

public struct YunleAuthConfig: Sendable, Equatable {
    public static let defaultIssuerURL = "https://auth.yunle.fun/api/auth"

    public var issuerURL: String
    public var endpointOverrides: AuthEndpointOverrides
    public var clientID: String
    public var redirect: AuthRedirect
    public var resource: String
    public var scopes: [String]
    public var storageNamespace: String
    public var promptPolicy: AuthPromptPolicy
    public var requireIss: Bool
    public var allowLocalhostHttp: Bool
    public var keychainService: String?
    public var keychainAccessGroup: String?
    public var useDataProtectionKeychain: Bool

    public init(
        issuerURL: String = YunleAuthConfig.defaultIssuerURL,
        endpointOverrides: AuthEndpointOverrides = AuthEndpointOverrides(),
        clientID: String,
        redirect: AuthRedirect,
        resource: String,
        scopes: [String] = ["openid", "offline_access"],
        storageNamespace: String = "default",
        promptPolicy: AuthPromptPolicy? = nil,
        requireIss: Bool = true,
        allowLocalhostHttp: Bool = false,
        keychainService: String? = nil,
        keychainAccessGroup: String? = nil,
        useDataProtectionKeychain: Bool? = nil
    ) {
        self.issuerURL = issuerURL
        self.endpointOverrides = endpointOverrides
        self.clientID = clientID
        self.redirect = redirect
        self.resource = resource
        self.scopes = scopes
        self.storageNamespace = storageNamespace
        if let promptPolicy {
            self.promptPolicy = promptPolicy
        } else {
            switch redirect {
            case .https:
                self.promptPolicy = .verifiedHTTPS
            case .customScheme:
                self.promptPolicy = .explicitConsent
            }
        }
        self.requireIss = requireIss
        self.allowLocalhostHttp = allowLocalhostHttp
        self.keychainService = keychainService
        self.keychainAccessGroup = keychainAccessGroup
        self.useDataProtectionKeychain = useDataProtectionKeychain ?? (keychainAccessGroup != nil)
    }
}

public struct AuthTokenResponse: Sendable, Equatable {
    public var accessToken: String
    public var refreshToken: String?
    public var tokenType: String
    public var expiresIn: Int64
    public var idToken: String?
    public var scope: String?

    public init(
        accessToken: String,
        refreshToken: String? = nil,
        tokenType: String = "Bearer",
        expiresIn: Int64 = 300,
        idToken: String? = nil,
        scope: String? = nil
    ) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.tokenType = tokenType
        self.expiresIn = expiresIn
        self.idToken = idToken
        self.scope = scope
    }
}

public struct AuthUserInfo: Sendable, Equatable {
    public let sub: String
    public let displayName: String?
    public let avatarURL: String?
    public let hasProfileClaims: Bool
    public let pictureRejected: Bool
    public let email: String?
    public let phoneNumber: String?

    public init(
        sub: String,
        displayName: String? = nil,
        avatarURL: String? = nil,
        hasProfileClaims: Bool = true,
        pictureRejected: Bool = false,
        email: String? = nil,
        phoneNumber: String? = nil
    ) {
        self.sub = sub
        self.displayName = displayName
        self.avatarURL = avatarURL
        self.hasProfileClaims = hasProfileClaims
        self.pictureRejected = pictureRejected
        self.email = email
        self.phoneNumber = phoneNumber
    }
}

public enum AuthProfileRefreshOutcome: Sendable, Equatable {
    case skipped
    case updated(AuthSnapshot)
    case preservedOnTransientError
    case subjectMismatch(expected: String, actual: String)
    case inactiveAccount
}

public struct PendingSignInRequest: Sendable, Equatable {
    public let attemptID: UUID
    public let authorizationURL: URL
    public let redirect: AuthRedirect
    public let state: String

    public init(attemptID: UUID, authorizationURL: URL, redirect: AuthRedirect, state: String) {
        self.attemptID = attemptID
        self.authorizationURL = authorizationURL
        self.redirect = redirect
        self.state = state
    }
}

public struct PersistedAuthSession: Codable, Equatable, Sendable {
    public var version: Int
    public var uid: String
    public var sessionID: String
    public var namespace: String
    public var issuer: String
    public var clientID: String
    public var resource: String
    public var refreshToken: String
    public var reauthRequired: Bool
    public var updatedAtMs: Int64
    public var displayName: String?
    public var avatarURL: String?
    public var profileUpdatedAtMs: Int64?

    public init(
        version: Int = 1,
        uid: String,
        sessionID: String,
        namespace: String,
        issuer: String,
        clientID: String,
        resource: String,
        refreshToken: String,
        reauthRequired: Bool = false,
        updatedAtMs: Int64,
        displayName: String? = nil,
        avatarURL: String? = nil,
        profileUpdatedAtMs: Int64? = nil
    ) {
        self.version = version
        self.uid = uid
        self.sessionID = sessionID
        self.namespace = namespace
        self.issuer = issuer
        self.clientID = clientID
        self.resource = resource
        self.refreshToken = refreshToken
        self.reauthRequired = reauthRequired
        self.updatedAtMs = updatedAtMs
        self.displayName = displayName
        self.avatarURL = avatarURL
        self.profileUpdatedAtMs = profileUpdatedAtMs
    }
}

public struct PendingAuthFlow: Codable, Equatable, Sendable {
    public var version: Int
    public var attemptID: UUID
    public var state: String
    public var nonce: String
    public var codeVerifier: String
    public var redirectURI: String
    public var issuer: String
    public var clientID: String
    public var resource: String
    public var namespace: String
    public var createdAtMs: Int64

    public init(
        version: Int = 1,
        attemptID: UUID,
        state: String,
        nonce: String,
        codeVerifier: String,
        redirectURI: String,
        issuer: String,
        clientID: String,
        resource: String,
        namespace: String,
        createdAtMs: Int64
    ) {
        self.version = version
        self.attemptID = attemptID
        self.state = state
        self.nonce = nonce
        self.codeVerifier = codeVerifier
        self.redirectURI = redirectURI
        self.issuer = issuer
        self.clientID = clientID
        self.resource = resource
        self.namespace = namespace
        self.createdAtMs = createdAtMs
    }
}

public enum YunleAuthError: Error, LocalizedError, Sendable, Equatable {
    case invalidConfiguration(String)
    case invalidCallback(code: String, message: String)
    case providerError(code: String, description: String)
    case stateMismatch
    case issuerMismatch
    case missingIssuer
    case missingRefreshToken
    case tokenRequestFailed(status: Int, code: String, message: String)
    case reauthRequired(message: String)
    case sessionSwitched
    case storageUnavailable(String)
    case storageCorrupted(String)
    case inactiveAccount
    case subjectMismatch
    case cancelled
    case timeout
    case unsupportedPlatformForHTTPSCallback
    case browserStartFailed

    public var errorDescription: String? {
        switch self {
        case .invalidConfiguration(let message):
            return message
        case .invalidCallback(_, let message):
            return message
        case .providerError(let code, let description):
            return description.isEmpty ? "授权未完成：\(code)" : "授权未完成：\(description)"
        case .stateMismatch:
            return "授权会话已过期或状态不匹配，请重新发起登录"
        case .issuerMismatch:
            return "授权签发方不匹配"
        case .missingIssuer:
            return "授权回调缺少签发方标识（iss）"
        case .missingRefreshToken:
            return "认证服务未返回离线刷新令牌"
        case .tokenRequestFailed(_, _, let message):
            return message
        case .reauthRequired(let message):
            return message
        case .sessionSwitched:
            return "账号会话已切换"
        case .storageUnavailable(let message):
            return message
        case .storageCorrupted(let message):
            return message
        case .inactiveAccount:
            return "当前账号已被停用或处于注销状态"
        case .subjectMismatch:
            return "账号主体核对不一致"
        case .cancelled:
            return "授权已取消"
        case .timeout:
            return "授权超时，请重新发起登录"
        case .unsupportedPlatformForHTTPSCallback:
            return "当前系统版本不支持 HTTPS 回调验证"
        case .browserStartFailed:
            return "无法启动系统认证窗口"
        }
    }
}

/// Authoritative pre-commit identity & admission hook executed after code exchange
/// and before persisting the session. Default implementation validates UserInfo.
public typealias SubjectValidator = @Sendable (AuthTokenResponse) async throws -> String

/// In-memory short-lived Step-Up token minted for a high-risk operation (such as account deletion).
/// Never carries a refresh token and is never written to persistent storage.
public struct YunleStepUpAccessToken: Sendable, Equatable {
    public let accessToken: String
    public let uid: String
    public let expiresAtMs: Int64
    public let scope: String?
    public let idToken: String?

    public init(
        accessToken: String,
        uid: String,
        expiresAtMs: Int64,
        scope: String? = nil,
        idToken: String? = nil
    ) {
        self.accessToken = accessToken
        self.uid = uid
        self.expiresAtMs = expiresAtMs
        self.scope = scope
        self.idToken = idToken
    }
}

public struct YunlePendingStepUpRequest: Sendable, Equatable {
    public let attemptID: UUID
    public let authorizationURL: URL
    public let redirect: AuthRedirect
    public let state: String
    public let nonce: String
    public let codeVerifier: String
    public let redirectURI: String
    public let resource: String
    public let scopes: [String]
    public let maxAge: Int

    public init(
        attemptID: UUID = UUID(),
        authorizationURL: URL,
        redirect: AuthRedirect,
        state: String,
        nonce: String,
        codeVerifier: String,
        redirectURI: String,
        resource: String,
        scopes: [String],
        maxAge: Int
    ) {
        self.attemptID = attemptID
        self.authorizationURL = authorizationURL
        self.redirect = redirect
        self.state = state
        self.nonce = nonce
        self.codeVerifier = codeVerifier
        self.redirectURI = redirectURI
        self.resource = resource
        self.scopes = scopes
        self.maxAge = maxAge
    }
}

public struct YunleAccountDeletionStatus: Codable, Sendable, Equatable {
    public enum Status: String, Codable, Sendable, Equatable {
        case none
        case pending
        case finalizing
        case completed
        case attentionRequired = "attention_required"
    }

    public let status: Status
    public let requestedAt: Int64?
    public let scheduledAt: Int64?
    public let remainingMs: Int64
    public let canCancel: Bool

    public init(
        status: Status,
        requestedAt: Int64? = nil,
        scheduledAt: Int64? = nil,
        remainingMs: Int64 = 0,
        canCancel: Bool = false
    ) {
        self.status = status
        self.requestedAt = requestedAt
        self.scheduledAt = scheduledAt
        self.remainingMs = remainingMs
        self.canCancel = canCancel
    }
}

public struct YunleAccountMembership: Codable, Equatable, Sendable {
    public let isActive: Bool
    public let level: String?
    public let expireAt: Int64?

    public init(isActive: Bool, level: String? = nil, expireAt: Int64? = nil) {
        self.isActive = isActive
        self.level = level
        self.expireAt = expireAt
    }
}

public struct YunleAccountSnapshot: Codable, Equatable, Sendable {
    public let coin: Int
    public let membership: YunleAccountMembership

    public init(coin: Int, membership: YunleAccountMembership) {
        self.coin = coin
        self.membership = membership
    }
}

public enum YunleAccountDeletionError: Error, LocalizedError, Sendable, Equatable {
    case stepUpRequired(maxAge: Int, scope: String?)
    case accountMismatch(expectedUID: String, actualUID: String)
    case syntheticAccountForbidden(String)
    case httpError(status: Int, code: String?, message: String)
    case invalidResponse
    case canceled

    public var errorDescription: String? {
        switch self {
        case .stepUpRequired:
            return "需要重新验证当前云乐坊账号身份后再继续操作"
        case .accountMismatch:
            return "重新验证的账号与当前登录账号不一致，请使用当前登录的云乐坊账号重试"
        case .syntheticAccountForbidden(let message):
            return message.isEmpty ? "测试账号暂不支持此功能" : message
        case .httpError(_, _, let message):
            return message.isEmpty ? "请求失败，请稍后重试" : message
        case .invalidResponse:
            return "服务返回了无效的响应格式"
        case .canceled:
            return "已取消身份验证"
        }
    }
}
