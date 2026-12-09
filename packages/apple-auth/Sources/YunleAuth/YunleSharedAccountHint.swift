import Foundation
import Security

/// Non-sensitive summary of the active YunleFun account shared across same-team apps
/// to offer a one-tap continuation prompt before triggering interactive OAuth login.
/// Never stores tokens, refresh credentials, or secrets.
public struct YunleSharedAccountHint: Codable, Equatable, Sendable {
    public let uid: String
    public let displayName: String
    public let avatarURL: String?
    public let sourceApp: String
    public let updatedAtMs: Int64

    public init(
        uid: String,
        displayName: String,
        avatarURL: String? = nil,
        sourceApp: String,
        updatedAtMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) {
        self.uid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        self.displayName = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedAvatar = avatarURL?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.avatarURL = (normalizedAvatar?.isEmpty == false) ? normalizedAvatar : nil
        self.sourceApp = sourceApp.trimmingCharacters(in: .whitespacesAndNewlines)
        self.updatedAtMs = updatedAtMs
    }

    public init?(
        userInfo: AuthUserInfo,
        sourceApp: String,
        updatedAtMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) {
        let uid = userInfo.sub.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedSource = sourceApp.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !uid.isEmpty, !normalizedSource.isEmpty else {
            return nil
        }

        let resolvedName = [
            userInfo.displayName,
            userInfo.email,
            userInfo.phoneNumber,
        ]
        .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
        .first(where: { !$0.isEmpty }) ?? "云乐坊用户"

        self.init(
            uid: uid,
            displayName: resolvedName,
            avatarURL: userInfo.avatarURL,
            sourceApp: normalizedSource,
            updatedAtMs: updatedAtMs
        )
    }

    public static func from(
        snapshot: AuthSnapshot,
        sourceApp: String,
        updatedAtMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> YunleSharedAccountHint? {
        guard snapshot.status == .authenticated,
              let uid = snapshot.uid?.trimmingCharacters(in: .whitespacesAndNewlines),
              !uid.isEmpty
        else {
            return nil
        }
        let normalizedSource = sourceApp.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedSource.isEmpty else {
            return nil
        }
        let trimmedName = snapshot.displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedName = (trimmedName?.isEmpty == false) ? trimmedName! : "云乐坊用户"
        return YunleSharedAccountHint(
            uid: uid,
            displayName: resolvedName,
            avatarURL: snapshot.avatarURL,
            sourceApp: normalizedSource,
            updatedAtMs: updatedAtMs
        )
    }
}

public enum YunleSharedAccountHintDefaults {
    public static let accessGroupSuffix = "fun.yunle.shared.account-hint"
    public static let service = "fun.yunle.shared.account-hint"
    public static let account = "current-hint"
}

public protocol YunleSharedAccountHintStorage: Sendable {
    func readHint() -> YunleSharedAccountHint?
    func writeHint(_ hint: YunleSharedAccountHint?)
}

public final class InMemorySharedAccountHintStorage: YunleSharedAccountHintStorage, @unchecked Sendable {
    private let lock = NSLock()
    private var hint: YunleSharedAccountHint?

    public init(initialHint: YunleSharedAccountHint? = nil) {
        self.hint = initialHint
    }

    public func readHint() -> YunleSharedAccountHint? {
        lock.withLock { hint }
    }

    public func writeHint(_ hint: YunleSharedAccountHint?) {
        lock.withLock {
            self.hint = hint
        }
    }
}

public final class KeychainSharedAccountHintStore: YunleSharedAccountHintStorage, @unchecked Sendable {
    private let accessGroupSuffix: String
    private let service: String
    private let account: String
    private let explicitAccessGroup: String?
    private let useDataProtectionKeychain: Bool

    private let lock = NSLock()
    private var didResolveAccessGroup = false
    private var cachedAccessGroup: String?

    public init(
        accessGroupSuffix: String = YunleSharedAccountHintDefaults.accessGroupSuffix,
        service: String = YunleSharedAccountHintDefaults.service,
        account: String = YunleSharedAccountHintDefaults.account,
        accessGroup: String? = nil,
        useDataProtectionKeychain: Bool = true
    ) {
        self.accessGroupSuffix = accessGroupSuffix
        self.service = service
        self.account = account
        self.explicitAccessGroup = accessGroup
        self.useDataProtectionKeychain = useDataProtectionKeychain
    }

    public func readHint() -> YunleSharedAccountHint? {
        guard let group = resolvedAccessGroup() else {
            return nil
        }

        var query = baseQuery(accessGroup: group)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else {
            return nil
        }

        return try? JSONDecoder().decode(YunleSharedAccountHint.self, from: data)
    }

