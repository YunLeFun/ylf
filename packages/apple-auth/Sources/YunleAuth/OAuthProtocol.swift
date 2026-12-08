import Foundation

public struct ResolvedAuthEndpoints: Sendable, Equatable {
    public let issuer: String
    public let authorizationEndpoint: URL
    public let tokenEndpoint: URL
    public let userInfoEndpoint: URL
    public let revocationEndpoint: URL?

    public init(
        issuer: String,
        authorizationEndpoint: URL,
        tokenEndpoint: URL,
        userInfoEndpoint: URL,
        revocationEndpoint: URL? = nil
    ) {
        self.issuer = issuer
        self.authorizationEndpoint = authorizationEndpoint
        self.tokenEndpoint = tokenEndpoint
        self.userInfoEndpoint = userInfoEndpoint
        self.revocationEndpoint = revocationEndpoint
    }
}

public enum CallbackParseResult: Sendable, Equatable {
    case success(code: String, state: String, iss: String?)
    case failure(error: YunleAuthError, state: String?)
}

public enum OAuthProtocol {
    private static let loopbackHosts: Set<String> = ["localhost", "127.0.0.1", "[::1]", "::1"]
    private static let reservedCallbackKeys: Set<String> = [
        "code",
        "state",
        "iss",
        "error",
        "error_description",
    ]
    private static let sdkOwnedAuthorizeKeys: Set<String> = [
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
        "max_age",
    ]
    private static let inactiveAccountStatuses: Set<String> = [
        "banned",
        "disabled",
        "suspended",
        "deleted",
    ]

