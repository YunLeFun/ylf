// YunLeFun/ylf · apple-auth · YunleNativeContinuation v1
import Foundation
import Security

/// A single-use native handoff (`life-ios` / `apps-native` → `todo-ios` / `bot-ios`), independent of account hints and app tokens.
@MainActor
public enum YunleNativeContinuation {
    public enum Source: String, CaseIterable, Sendable {
        case appsNative = "apps-native"
        case lifeIOS = "life-ios"
    }

    public enum Target: String, CaseIterable, Sendable {
        case todoIOS = "todo-ios"
        case botIOS = "bot-ios"

        var resource: String {
            switch self {
            case .todoIOS: return "https://todo-api.yunle.fun"
            case .botIOS: return "https://bot-api.yunle.fun"
            }
        }

        var redirectURI: String {
            switch self {
            case .todoIOS: return "fun.yunle.todo:/oauth/callback"
            case .botIOS: return "fun.yunle.bot:/oauth/callback"
            }
        }

        var scope: String {
            switch self {
            case .todoIOS: return "openid profile offline_access todos:read todos:write"
            case .botIOS: return "openid profile offline_access bot:read bot:write"
            }
        }
    }

    private static func query(source: Source, target: Target) -> [String: Any]? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "YunleContinuationGroup") as? String,
              group.hasSuffix(".fun.yunle.shared.continuation"), !group.contains("$") else { return nil }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccessGroup as String: group,
            kSecAttrService as String: "fun.yunle.auth.continuation.v1",
            kSecAttrAccount as String: "\(source.rawValue).\(target.rawValue)",
            kSecAttrSynchronizable as String: false,
        ]
    }

    private struct Grant: Codable {
        let uid: String
        let ticket: String
        let expires: Date
    }

    public static func clear(source: Source? = nil, target: Target? = nil) {
        let sources = source.map { [$0] } ?? Source.allCases
        let targets = target.map { [$0] } ?? Target.allCases
        for itemSource in sources {
            for itemTarget in targets {
                if let q = query(source: itemSource, target: itemTarget) {
                    SecItemDelete(q as CFDictionary)
                }
            }
        }
    }

    @discardableResult
    public static func publish(
        uid: String,
        ticket: String?,
        source: Source = .lifeIOS,
        target: Target = .todoIOS
    ) -> Bool {
        guard var attributes = query(source: source, target: target) else { return false }
        clear(source: source, target: target)
        guard !uid.isEmpty, let ticket, ticket.utf8.count == 43,
              let data = try? JSONEncoder().encode(Grant(uid: uid, ticket: ticket, expires: Date().addingTimeInterval(86400)))
        else { return false }
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }

    private static func read(uid: String, source: Source, target: Target) -> Grant? {
        guard var lookup = query(source: source, target: target) else { return nil }
        lookup[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data, let grant = try? JSONDecoder().decode(Grant.self, from: data),
              grant.uid == uid, grant.expires > Date() else { return nil }
        return grant
    }

    private static func firstAvailable(uid: String, target: Target) -> (source: Source, grant: Grant)? {
        for source in Source.allCases {
            if let grant = read(uid: uid, source: source, target: target) {
                return (source, grant)
            }
        }
        return nil
    }

    public static func available(uid: String, target: Target = .todoIOS) -> Bool {
        firstAvailable(uid: uid, target: target) != nil
    }

    public static func redeem(
        uid: String,
        authorizationURL: URL,
        target: Target = .todoIOS
    ) async throws -> URL {
        guard let matched = firstAvailable(uid: uid, target: target) else {
            throw URLError(.userAuthenticationRequired)
        }
        let request = try makeRequest(
            uid: uid,
            ticket: matched.grant.ticket,
            url: authorizationURL,
            target: target
        )
        let (data, response) = try await SharedAuthHttpSession.ephemeral.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 401 || http.statusCode == 200 {
            guard read(uid: uid, source: matched.source, target: target)?.ticket == matched.grant.ticket else {
                throw CancellationError()
            }
            clear(source: matched.source, target: target)
        }
        guard http.statusCode == 200,
              let raw = try JSONDecoder().decode([String: String].self, from: data)["url"],
              let callback = URL(string: raw) else { throw URLError(.userAuthenticationRequired) }
        // The host must pass this directly to its PKCE callback parser, never open it.
        return callback
    }

    static func makeRequest(
        uid: String,
        ticket: String,
        url: URL,
        target: Target = .todoIOS
    ) throws -> URLRequest {
        let issuer = "https://auth.yunle.fun/api/auth"
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let fields = parts.queryItems else { throw URLError(.badURL) }
        parts.query = nil
        func single(_ name: String) -> String? {
            let values = fields.filter { $0.name == name }
            return values.count == 1 ? values.first?.value : nil
        }
        guard parts.string == issuer + "/oauth2/authorize",
              single("client_id") == target.rawValue, single("prompt") == "consent",
              single("resource") == target.resource,
              single("redirect_uri") == target.redirectURI,
              single("code_challenge_method") == "S256",
              single("scope") == target.scope,
              let state = single("state"), let nonce = single("nonce"),
              let challenge = single("code_challenge") else { throw URLError(.badURL) }
        var body: [String: String] = [
            "ticket": ticket,
            "uid": uid,
            "state": state,
            "nonce": nonce,
            "challenge": challenge,
        ]
        if target != .todoIOS {
            body["target"] = target.rawValue
        }
        var request = URLRequest(url: URL(string: issuer + "/native/continue")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }
}
