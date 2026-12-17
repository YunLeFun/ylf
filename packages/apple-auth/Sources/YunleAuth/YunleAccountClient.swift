import Foundation

public struct YunleUsagePeriod: Decodable, Equatable, Sendable {
    public let kind: String
    public let timeZone: String
    public let startAt: Int64
    public let endAt: Int64
}

public struct YunleUsagePoints: Decodable, Equatable, Sendable {
    public let chargedMicroPoints: Int64
    public let refundedMicroPoints: Int64
    public let netChargedMicroPoints: Int64
    public let transactionCount: Int64
    public var formattedPoints: String { (Decimal(netChargedMicroPoints) / 1000).formatted(.number.precision(.fractionLength(0...3))) }
}

public struct YunleAccountUsageSummary: Decodable, Equatable, Sendable {
    public let schemaVersion: Int64
    public let uid: String
    public let business: String
    public let period: YunleUsagePeriod
    public let aiPoints: YunleUsagePoints
}

public struct YunleUsageTransaction: Decodable, Equatable, Sendable {
    public let id: String
    public let type: String
    public let appId: String
    public let scope: String
    public let taskId: String?
    public let chargedMicroPoints: Int64
    public let availableDelta: Int64
    public let createdAt: Int64
    public var formattedPoints: String { (Decimal(chargedMicroPoints.magnitude) / 1000).formatted(.number.precision(.fractionLength(0...3))) }
}

public struct YunleUsageTransactionPage: Decodable, Equatable, Sendable {
    public let schemaVersion: Int64
    public let uid: String
    public let business: String
    public let items: [YunleUsageTransaction]
    public let nextCursor: String?
}

public struct YunleAccountBalances: Decodable, Equatable, Sendable {
    public let uid: String
    public let coin: Int64
    public let availableMicroPoints: Int64
    public static let historyURL = URL(string: "https://www.yunle.fun/wallet?view=history&asset=ai-points")!

    public var formattedPoints: String {
        (Decimal(availableMicroPoints) / 1000).formatted(.number.precision(.fractionLength(0...3)))
    }
}

/// Extension-safe client for YunLeFun unified account lifecycle endpoints and RFC 9470 Step-Up authorization.
/// Holds no persistent credentials; Step-Up tokens remain strictly ephemeral in memory and never request `offline_access`.
public final class YunleAccountClient: Sendable {
    public static let defaultPlatformAPIOrigin = "https://api.yunle.fun"
    public static let deletionReadScope = "account:deletion:read"
    public static let deletionWriteScope = "account:deletion:write"
    public static let defaultStepUpScopes = ["openid", deletionReadScope, deletionWriteScope]
    public static let defaultStepUpMaxAgeSeconds = 300

    public let config: YunleAuthConfig
    public let platformAPIOrigin: String
    private let httpClient: OAuthHttpClient
    private let transport: AuthHttpTransport
    private let nowMs: @Sendable () -> Int64

    public init(
        config: YunleAuthConfig,
        platformAPIOrigin: String = YunleAccountClient.defaultPlatformAPIOrigin,
        transport: AuthHttpTransport? = nil,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.config = config
        self.platformAPIOrigin = platformAPIOrigin
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        let resolvedTransport: AuthHttpTransport = transport ?? { request in
            try await SharedAuthHttpSession.ephemeral.data(for: request)
        }
        self.transport = resolvedTransport
        self.httpClient = OAuthHttpClient(config: config, transport: resolvedTransport)
        self.nowMs = nowMs
    }

