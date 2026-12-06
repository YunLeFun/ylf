import Foundation

public final class InMemoryAuthStorage: AuthSessionStorage, @unchecked Sendable {
    private let flowTTLMs: Int64
    private let nowMs: @Sendable () -> Int64
    private let lock = NSLock()
    private var sessions: [String: PersistedAuthSession] = [:]
    private var pendingFlows: [String: PendingAuthFlow] = [:]

    public var readError: Error?
    public var writeError: Error?
    public var consumeError: Error?

    public init(
        flowTTLMs: Int64 = AuthStorageDefaults.flowTTLMs,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.flowTTLMs = flowTTLMs
        self.nowMs = nowMs
    }

    public func readSession(namespace: String) throws -> PersistedAuthSession? {
        lock.lock()
        defer { lock.unlock() }
        if let readError { throw readError }
        return sessions[namespace]
    }

    public func writeSession(_ session: PersistedAuthSession?, namespace: String) throws {
        lock.lock()
        defer { lock.unlock() }
        if let writeError { throw writeError }
        if let session {
            sessions[namespace] = session
        } else {
            sessions.removeValue(forKey: namespace)
        }
    }

    public func writePendingFlow(_ flow: PendingAuthFlow, namespace: String) throws {
        lock.lock()
        defer { lock.unlock() }
        if let writeError { throw writeError }
        pendingFlows[namespace] = flow
    }

    public func consumePendingFlow(state: String, namespace: String) throws -> PendingAuthFlow? {
        lock.lock()
        defer { lock.unlock() }
        if let readError { throw readError }
        guard let flow = pendingFlows[namespace] else {
            return nil
        }
        let ageMs = nowMs() - flow.createdAtMs
        if ageMs < 0 || ageMs > flowTTLMs {
            pendingFlows.removeValue(forKey: namespace)
            return nil
        }
        guard flow.state == state else {
            return nil
        }
        if let consumeError { throw consumeError }
        pendingFlows.removeValue(forKey: namespace)
        return flow
    }

    public func clearPendingFlow(namespace: String, attemptID: UUID? = nil) throws {
        lock.lock()
        defer { lock.unlock() }
        if let writeError { throw writeError }
        if let attemptID {
            if pendingFlows[namespace]?.attemptID == attemptID {
                pendingFlows.removeValue(forKey: namespace)
            }
        } else {
            pendingFlows.removeValue(forKey: namespace)
        }
    }
}