    public static func isSecureAuthURL(_ raw: String, allowLocalhostHttp: Bool = false) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let components = URLComponents(string: trimmed),
              components.user == nil,
              components.password == nil,
              components.fragment == nil,
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(),
              !host.isEmpty
        else {
            return false
        }
        if scheme == "https" {
            return true
        }
        if allowLocalhostHttp && scheme == "http" {
            return loopbackHosts.contains(host)
        }
        return false
    }

    /// Validates and normalizes an issuer identifier by trimming trailing `/` characters
    /// while preserving exact host/path casing and percent-encoding for RFC 9207 `iss` comparison.
    public static func normalizeIssuerURL(_ raw: String, allowLocalhostHttp: Bool = false) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isSecureAuthURL(trimmed, allowLocalhostHttp: allowLocalhostHttp),
              let components = URLComponents(string: trimmed),
              components.query == nil,
              components.url != nil
        else {
            throw YunleAuthError.invalidConfiguration("Invalid auth issuer URL: \(raw)")
        }
        return trimmed.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
    }

    public static func resolveEndpoints(config: YunleAuthConfig) throws -> ResolvedAuthEndpoints {
        let normalizedIssuer = try normalizeIssuerURL(
            config.issuerURL,
            allowLocalhostHttp: config.allowLocalhostHttp
        )

        func resolveEndpoint(_ override: URL?, suffix: String, label: String) throws -> URL {
            let candidate = override?.absoluteString.trimmingCharacters(in: .whitespacesAndNewlines)
                ?? "\(normalizedIssuer)\(suffix)"
            guard isSecureAuthURL(candidate, allowLocalhostHttp: config.allowLocalhostHttp),
                  let url = URL(string: candidate)
            else {
                throw YunleAuthError.invalidConfiguration("Invalid \(label) URL")
            }
            return url
        }

        let revocationEndpoint: URL?
        if let override = config.endpointOverrides.revocationEndpoint {
            let candidate = override.absoluteString.trimmingCharacters(in: .whitespacesAndNewlines)
            guard isSecureAuthURL(candidate, allowLocalhostHttp: config.allowLocalhostHttp),
                  let url = URL(string: candidate)
            else {
                throw YunleAuthError.invalidConfiguration("Invalid revocationEndpoint URL")
            }
            revocationEndpoint = url
        } else {
            revocationEndpoint = nil
        }

        return ResolvedAuthEndpoints(
            issuer: normalizedIssuer,
            authorizationEndpoint: try resolveEndpoint(
                config.endpointOverrides.authorizationEndpoint,
                suffix: "/oauth2/authorize",
                label: "authorizationEndpoint"
            ),
            tokenEndpoint: try resolveEndpoint(
                config.endpointOverrides.tokenEndpoint,
                suffix: "/oauth2/token",
                label: "tokenEndpoint"
            ),
            userInfoEndpoint: try resolveEndpoint(
                config.endpointOverrides.userInfoEndpoint,
                suffix: "/oauth2/userinfo",
                label: "userInfoEndpoint"
            ),
            revocationEndpoint: revocationEndpoint
        )
    }

    public static func normalizeScopes(_ scopes: [String]) -> String {
        var seen: Set<String> = []
        var unique: [String] = []
        for raw in scopes {
            for token in raw.split(whereSeparator: \.isWhitespace).map(String.init) where !token.isEmpty {
                if seen.insert(token).inserted {
                    unique.append(token)
                }
            }
        }
        return unique.isEmpty ? "openid" : unique.joined(separator: " ")
    }

    public static func buildAuthorizeURL(
        config: YunleAuthConfig,
        state: String,
        nonce: String,
        codeChallenge: String,
        prompt: [AuthPromptToken],
        maxAge: Int? = nil
    ) throws -> URL {
        let clientID = config.clientID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clientID.isEmpty else {
            throw YunleAuthError.invalidConfiguration("clientID is required")
        }
        let resource = config.resource.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isSecureAuthURL(resource, allowLocalhostHttp: config.allowLocalhostHttp),
              let resourceComponents = URLComponents(string: resource),
              resourceComponents.query == nil
        else {
            throw YunleAuthError.invalidConfiguration("Invalid resource indicator")
        }
        try validateRedirect(config.redirect, allowLocalhostHttp: config.allowLocalhostHttp)

        let endpoints = try resolveEndpoints(config: config)
        guard var components = URLComponents(url: endpoints.authorizationEndpoint, resolvingAgainstBaseURL: false) else {
            throw YunleAuthError.invalidConfiguration("Invalid authorization endpoint")
        }

        var existingParams: [(String, String)] = []
        if let rawExisting = components.percentEncodedQuery, !rawExisting.isEmpty {
            guard let parsed = parseQueryPairsStrict(rawExisting) else {
                throw YunleAuthError.invalidConfiguration("Invalid authorizationEndpoint query")
            }
            for (k, v) in parsed {
                if sdkOwnedAuthorizeKeys.contains(k) {
                    throw YunleAuthError.invalidConfiguration("authorizationEndpoint must not pre-set '\(k)'")
                }
                existingParams.append((k, v))
            }
        }

        var params = existingParams
        params.append(contentsOf: [
            ("response_type", "code"),
            ("client_id", clientID),
            ("redirect_uri", config.redirect.uriString),
            ("resource", resource),
            ("scope", normalizeScopes(config.scopes)),
            ("state", state),
            ("nonce", nonce),
            ("code_challenge_method", "S256"),
            ("code_challenge", codeChallenge),
        ])

        var uniquePrompts: [AuthPromptToken] = []
        var seenPrompts: Set<AuthPromptToken> = []
        for token in prompt where seenPrompts.insert(token).inserted {
            uniquePrompts.append(token)
        }
        if !uniquePrompts.isEmpty {
            params.append(("prompt", uniquePrompts.map(\.rawValue).joined(separator: " ")))
        }
        if let maxAge {
            guard maxAge >= 0 else {
                throw YunleAuthError.invalidConfiguration("maxAge must be non-negative")
            }
            params.append(("max_age", String(maxAge)))
        }

        components.percentEncodedQuery = encodeFormPairs(params)
        guard let url = components.url else {
            throw YunleAuthError.invalidConfiguration("Failed to build authorization URL")
        }
        return url
    }

    public static func validateRedirect(_ redirect: AuthRedirect, allowLocalhostHttp: Bool) throws {
        switch redirect {
        case .https(let url):
            guard isSecureAuthURL(url.absoluteString, allowLocalhostHttp: allowLocalhostHttp),
                  let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  components.scheme?.lowercased() == "https" || (allowLocalhostHttp && components.scheme?.lowercased() == "http")
            else {
                throw YunleAuthError.invalidConfiguration("Invalid HTTPS redirect URI")
            }
            if let rawQuery = components.percentEncodedQuery, !rawQuery.isEmpty {
                guard let pairs = parseQueryPairsStrict(rawQuery) else {
                    throw YunleAuthError.invalidConfiguration("Invalid HTTPS redirect URI query")
                }
                for (key, _) in pairs where reservedCallbackKeys.contains(key) {
                    throw YunleAuthError.invalidConfiguration("HTTPS redirect URI must not pre-set '\(key)'")
                }
            }
        case .customScheme(let scheme, let path):
            let trimmedScheme = scheme.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedScheme.isEmpty,
                  trimmedScheme.range(of: #"^[A-Za-z][A-Za-z0-9+.-]*$"#, options: .regularExpression) != nil
            else {
                throw YunleAuthError.invalidConfiguration("Invalid custom callback scheme")
            }
            let normalizedPath = path.hasPrefix("/") ? path : "/\(path)"
            guard normalizedPath != "/", !normalizedPath.contains("?"), !normalizedPath.contains("#") else {
                throw YunleAuthError.invalidConfiguration("Invalid custom callback path")
            }
        }
    }

    public static func parseCallbackURL(
        _ url: URL,
        redirect: AuthRedirect,
        expectedIssuer: String,
        requireIss: Bool
    ) -> CallbackParseResult {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调地址格式无效"), state: nil)
        }

        if components.fragment != nil {
            return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调地址不允许包含片段"), state: nil)
        }

        if components.user != nil || components.password != nil {
            return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调地址格式无效"), state: nil)
        }

        var expectedFixedQuery: [(String, String)] = []

        switch redirect {
        case .customScheme(let expectedScheme, let expectedPath):
            guard let scheme = components.scheme, scheme.caseInsensitiveCompare(expectedScheme) == .orderedSame else {
                return .failure(error: .invalidCallback(code: "invalid_callback", message: "未知的回调协议"), state: nil)
            }
            if let host = components.host, !host.isEmpty {
                return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调地址格式无效"), state: nil)
            }
            if components.port != nil {
                return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调地址格式无效"), state: nil)
            }
            let normalizedExpectedPath = expectedPath.hasPrefix("/") ? expectedPath : "/\(expectedPath)"
            guard components.percentEncodedPath == normalizedExpectedPath else {
                return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调路径不匹配"), state: nil)
            }

        case .https(let expectedURL):
            guard let expectedComponents = URLComponents(url: expectedURL, resolvingAgainstBaseURL: false),
                  let expectedScheme = expectedComponents.scheme?.lowercased(),
                  let actualScheme = components.scheme?.lowercased(),
                  actualScheme == expectedScheme,
                  let expectedHost = expectedComponents.host?.lowercased(),
                  let actualHost = components.host?.lowercased(),
                  actualHost == expectedHost,
                  effectivePort(components) == effectivePort(expectedComponents),
                  components.percentEncodedPath == expectedComponents.percentEncodedPath
            else {
                return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调地址不匹配"), state: nil)
            }
            if let rawExpectedQuery = expectedComponents.percentEncodedQuery, !rawExpectedQuery.isEmpty {
                guard let pairs = parseQueryPairsStrict(rawExpectedQuery) else {
                    return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调配置无效"), state: nil)
                }
                expectedFixedQuery = pairs
            }
        }

        guard let rawQuery = components.percentEncodedQuery, !rawQuery.isEmpty else {
            return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调参数为空"), state: nil)
        }

        guard let allPairs = parseQueryPairsStrict(rawQuery) else {
            return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调参数格式无效"), state: nil)
        }

        var params: [String: String] = [:]
        for (k, v) in allPairs {
            if reservedCallbackKeys.contains(k) && params[k] != nil {
                return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调参数存在重复键"), state: nil)
            }
            if params[k] == nil {
                params[k] = v
            }
        }

        for (fixedKey, fixedValue) in expectedFixedQuery {
            let matchingValues = allPairs.filter { $0.0 == fixedKey }.map(\.1)
            guard matchingValues == [fixedValue] else {
                return .failure(error: .invalidCallback(code: "invalid_callback", message: "回调固定参数不匹配"), state: nil)
            }
        }

        let rawCode = params["code"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let rawError = params["error"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        // Preserve opaque state value without trimming whitespace.
        let state = (params["state"]?.isEmpty == false) ? params["state"] : nil

        if !rawCode.isEmpty && !rawError.isEmpty {
            return .failure(
                error: .invalidCallback(code: "invalid_callback", message: "回调参数同时包含授权码与错误"),
                state: state
            )
        }

        if rawCode.isEmpty && rawError.isEmpty {
            return .failure(
                error: .invalidCallback(code: "invalid_callback", message: "回调参数缺少授权码或错误信息"),
                state: state
            )
        }

        // RFC 9207 §2.4: exact decoded string equality on both success and error responses.
        let rawIss = params["iss"]
        if let rawIss {
            guard rawIss == expectedIssuer else {
                return .failure(error: .issuerMismatch, state: state)
            }
        } else if requireIss {
            return .failure(error: .missingIssuer, state: state)
        }

        if !rawError.isEmpty {
            let description = params["error_description"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return .failure(
                error: .providerError(code: rawError, description: description.isEmpty ? rawError : description),
                state: state
            )
        }

        guard let resolvedState = state else {
            return .failure(
                error: .invalidCallback(code: "missing_state", message: "回调参数缺少状态校验"),
                state: nil
            )
        }

        return .success(code: rawCode, state: resolvedState, iss: rawIss)
    }

    public static func sanitizeAvatarURL(_ raw: String?, allowLocalhostHttp: Bool = false) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty,
              trimmed.count <= 512,
              isSecureAuthURL(trimmed, allowLocalhostHttp: allowLocalhostHttp)
        else {
            return nil
        }
        return URLComponents(string: trimmed)?.url?.absoluteString
    }

    public static func parseUserInfo(data: Data, allowLocalhostHttp: Bool = false) throws -> AuthUserInfo {
        guard let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sub = (dict["sub"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !sub.isEmpty
        else {
            throw YunleAuthError.tokenRequestFailed(
                status: 502,
                code: "invalid_userinfo",
                message: "认证服务返回了无效的用户资料"
            )
        }

        let isAnonymous = (dict["isAnonymous"] as? Bool == true) || (dict["is_anonymous"] as? Bool == true)
        let status = (dict["status"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let isInactive = isAnonymous
            || (dict["banned"] as? Bool == true)
            || (dict["disabled"] as? Bool == true)
            || (dict["suspended"] as? Bool == true)
            || (dict["deleted"] as? Bool == true)
            || (!status.isEmpty && inactiveAccountStatuses.contains(status))

        if isInactive {
            throw YunleAuthError.inactiveAccount
        }

        let hasProfileClaims = dict["name"] != nil
            || dict["nickname"] != nil
            || dict["preferred_username"] != nil
            || dict["picture"] != nil

        let displayName = [dict["name"], dict["nickname"], dict["preferred_username"]]
            .compactMap { ($0 as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty })

        let rawPicture = (dict["picture"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let avatarURL = sanitizeAvatarURL(rawPicture, allowLocalhostHttp: allowLocalhostHttp)
        let pictureRejected = (rawPicture?.isEmpty == false) && avatarURL == nil

        let email = (dict["email"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let phone = ((dict["phone_number"] as? String) ?? (dict["phoneNumber"] as? String))?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        return AuthUserInfo(
            sub: sub,
            displayName: displayName,
            avatarURL: avatarURL,
            hasProfileClaims: hasProfileClaims,
            pictureRejected: pictureRejected,
            email: (email?.isEmpty == false) ? email : nil,
            phoneNumber: (phone?.isEmpty == false) ? phone : nil
        )
    }

    /// Decodes an unverified JWT payload's `sub` claim locally for subject-consistency checks.
    public static func decodeJWTSubject(_ token: String) -> String? {
        let segments = token.split(separator: ".", omittingEmptySubsequences: false)
        guard segments.count == 3,
              let data = PkceUtils.decodeBase64URL(String(segments[1])),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sub = (dict["sub"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !sub.isEmpty
        else {
            return nil
        }
        return sub
    }

    /// Parses RFC 9470 `WWW-Authenticate` Bearer challenge parameters for `insufficient_user_authentication`.
    public static func parseWWWAuthenticateStepUp(_ header: String) -> (maxAge: Int, scope: String?)? {
        let trimmed = header.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed.range(of: #"\berror\s*=\s*"?insufficient_user_authentication"?"#, options: .regularExpression) != nil
        else {
            return nil
        }
        var maxAge = 300
        if let range = trimmed.range(of: #"\bmax_age\s*=\s*"?(\d+)"?"#, options: .regularExpression) {
            let match = String(trimmed[range])
            let digits = match.components(separatedBy: CharacterSet.decimalDigits.inverted).joined()
            if let parsed = Int(digits), parsed >= 0 {
                maxAge = parsed
            }
        }
        var scope: String?
        if let range = trimmed.range(of: #"\bscope\s*=\s*"([^"]+)""#, options: .regularExpression) {
            let match = String(trimmed[range])
            if let firstQuote = match.firstIndex(of: "\""), let lastQuote = match.lastIndex(of: "\""), firstQuote < lastQuote {
                let extracted = String(match[match.index(after: firstQuote)..<lastQuote]).trimmingCharacters(in: .whitespacesAndNewlines)
                if !extracted.isEmpty {
                    scope = extracted
                }
            }
        }
        return (maxAge: maxAge, scope: scope)
    }

    public static func encodeFormPairs(_ params: [(String, String)]) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return params.map { key, value in
            let ek = key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key
            let ev = value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
            return "\(ek)=\(ev)"
        }.joined(separator: "&")
    }

    private static func effectivePort(_ components: URLComponents) -> Int? {
        if let port = components.port {
            return port
        }
        switch components.scheme?.lowercased() {
        case "https":
            return 443
        case "http":
            return 80
        default:
            return nil
        }
    }

    private static func parseQueryPairsStrict(_ rawQuery: String) -> [(String, String)]? {
        var result: [(String, String)] = []
        for pair in rawQuery.split(separator: "&", omittingEmptySubsequences: false) {
            if pair.isEmpty {
                continue
            }
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard let rawKey = parts.first,
                  let decodedKey = decodeFormComponent(String(rawKey))
            else {
                return nil
            }
            let decodedValue: String
            if parts.count == 2 {
                guard let v = decodeFormComponent(String(parts[1])) else {
                    return nil
                }
                decodedValue = v
            } else {
                decodedValue = ""
            }
            result.append((decodedKey, decodedValue))
        }
        return result
    }

    private static func decodeFormComponent(_ raw: String) -> String? {
        raw.replacingOccurrences(of: "+", with: " ").removingPercentEncoding
    }
}