    /// Creates a one-shot Step-Up authorization request forcing fresh login re-authentication (`prompt=login` + `max_age`).
    /// Defensively strips `offline_access` so high-privilege grants never mint long-lived refresh tokens.
    public func beginStepUpAuthorization(
        scopes: [String] = YunleAccountClient.defaultStepUpScopes,
        requiresConsent: Bool? = nil,
        maxAge: Int = YunleAccountClient.defaultStepUpMaxAgeSeconds
    ) throws -> YunlePendingStepUpRequest {
        guard OAuthProtocol.isSecureAuthURL(platformAPIOrigin, allowLocalhostHttp: config.allowLocalhostHttp),
              let originComponents = URLComponents(string: platformAPIOrigin),
              originComponents.query == nil
        else {
            throw YunleAuthError.invalidConfiguration("Invalid platformAPIOrigin: \(platformAPIOrigin)")
        }

        let filteredScopes = Self.sanitizeStepUpScopes(scopes)
        let needsConsent = requiresConsent ?? {
            switch config.redirect {
            case .customScheme:
                return true
            case .https:
                return false
            }
        }()
        let prompt: [AuthPromptToken] = needsConsent ? [.login, .consent] : [.login]

        let state = try PkceUtils.generateRandomToken(byteCount: 24)
        let nonce = try PkceUtils.generateRandomToken(byteCount: 24)
        let codeVerifier = try PkceUtils.generateRandomToken(byteCount: 32)
        let codeChallenge = try PkceUtils.computeCodeChallenge(codeVerifier)

        var stepUpConfig = config
        stepUpConfig.resource = platformAPIOrigin
        stepUpConfig.scopes = filteredScopes

        let authorizeURL = try OAuthProtocol.buildAuthorizeURL(
            config: stepUpConfig,
            state: state,
            nonce: nonce,
            codeChallenge: codeChallenge,
            prompt: prompt,
            maxAge: maxAge
        )

        return YunlePendingStepUpRequest(
            authorizationURL: authorizeURL,
            redirect: config.redirect,
            state: state,
            nonce: nonce,
            codeVerifier: codeVerifier,
            redirectURI: config.redirect.uriString,
            resource: platformAPIOrigin,
            scopes: filteredScopes,
            maxAge: maxAge
        )
    }

    /// Exchanges a Step-Up callback URL for an ephemeral `YunleStepUpAccessToken` and verifies the re-authenticated account matches `expectedUID`.
    public func completeStepUpAuthorization(
        callbackURL: URL,
        pending: YunlePendingStepUpRequest,
        expectedUID: String
    ) async throws -> YunleStepUpAccessToken {
        let trimmedExpectedUID = expectedUID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedExpectedUID.isEmpty else {
            throw YunleAuthError.invalidConfiguration("expectedUID is required for Step-Up verification")
        }

        let expectedIssuer = try OAuthProtocol.normalizeIssuerURL(
            config.issuerURL,
            allowLocalhostHttp: config.allowLocalhostHttp
        )

        let parsed = OAuthProtocol.parseCallbackURL(
            callbackURL,
            redirect: pending.redirect,
            expectedIssuer: expectedIssuer,
            requireIss: config.requireIss
        )

        let code: String
        switch parsed {
        case .failure(let error, _):
            if case .providerError(let providerCode, _) = error,
               providerCode == "access_denied" {
                throw YunleAccountDeletionError.canceled
            }
            throw error
        case .success(let parsedCode, let parsedState, _):
            guard parsedState == pending.state else {
                throw YunleAuthError.stateMismatch
            }
            code = parsedCode
        }

        let tokens = try await httpClient.exchangeAuthorizationCode(
            code: code,
            redirectURI: pending.redirectURI,
            codeVerifier: pending.codeVerifier,
            resource: pending.resource
        )

        var resolvedUID = tokens.idToken.flatMap { OAuthProtocol.decodeJWTSubject($0) }
            ?? OAuthProtocol.decodeJWTSubject(tokens.accessToken)
        if resolvedUID == nil {
            let userInfo = try await httpClient.fetchUserInfo(accessToken: tokens.accessToken)
            resolvedUID = userInfo.sub
        }
        guard let actualUID = resolvedUID?.trimmingCharacters(in: .whitespacesAndNewlines), !actualUID.isEmpty else {
            throw YunleAccountDeletionError.invalidResponse
        }
        guard actualUID == trimmedExpectedUID else {
            throw YunleAccountDeletionError.accountMismatch(expectedUID: trimmedExpectedUID, actualUID: actualUID)
        }

        let expiresAtMs = nowMs() + max(tokens.expiresIn, 1) * 1000
        return YunleStepUpAccessToken(
            accessToken: tokens.accessToken,
            uid: actualUID,
            expiresAtMs: expiresAtMs,
            scope: tokens.scope,
            idToken: tokens.idToken
        )
    }

