import Foundation

/// Only registered event codes, never free-form log messages.
public struct FeedbackDiagnostics: Encodable, Equatable, Sendable {
    public struct Event: Encodable, Equatable, Sendable {
        public let code: String
        public let time: Int64
        public let requestId: String?
        public let status: Int?
        public init(code: String, time: Int64, requestId: String? = nil, status: Int? = nil) {
            self.code = code
            self.time = time
            self.requestId = requestId
            self.status = status
        }
    }

    public let schema = 1
    public let version: String
    public let build: String
    public let events: [Event]

    /// Freeze before review. Time is in milliseconds since the Unix epoch.
    public init?(version: String, build: String, events: [Event], allowed: Set<String>, now: Date = Date()) {
        let end = Int64(now.timeIntervalSince1970 * 1000)
        func matches(_ value: String, _ pattern: String) -> Bool {
            value.range(of: pattern, options: .regularExpression) != nil
        }
        guard [version, build].allSatisfy({ matches($0, #"^[0-9]+(?:\.[0-9]+){0,4}\z"#) && $0.utf8.count <= 32 }) else { return nil }
        self.version = version
        self.build = build
        var recent: [Event] = []
        for event in events.sorted(by: { $0.time < $1.time }) where
            (end - 900_000...end).contains(event.time) && allowed.contains(event.code)
            && matches(event.code, #"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,5}\z"#) && event.code.utf8.count <= 64 {
            if event.code == "network.request.failed" {
                guard let id = event.requestId, id.utf8.count == 36, UUID(uuidString: id) != nil,
                      let status = event.status, (400...599).contains(status) else { continue }
                if recent.lazy.filter({ $0.requestId != nil }).count >= 4,
                   let index = recent.firstIndex(where: { $0.requestId != nil }) {
                    recent.remove(at: index)
                }
            } else if event.requestId != nil || event.status != nil {
                continue
            } else if let last = recent.last, last.code == event.code, event.time - last.time < 10_000 {
                recent.removeLast()
            }
            recent.append(event)
        }
        guard !recent.isEmpty else { return nil }
        self.events = Array(recent.suffix(64))
    }
}

/// Memory only. Scope is local and never encoded in the attachment.
public final class FeedbackFailures: @unchecked Sendable {
    private let lock = NSLock()
    private let host: String
    private var entries: [(String, FeedbackDiagnostics.Event)] = []

    public init(host: String) { self.host = host }

    public func record(_ response: HTTPURLResponse, scope: String, now: Date = Date()) {
        guard !scope.isEmpty, response.url?.scheme == "https", response.url?.host == host,
              (400...599).contains(response.statusCode),
              let id = response.value(forHTTPHeaderField: "X-Request-Id"),
              id.utf8.count == 36, UUID(uuidString: id) != nil else { return }
        let event = FeedbackDiagnostics.Event(code: "network.request.failed",
            time: Int64(now.timeIntervalSince1970 * 1000), requestId: id, status: response.statusCode)
        lock.lock()
        defer { lock.unlock() }
        entries.append((scope, event))
        if entries.count > 4 { entries.removeFirst() }
    }

    public func events(scope: String) -> [FeedbackDiagnostics.Event] {
        lock.lock()
        defer { lock.unlock() }
        return entries.compactMap { $0.0 == scope ? $0.1 : nil }
    }
}
