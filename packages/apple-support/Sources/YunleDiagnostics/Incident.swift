import Foundation

public enum IncidentProduct: String, Sendable { case www, todo, life, cook }
public enum IncidentKind: String, Sendable, Codable { case crash, hang, launch, runtime, sync }

struct Incident: Codable, Sendable {
    let id: UUID
    let image: UUID?
    let offsets: [Int]?
    let product: String
    let kind: IncidentKind
    let version: String
    let build: String

    init?(_ product: IncidentProduct, _ kind: IncidentKind, version: String, build: String, trace: IncidentTrace? = nil, id: UUID = UUID()) {
        guard version.range(of: #"^[0-9]{1,4}(?:\.[0-9]{1,4}){0,2}\z"#, options: .regularExpression) != nil,
              build.range(of: #"^[0-9]{1,9}\z"#, options: .regularExpression) != nil else { return nil }
        switch (product, kind) {
        case (.www, .sync), (.todo, .launch), (.todo, .runtime): return nil
        case (.life, _), (.cook, _): guard kind == .crash || kind == .hang else { return nil }
        default: break
        }
        if let trace {
            guard kind == .crash || kind == .hang, (1...3).contains(trace.offsets.count),
                  trace.offsets.allSatisfy({ (1..<0x10000000).contains($0) }) else { return nil }
        }
        self.id = id
        image = trace?.image
        offsets = trace?.offsets
        self.product = product.rawValue
        self.kind = kind
        self.version = version
        self.build = build
    }
}

// Persist only timestamps. Reserve before sending, including when the network fails.
struct IncidentBudget: Codable {
    private var recent: [String: Date] = [:]
    private var attempts: [Date] = []

    mutating func reserve(_ kind: IncidentKind, now: Date) -> Bool {
        attempts.removeAll { now.timeIntervalSince($0) >= 86400 }
        if let last = recent[kind.rawValue], now.timeIntervalSince(last) < 3600 { return false }
        guard attempts.count < (kind == .crash ? 8 : 6) else { return false }
        attempts.append(now)
        recent[kind.rawValue] = now
        return true
    }
}

struct IncidentStreak {
    private var failures: [Date] = []
    mutating func record(_ failed: Bool, now: Date) -> Bool {
        guard failed else { failures.removeAll(); return false }
        failures.removeAll { now.timeIntervalSince($0) > 900 }
        failures.append(now)
        guard failures.count >= 3 else { return false }
        failures.removeAll()
        return true
    }
}

struct IncidentQueue: Codable {
    struct Entry: Codable {
        let item: Incident
        let created: Date
        var due: Date
        var attempts = 0
    }
    private(set) var entries: [Entry] = []

    mutating func prune(_ now: Date) {
        entries.removeAll { !(0..<86400).contains(now.timeIntervalSince($0.created)) || $0.attempts >= 4 }
    }

    mutating func append(_ item: Incident, now: Date) {
        prune(now)
        if entries.count == 8 { entries.removeFirst() }
        entries.append(Entry(item: item, created: now, due: now))
    }

    mutating func take(_ now: Date) -> Incident? {
        prune(now)
        guard let i = entries.firstIndex(where: { $0.due <= now }) else { return nil }
        let backoff: [TimeInterval] = [60, 300, 1800, 3600]
        entries[i].due = now.addingTimeInterval(backoff[entries[i].attempts])
        entries[i].attempts += 1
        return entries[i].item
    }

    mutating func finish(_ id: UUID, status: Int) {
        if status == 0 || status == 408 || (500...599).contains(status) { return }
        entries.removeAll { $0.item.id == id }
    }

    static func sampled(_ id: UUID, rate: Int) -> Bool {
        guard (1...100).contains(rate), let prefix = Int(id.uuidString.prefix(4), radix: 16) else { return false }
        return prefix * 100 < rate * 65536
    }
}