    public func writeHint(_ hint: YunleSharedAccountHint?) {
        guard let group = resolvedAccessGroup() else {
            return
        }

        let query = baseQuery(accessGroup: group)
        guard let hint else {
            _ = SecItemDelete(query as CFDictionary)
            return
        }

        guard let data = try? JSONEncoder().encode(hint) else {
            return
        }

        let updateFields: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, updateFields as CFDictionary)
        if updateStatus == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            _ = SecItemAdd(addQuery as CFDictionary, nil)
        }
    }

    /// Resolves `<TEAMID>.fun.yunle.shared.account-hint` from the app's own default Keychain
    /// access group so apps never hardcode Team IDs. Returns nil when unentitled.
    private func resolvedAccessGroup() -> String? {
        lock.withLock {
            if didResolveAccessGroup {
                return cachedAccessGroup
            }
            didResolveAccessGroup = true

            if let explicitAccessGroup, !explicitAccessGroup.isEmpty {
                cachedAccessGroup = explicitAccessGroup
                return cachedAccessGroup
            }

            guard let prefix = Self.probeTeamPrefix(useDataProtectionKeychain: useDataProtectionKeychain) else {
                cachedAccessGroup = nil
                return nil
            }

            let candidate = "\(prefix)\(accessGroupSuffix)"
            guard Self.canAccessGroup(
                candidate,
                service: service,
                useDataProtectionKeychain: useDataProtectionKeychain
            ) else {
                cachedAccessGroup = nil
                return nil
            }

            cachedAccessGroup = candidate
            return cachedAccessGroup
        }
    }

    private func baseQuery(accessGroup: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: accessGroup,
            kSecAttrSynchronizable as String: false,
        ]
        #if os(macOS)
        if useDataProtectionKeychain {
            query[kSecUseDataProtectionKeychain as String] = true
        }
        #endif
        return query
    }

    private static func probeTeamPrefix(useDataProtectionKeychain: Bool) -> String? {
        let probeService = "fun.yunle.shared.team-prefix-probe"
        let probeAccount = "probe"

        var baseProbe: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: probeService,
            kSecAttrAccount as String: probeAccount,
            kSecAttrSynchronizable as String: false,
        ]
        #if os(macOS)
        if useDataProtectionKeychain {
            baseProbe[kSecUseDataProtectionKeychain as String] = true
        }
        #endif

        _ = SecItemDelete(baseProbe as CFDictionary)

        var addQuery = baseProbe
        addQuery[kSecValueData as String] = Data([0x01])
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        addQuery[kSecReturnAttributes as String] = true

        var result: CFTypeRef?
        let addStatus = SecItemAdd(addQuery as CFDictionary, &result)
        _ = SecItemDelete(baseProbe as CFDictionary)

        guard addStatus == errSecSuccess,
              let attrs = result as? [String: Any],
              let defaultGroup = attrs[kSecAttrAccessGroup as String] as? String
        else {
            return nil
        }

        return extractTeamPrefix(
            fromDefaultAccessGroup: defaultGroup,
            bundleIdentifier: Bundle.main.bundleIdentifier
        )
    }

    static func extractTeamPrefix(fromDefaultAccessGroup defaultGroup: String, bundleIdentifier: String?) -> String? {
        let trimmed = defaultGroup.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return nil
        }

        if let bundleIdentifier, !bundleIdentifier.isEmpty {
            if trimmed == bundleIdentifier {
                return ""
            }
            let suffix = ".\(bundleIdentifier)"
            if trimmed.hasSuffix(suffix) {
                return String(trimmed.dropLast(bundleIdentifier.count))
            }
        }

        if let dotIndex = trimmed.firstIndex(of: ".") {
            let prefixToken = trimmed[..<dotIndex]
            if prefixToken.count == 10, prefixToken.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) {
                return String(trimmed[...dotIndex])
            }
        }

        return nil
    }

    private static func canAccessGroup(
        _ group: String,
        service: String,
        useDataProtectionKeychain: Bool
    ) -> Bool {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: YunleSharedAccountHintDefaults.account,
            kSecAttrAccessGroup as String: group,
            kSecAttrSynchronizable as String: false,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        #if os(macOS)
        if useDataProtectionKeychain {
            query[kSecUseDataProtectionKeychain as String] = true
        }
        #endif

        let status = SecItemCopyMatching(query as CFDictionary, nil)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
