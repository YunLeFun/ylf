import Foundation
import Security

public final class KeychainAuthStorage: AuthSessionStorage, @unchecked Sendable {
    private let service: String
    private let accessGroup: String?
    private let useDataProtectionKeychain: Bool
    private let flowTTLMs: Int64
    private let nowMs: @Sendable () -> Int64
    private let lock = NSLock()

    public init(
        service: String = Bundle.main.bundleIdentifier ?? "fun.yunle.auth",
        accessGroup: String? = nil,
        useDataProtectionKeychain: Bool = false,
        flowTTLMs: Int64 = AuthStorageDefaults.flowTTLMs,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.service = service
        self.accessGroup = accessGroup
        self.useDataProtectionKeychain = useDataProtectionKeychain
        self.flowTTLMs = flowTTLMs
        self.nowMs = nowMs
    }

    public func readSession(namespace: String) throws -> PersistedAuthSession? {
        lock.lock()
        defer { lock.unlock() }
        guard let data = try readKeychainData(account: sessionAccount(namespace: namespace)) else {
            return nil
        }
        do {
            return try JSONDecoder().decode(PersistedAuthSession.self, from: data)
        } catch {
            throw YunleAuthError.storageCorrupted("本地登录凭据已损坏，请重新登录")
        }
    }

    public func writeSession(_ session: PersistedAuthSession?, namespace: String) throws {
        lock.lock()
        defer { lock.unlock() }
        let account = sessionAccount(namespace: namespace)
        if let session {
            let data = try JSONEncoder().encode(session)
            try saveKeychainData(data, account: account)
        } else {
            try deleteKeychainItem(account: account)
        }
    }

    public func writePendingFlow(_ flow: PendingAuthFlow, namespace: String) throws {
        lock.lock()
        defer { lock.unlock() }
        let data = try JSONEncoder().encode(flow)
        try saveKeychainData(data, account: pendingAccount(namespace: namespace))
    }

    public func consumePendingFlow(state: String, namespace: String) throws -> PendingAuthFlow? {
        lock.lock()
        defer { lock.unlock() }
        let account = pendingAccount(namespace: namespace)
        guard let data = try readKeychainData(account: account) else {
            return nil
        }
        guard let flow = try? JSONDecoder().decode(PendingAuthFlow.self, from: data) else {
            try? deleteKeychainItem(account: account)
            return nil
        }
        let ageMs = nowMs() - flow.createdAtMs
        if ageMs < 0 || ageMs > flowTTLMs {
            try deleteKeychainItem(account: account)
            return nil
        }
        guard flow.state == state else {
            // Preserve newer active flow so a stale delayed callback cannot cancel it.
            return nil
        }
        try deleteKeychainItem(account: account)
        return flow
    }

    public func clearPendingFlow(namespace: String, attemptID: UUID? = nil) throws {
        lock.lock()
        defer { lock.unlock() }
        let account = pendingAccount(namespace: namespace)
        if let attemptID {
            guard let data = try readKeychainData(account: account) else { return }
            if let existing = try? JSONDecoder().decode(PendingAuthFlow.self, from: data),
               existing.attemptID != attemptID
            {
                return
            }
        }
        try deleteKeychainItem(account: account)
    }

    private func sessionAccount(namespace: String) -> String {
        "yunle.auth.\(sanitizeNamespace(namespace)).session.v1"
    }

    private func pendingAccount(namespace: String) -> String {
        "yunle.auth.\(sanitizeNamespace(namespace)).pending.v1"
    }

    private func sanitizeNamespace(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "default" }
        var out = ""
        for byte in Data(trimmed.utf8) {
            let scalar = UnicodeScalar(byte)
            let isSafe = (byte >= 0x30 && byte <= 0x39)
                || (byte >= 0x41 && byte <= 0x5A)
                || (byte >= 0x61 && byte <= 0x7A)
                || scalar == "."
                || scalar == "-"
            if isSafe {
                out.append(Character(scalar))
            } else if scalar == "_" {
                out.append("__")
            } else {
                out.append(String(format: "_%02x_", byte))
            }
        }
        return out
    }

    private func baseQuery(account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
        if let accessGroup, !accessGroup.isEmpty {
            query[kSecAttrAccessGroup as String] = accessGroup
        }
        #if os(macOS)
        if useDataProtectionKeychain {
            query[kSecUseDataProtectionKeychain as String] = true
        }
        #endif
        return query
    }

    private func readKeychainData(account: String) throws -> Data? {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess else {
            throw YunleAuthError.storageUnavailable("安全凭据读取失败（OSStatus \(status)）")
        }
        guard let data = result as? Data else {
            throw YunleAuthError.storageCorrupted("安全凭据数据格式无效")
        }
        return data
    }

    private func saveKeychainData(_ data: Data, account: String) throws {
        let query = baseQuery(account: account)
        let updateFields: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, updateFields as CFDictionary)
        if status == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw YunleAuthError.storageUnavailable("安全凭据写入失败（OSStatus \(addStatus)）")
            }
            return
        }
        guard status == errSecSuccess else {
            throw YunleAuthError.storageUnavailable("安全凭据更新失败（OSStatus \(status)）")
        }
    }

    private func deleteKeychainItem(account: String) throws {
        let status = SecItemDelete(baseQuery(account: account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw YunleAuthError.storageUnavailable("安全凭据清理失败（OSStatus \(status)）")
        }
    }
}
