#if os(iOS)
import Foundation
import MetricKit
import Combine

@available(iOSApplicationExtension, unavailable)
@MainActor
public final class IncidentMonitor: NSObject, ObservableObject, MXMetricManagerSubscriber {
    public static let shared = IncidentMonitor()
    @Published public private(set) var enabled = false
    private var product: IncidentProduct?
    private var since: Date?
    private var streak = IncidentStreak()
    private var budget = IncidentBudget()
    private var session: URLSession?
    private var queue = IncidentQueue()
    private var worker: Task<Void, Never>?
    private var generation = UUID()
    private var policy: (rate: Int, expires: Date)?
    private let queueKey = "yunle.incident.pending.v2"
    private let endpoint = URL(string: "https://api.yunle.fun/v1/diagnostics/incidents")!
    private let defaults = UserDefaults.standard
    private let consentKey = "yunle.incident.consent.v2"
    private let budgetKey = "yunle.incident.budget.v1"

    private override init() { super.init() }

    public func start(_ product: IncidentProduct) {
        guard self.product == nil else { return }
        self.product = product
        if let data = defaults.data(forKey: budgetKey),
           let saved = try? JSONDecoder().decode(IncidentBudget.self, from: data) { budget = saved }
        guard let date = defaults.object(forKey: consentKey) as? Date else {
            defaults.removeObject(forKey: queueKey)
            return
        }
        if let data = defaults.data(forKey: queueKey), data.count <= 8192,
           let restored = try? JSONDecoder().decode(IncidentQueue.self, from: data),
           restored.entries.count <= 8, restored.entries.allSatisfy({
               let item = $0.item
               guard $0.created >= date, $0.attempts >= 0, $0.due >= $0.created,
                     item.product == product.rawValue, (item.image == nil) == (item.offsets == nil) else { return false }
               let trace = item.image.map { IncidentTrace(image: $0, offsets: item.offsets ?? []) }
               return Incident(product, item.kind, version: item.version, build: item.build, trace: trace) != nil
           }) { queue = restored }
        subscribe(date)
        schedule()
    }

    public func setEnabled(_ value: Bool) {
        guard product != nil, value != enabled else { return }
        if value {
            let now = Date()
            defaults.set(now, forKey: consentKey)
            subscribe(now)
        } else {
            defaults.removeObject(forKey: consentKey)
            generation = UUID()
            worker?.cancel()
            worker = nil
            policy = nil
            queue = IncidentQueue()
            defaults.removeObject(forKey: queueKey)
            enabled = false
            since = nil
            streak = IncidentStreak()
            MXMetricManager.shared.remove(self)
            session?.invalidateAndCancel()
            session = nil
        }
    }

    private func subscribe(_ date: Date) {
        since = date
        enabled = true
        MXMetricManager.shared.add(self)
    }

    public func syncFailed(_ failed: Bool) {
        guard enabled, streak.record(failed, now: Date()) else { return }
        report(.sync)
    }

    public func report(_ kind: IncidentKind) {
        guard kind != .crash, kind != .hang,
              let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
              let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String else { return }
        submit(kind, version: version, build: build, began: Date())
    }

    nonisolated public func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            let began = payload.timeStampBegin
            func receive(_ diagnostic: MXDiagnostic, _ kind: IncidentKind, _ tree: MXCallStackTree) {
                let trace = IncidentTrace.extract(tree.jsonRepresentation(),
                    executable: Bundle.main.object(forInfoDictionaryKey: "CFBundleExecutable") as? String ?? "",
                    crash: kind == .crash)
                let version = diagnostic.applicationVersion
                let build = diagnostic.metaData.applicationBuildVersion
                Task { @MainActor [weak self] in
                    self?.submit(kind, version: version, build: build, began: began, trace: trace)
                }
            }
            if let crash = payload.crashDiagnostics?.first { receive(crash, .crash, crash.callStackTree) }
            if let hang = payload.hangDiagnostics?.first { receive(hang, .hang, hang.callStackTree) }
        }
    }

    private func submit(_ kind: IncidentKind, version: String, build: String, began: Date, trace: IncidentTrace? = nil) {
        guard enabled, let since, began >= since, let product,
              let item = Incident(product, kind, version: version, build: build, trace: trace),
              budget.reserve(kind, now: Date()) else { return }
        defaults.set(try? JSONEncoder().encode(budget), forKey: budgetKey)
        queue.append(item, now: Date())
        schedule()
    }

    private var sending = false

    private func persist() {
        if queue.entries.isEmpty { defaults.removeObject(forKey: queueKey) }
        else { defaults.set(try? JSONEncoder().encode(queue), forKey: queueKey) }
    }

    private func schedule() {
        guard enabled else { return }
        queue.prune(Date())
        persist()
        guard !sending else { return }
        worker?.cancel()
        guard let due = queue.entries.map(\.due).min() else { return }
        let token = generation
        worker = Task { [weak self] in
            let delay = min(3600, max(0, due.timeIntervalSinceNow))
            if delay > 0 { try? await Task.sleep(nanoseconds: UInt64(delay * 1e9)) }
            guard !Task.isCancelled else { return }
            await self?.flush(token)
        }
    }

    private func flush(_ token: UUID) async {
        guard enabled, generation == token, !sending else { return }
        guard let item = queue.take(Date()) else { schedule(); return }
        sending = true
        persist()
        defer {
            sending = false
            schedule()
        }
        if session == nil {
            let config = URLSessionConfiguration.ephemeral
            config.httpCookieStorage = nil
            config.urlCache = nil
            config.urlCredentialStorage = nil
            config.timeoutIntervalForResource = 12
            session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        }
        guard let session else { return }
        do {
            if policy == nil || policy!.expires <= Date() {
                var check = URLRequest(url: endpoint.appendingPathComponent("policy"))
                check.setValue("YunleDiagnostics/2", forHTTPHeaderField: "User-Agent")
                let (data, response) = try await session.data(for: check)
                guard generation == token, enabled,
                      (response as? HTTPURLResponse)?.statusCode == 200,
                      let rate = try JSONDecoder().decode([String: Int].self, from: data)[item.product],
                      (0...100).contains(rate) else { return }
                policy = (rate, Date().addingTimeInterval(300))
            }
            guard let rate = policy?.rate, IncidentQueue.sampled(item.id, rate: rate) else {
                queue.finish(item.id, status: 204)
                return
            }
            var request = URLRequest(url: endpoint)
            request.httpMethod = "POST"
            request.httpBody = try JSONEncoder().encode(item)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("YunleDiagnostics/2", forHTTPHeaderField: "User-Agent")
            let (_, response) = try await session.data(for: request)
            guard generation == token, enabled else { return }
            queue.finish(item.id, status: (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch {
            // The attempt and its retry time were persisted before network I/O.
        }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
#endif