    public func fetchAccountSnapshot(accessToken: String) async throws -> YunleAccountSnapshot {
        try await readAccount("me", accessToken: accessToken)
    }

    private func checkUsage(_ token: String, _ uid: String) throws {
        try Task.checkCancellation()
        guard platformAPIOrigin == Self.defaultPlatformAPIOrigin,
              !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !uid.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw YunleAccountDeletionError.invalidResponse
        }
    }

    public func fetchUsageSummary(accessToken: String, expectedUID: String) async throws -> YunleAccountUsageSummary {
        try checkUsage(accessToken, expectedUID)
        let result: YunleAccountUsageSummary = try await readAccount("usage/summary", accessToken: accessToken)
        try Task.checkCancellation()
        let a = result.aiPoints
        guard result.schemaVersion == 1, result.uid == expectedUID, ["todo", "all"].contains(result.business),
              result.period.kind == "month", result.period.timeZone == "Asia/Shanghai",
              result.period.startAt >= 0, result.period.endAt > result.period.startAt,
              a.chargedMicroPoints >= 0, a.refundedMicroPoints >= 0, a.transactionCount >= 0,
              a.netChargedMicroPoints == max(0, a.chargedMicroPoints - a.refundedMicroPoints)
        else { throw YunleAccountDeletionError.invalidResponse }
        return result
    }

    public func listUsageTransactions(accessToken: String, expectedUID: String, cursor: String? = nil, limit: Int = 20) async throws -> YunleUsageTransactionPage {
        try checkUsage(accessToken, expectedUID)
        guard (1...50).contains(limit) else { throw YunleAccountDeletionError.invalidResponse }
        let suffix = cursor.map { "&cursor=" + ($0.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "") } ?? ""
        let page: YunleUsageTransactionPage = try await readAccount("usage/transactions?limit=\(limit)\(suffix)", accessToken: accessToken)
        try Task.checkCancellation()
        guard page.schemaVersion == 1, page.uid == expectedUID, ["todo", "all"].contains(page.business),
              page.items.count <= limit, Set(page.items.map(\.id)).count == page.items.count,
              page.nextCursor.map({ !$0.isEmpty && $0 != cursor && !page.items.isEmpty }) ?? true,
              page.items.allSatisfy({ item in
                  !item.id.isEmpty && item.createdAt >= 0 &&
                  (page.business != "todo" || ["todo", "todo-vision"].contains(item.appId)) &&
                  (item.type == "settle" ? item.chargedMicroPoints > 0 :
                    item.type == "refund" && item.availableDelta > 0 && item.chargedMicroPoints == -item.availableDelta)
              }) else { throw YunleAccountDeletionError.invalidResponse }
        return page
    }

    public func fetchBalances(accessToken: String, expectedUID: String) async throws -> YunleAccountBalances {
        let result: YunleAccountBalances = try await readAccount("balances", accessToken: accessToken)
        guard !expectedUID.isEmpty, result.uid == expectedUID, result.coin >= 0, result.availableMicroPoints >= 0 else {
            throw YunleAccountDeletionError.invalidResponse
        }
        return result
    }

    private func readAccount<T: Decodable>(_ path: String, accessToken: String) async throws -> T {
        guard OAuthProtocol.isSecureAuthURL(platformAPIOrigin, allowLocalhostHttp: config.allowLocalhostHttp),
              let url = URL(string: "\(platformAPIOrigin)/v1/account/\(path)")
        else {
            throw YunleAuthError.invalidConfiguration("Invalid platformAPIOrigin: \(platformAPIOrigin)")
        }

        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpMethod = "GET"
        request.timeoutInterval = 15
        request.setValue("Bearer \(accessToken.trimmingCharacters(in: .whitespacesAndNewlines))", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        let (data, response) = try await transport(request)
        guard let http = response as? HTTPURLResponse else {
            throw YunleAccountDeletionError.invalidResponse
        }

        if (200..<300).contains(http.statusCode) {
            do {
                return try JSONDecoder().decode(T.self, from: data)
            } catch {
                throw YunleAccountDeletionError.invalidResponse
            }
        }

        let errorJSON = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let code = (errorJSON?["code"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let message = (errorJSON?["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "HTTP \(http.statusCode)"
        throw YunleAccountDeletionError.httpError(status: http.statusCode, code: code, message: message)
    }

    public func fetchDeletionStatus(accessToken: String) async throws -> YunleAccountDeletionStatus {
        try await sendDeletionRequest(method: "GET", accessToken: accessToken, body: nil)
    }

    public func fetchDeletionStatus(stepUpToken: YunleStepUpAccessToken) async throws -> YunleAccountDeletionStatus {
        try await fetchDeletionStatus(accessToken: stepUpToken.accessToken)
    }

    public func requestAccountDeletion(stepUpToken: YunleStepUpAccessToken) async throws -> YunleAccountDeletionStatus {
        try await sendDeletionRequest(method: "POST", accessToken: stepUpToken.accessToken, body: Data("{}".utf8))
    }

    public func cancelAccountDeletion(accessToken: String) async throws -> YunleAccountDeletionStatus {
        try await sendDeletionRequest(method: "DELETE", accessToken: accessToken, body: nil)
    }

    public func cancelAccountDeletion(stepUpToken: YunleStepUpAccessToken) async throws -> YunleAccountDeletionStatus {
        try await cancelAccountDeletion(accessToken: stepUpToken.accessToken)
    }

    private func sendDeletionRequest(
        method: String,
        accessToken: String,
        body: Data?
    ) async throws -> YunleAccountDeletionStatus {
        guard OAuthProtocol.isSecureAuthURL(platformAPIOrigin, allowLocalhostHttp: config.allowLocalhostHttp),
              let url = URL(string: "\(platformAPIOrigin)/v1/account/deletion")
        else {
            throw YunleAuthError.invalidConfiguration("Invalid platformAPIOrigin: \(platformAPIOrigin)")
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 15
        request.setValue("Bearer \(accessToken.trimmingCharacters(in: .whitespacesAndNewlines))", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }

        let (data, response) = try await transport(request)
        guard let http = response as? HTTPURLResponse else {
            throw YunleAccountDeletionError.invalidResponse
        }

        if (200..<300).contains(http.statusCode) {
            do {
                return try JSONDecoder().decode(YunleAccountDeletionStatus.self, from: data)
            } catch {
                throw YunleAccountDeletionError.invalidResponse
            }
        }

        let errorJSON = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let code = (errorJSON?["code"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let message = (errorJSON?["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "HTTP \(http.statusCode)"

        if http.statusCode == 401 {
            let wwwAuth = http.value(forHTTPHeaderField: "WWW-Authenticate") ?? ""
            if let challenge = OAuthProtocol.parseWWWAuthenticateStepUp(wwwAuth) {
                throw YunleAccountDeletionError.stepUpRequired(maxAge: challenge.maxAge, scope: challenge.scope)
            }
            if code == "step_up_required" {
                let maxAge = (errorJSON?["maxAge"] as? Int) ?? Self.defaultStepUpMaxAgeSeconds
                let scope = errorJSON?["scope"] as? String
                throw YunleAccountDeletionError.stepUpRequired(maxAge: maxAge, scope: scope)
            }
        }

        if http.statusCode == 403 && code == "synthetic_action_forbidden" {
            throw YunleAccountDeletionError.syntheticAccountForbidden(message)
        }

        throw YunleAccountDeletionError.httpError(status: http.statusCode, code: code, message: message)
    }

    private static func sanitizeStepUpScopes(_ scopes: [String]) -> [String] {
        var seen: Set<String> = []
        var result: [String] = []
        for raw in scopes {
            for token in raw.split(whereSeparator: \.isWhitespace).map(String.init)
                where !token.isEmpty && token != "offline_access"
            {
                if seen.insert(token).inserted {
                    result.append(token)
                }
            }
        }
        return result.isEmpty ? defaultStepUpScopes : result
    }
}
