// YunLeFun/ylf · apple-auth · YunleNativeContinuation v1
import Foundation
import Security

/// A single-use Life → Todo handoff, independent of account hints and app tokens.
@MainActor
public enum YunleNativeContinuation {
    private static var query: [String: Any]? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "YunleContinuationGroup") as? String,
              group.hasSuffix(".fun.yunle.shared.continuation"), !group.contains("$") else { return nil }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccessGroup as String: group,
            kSecAttrService as String: "fun.yunle.auth.continuation.v1",
            kSecAttrAccount as String: "life-ios.todo-ios",
            kSecAttrSynchronizable as String: false
        ]
    }

    private struct Grant: Codable {
        let uid: String
        let ticket: String
        let expires: Date
    }

    public static func clear() {
        if let query { SecItemDelete(query as CFDictionary) }
    }

    @discardableResult
    public static func publish(uid: String, ticket: String?) -> Bool {
        guard var attributes = query else { return false }
        clear()
        guard !uid.isEmpty, let ticket, ticket.utf8.count == 43,
              let data = try? JSONEncoder().encode(Grant(uid: uid, ticket: ticket, expires: Date().addingTimeInterval(86400)))
        else { return false }
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }

    private static func read(uid: String) -> Grant? {
        guard var lookup = query else { return nil }
        lookup[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data, let grant = try? JSONDecoder().decode(Grant.self, from: data),
              grant.uid == uid, grant.expires > Date() else { return nil }
        return grant
    }

    public static func available(uid: String) -> Bool { read(uid: uid) != nil }

    public static func redeem(uid: String, authorizationURL: URL) async throws -> URL {
        guard let grant = read(uid: uid) else { throw URLError(.userAuthenticationRequired) }
        let request = try makeRequest(uid: uid, ticket: grant.ticket, url: authorizationURL)
        let (data, response) = try await SharedAuthHttpSession.ephemeral.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 401 || http.statusCode == 200 {
            guard read(uid: uid)?.ticket == grant.ticket else { throw CancellationError() }
            clear()
        }
        guard http.statusCode == 200,
              let raw = try JSONDecoder().decode([String: String].self, from: data)["url"],
              let callback = URL(string: raw) else { throw URLError(.userAuthenticationRequired) }
        // The host must pass this directly to its PKCE callback parser, never open it.
        return callback
    }

    static func makeRequest(uid: String, ticket: String, url: URL) throws -> URLRequest {
        let issuer = "https://auth.yunle.fun/api/auth"
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let fields = parts.queryItems else { throw URLError(.badURL) }
        parts.query = nil
        func single(_ name: String) -> String? {
            let values = fields.filter { $0.name == name }
            return values.count == 1 ? values.first?.value : nil
        }
        guard parts.string == issuer + "/oauth2/authorize",
              single("client_id") == "todo-ios", single("prompt") == "consent",
              single("resource") == "https://todo-api.yunle.fun",
              single("redirect_uri") == "fun.yunle.todo:/oauth/callback",
              single("code_challenge_method") == "S256",
              single("scope") == "openid profile offline_access todos:read todos:write",
              let state = single("state"), let nonce = single("nonce"),
              let challenge = single("code_challenge") else { throw URLError(.badURL) }
        var request = URLRequest(url: URL(string: issuer + "/native/continue")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["ticket": ticket, "uid": uid, "state": state,
                                                    "nonce": nonce, "challenge": challenge])
        return request
    }
}
