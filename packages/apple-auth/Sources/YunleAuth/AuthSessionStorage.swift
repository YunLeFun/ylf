import Foundation

public protocol AuthSessionStorage: Sendable {
    func readSession(namespace: String) throws -> PersistedAuthSession?
    func writeSession(_ session: PersistedAuthSession?, namespace: String) throws
    func writePendingFlow(_ flow: PendingAuthFlow, namespace: String) throws
    func consumePendingFlow(state: String, namespace: String) throws -> PendingAuthFlow?
    func clearPendingFlow(namespace: String, attemptID: UUID?) throws
}

public enum AuthStorageDefaults {
    public static let flowTTLMs: Int64 = 15 * 60 * 1000
}
