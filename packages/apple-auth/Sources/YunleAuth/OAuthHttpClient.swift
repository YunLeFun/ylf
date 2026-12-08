import Foundation

public typealias AuthHttpTransport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public enum SharedAuthHttpSession {
    public static let ephemeral: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 30
        return URLSession(configuration: config, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }()
}

public final class OAuthHttpClient: Sendable {
    public let config: YunleAuthConfig
    private let transport: AuthHttpTransport

    public init(config: YunleAuthConfig, transport: AuthHttpTransport? = nil) {
        self.config = config
        self.transport = transport ?? { request in
            try await SharedAuthHttpSession.ephemeral.data(for: request)
        }
    }

    public func exchangeAuthorizationCode(
        code: String,
        redirectURI: String,
        codeVerifier: String,
        resource: String? = nil
    ) async throws -> AuthTokenResponse {
        let resolvedResource = (resource ?? config.resource).trimmingCharacters(in: .whitespacesAndNewlines)
        return try await postTokenForm([
            ("grant_type", "authorization_code"),
            ("client_id", config.clientID.trimmingCharacters(in: .whitespacesAndNewlines)),
            ("resource", resolvedResource),
            ("redirect_uri", redirectURI),
            ("code", code),
            ("code_verifier", codeVerifier),
        ])
    }

    public func refreshAccessToken(refreshToken: String) async throws -> AuthTokenResponse {
        try await postTokenForm([
            ("grant_type", "refresh_token"),
            ("client_id", config.clientID.trimmingCharacters(in: .whitespacesAndNewlines)),
            ("resource", config.resource.trimmingCharacters(in: .whitespacesAndNewlines)),
            ("refresh_token", refreshToken),
        ])
    }

    public func fetchUserInfo(accessToken: String) async throws -> AuthUserInfo {
        let endpoints = try OAuthProtocol.resolveEndpoints(config: config)
        var request = URLRequest(url: endpoints.userInfoEndpoint)
        request.httpMethod = "GET"
        request.timeoutInterval = 10
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        let (data, response) = try await transport(request)
        guard let http = response as? HTTPURLResponse else {
            throw YunleAuthError.tokenRequestFailed(status: 502, code: "invalid_response", message: "认证服务响应格式无效")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw YunleAuthError.tokenRequestFailed(
                status: http.statusCode,
                code: "userinfo_failed",
                message: "获取账号资料失败（HTTP \(http.statusCode)）"
            )
        }
        return try OAuthProtocol.parseUserInfo(data: data, allowLocalhostHttp: config.allowLocalhostHttp)
    }

    /// Best-effort RFC 7009 token revocation when `revocationEndpoint` is configured.
    public func revokeToken(token: String, tokenTypeHint: String = "refresh_token") async throws {
        let endpoints = try OAuthProtocol.resolveEndpoints(config: config)
        guard let revocationEndpoint = endpoints.revocationEndpoint else {
            return
        }
        var request = URLRequest(url: revocationEndpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 10
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(OAuthProtocol.encodeFormPairs([
            ("token", token),
            ("token_type_hint", tokenTypeHint),
            ("client_id", config.clientID.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]).utf8)

        let (_, response) = try await transport(request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 502
            throw YunleAuthError.tokenRequestFailed(status: status, code: "revocation_failed", message: "注销令牌失败（HTTP \(status)）")
        }
    }

    private func postTokenForm(_ params: [(String, String)]) async throws -> AuthTokenResponse {
        let endpoints = try OAuthProtocol.resolveEndpoints(config: config)
        var request = URLRequest(url: endpoints.tokenEndpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(OAuthProtocol.encodeFormPairs(params).utf8)

        let (data, response) = try await transport(request)
        guard let http = response as? HTTPURLResponse else {
            throw YunleAuthError.tokenRequestFailed(status: 502, code: "invalid_response", message: "认证服务响应格式无效")
        }

        if !(200..<300).contains(http.statusCode) {
            var code = "token_request_failed"
            var desc = "HTTP \(http.statusCode)"
            if let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let err = dict["error"] as? String, !err.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    code = err.trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if let errDesc = dict["error_description"] as? String, !errDesc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    desc = errDesc.trimmingCharacters(in: .whitespacesAndNewlines)
                }
            }
            throw YunleAuthError.tokenRequestFailed(status: http.statusCode, code: code, message: desc)
        }

        guard let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw YunleAuthError.tokenRequestFailed(
                status: 502,
                code: "invalid_token_response",
                message: "认证服务返回了无效的令牌响应"
            )
        }

        let accessToken = (dict["access_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let refreshRaw = (dict["refresh_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let refreshToken = (refreshRaw?.isEmpty == false) ? refreshRaw : nil
        let tokenType = (dict["token_type"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "Bearer"
        let expiresIn = (dict["expires_in"] as? NSNumber)?.int64Value ?? 300
        let idToken = (dict["id_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let scope = (dict["scope"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)

        guard !accessToken.isEmpty, expiresIn > 0 else {
            throw YunleAuthError.tokenRequestFailed(
                status: 502,
                code: "invalid_token_response",
                message: "认证服务返回了无效的令牌响应"
            )
        }

        return AuthTokenResponse(
            accessToken: accessToken,
            refreshToken: refreshToken,
            tokenType: tokenType.isEmpty ? "Bearer" : tokenType,
            expiresIn: expiresIn,
            idToken: (idToken?.isEmpty == false) ? idToken : nil,
            scope: (scope?.isEmpty == false) ? scope : nil
        )
    }
}
