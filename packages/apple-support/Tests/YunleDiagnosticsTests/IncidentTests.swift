import XCTest
@testable import YunleDiagnostics

final class IncidentTests: XCTestCase {
    func testOnlyKnownCombinationsAndAnonymousFields() throws {
        for app in [IncidentProduct.life, .cook] {
            XCTAssertNotNil(Incident(app, .crash, version: "1", build: "2"))
            XCTAssertNotNil(Incident(app, .hang, version: "1", build: "2"))
            XCTAssertNil(Incident(app, .runtime, version: "1", build: "2"))
        }
        XCTAssertNil(Incident(.todo, .launch, version: "1", build: "2"))
        XCTAssertNil(Incident(.www, .sync, version: "1", build: "2"))
        XCTAssertNil(Incident(.todo, .crash, version: "user@example.org", build: "2"))
        let sample = try XCTUnwrap(Incident(.todo, .crash, version: "1.0", build: "19"))
        let body = try JSONEncoder().encode(sample)
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: body),
                       ["id": sample.id.uuidString, "product": "todo", "kind": "crash", "version": "1.0", "build": "19"])
    }

    func testRateLimitSurvivesRestartAndReservesCrashCapacity() throws {
        var budget = IncidentBudget()
        let now = Date()
        for i in 0..<6 {
            let time = now.addingTimeInterval(Double(i * 3600))
            XCTAssertTrue(budget.reserve(.sync, now: time))
            budget = try JSONDecoder().decode(IncidentBudget.self, from: JSONEncoder().encode(budget))
            XCTAssertFalse(budget.reserve(.sync, now: time))
        }
        XCTAssertFalse(budget.reserve(.hang, now: now.addingTimeInterval(22000)))
        XCTAssertTrue(budget.reserve(.crash, now: now.addingTimeInterval(22000)))
        XCTAssertTrue(budget.reserve(.crash, now: now.addingTimeInterval(26000)))
        XCTAssertFalse(budget.reserve(.crash, now: now.addingTimeInterval(30000)))
        XCTAssertTrue(budget.reserve(.sync, now: now.addingTimeInterval(86400 + 7200)))
    }

    func testStreakExpiresAndResets() {
        var streak = IncidentStreak()
        let now = Date()
        XCTAssertFalse(streak.record(true, now: now.addingTimeInterval(-901)))
        XCTAssertFalse(streak.record(true, now: now))
        XCTAssertFalse(streak.record(true, now: now))
        XCTAssertFalse(streak.record(false, now: now))
        XCTAssertFalse(streak.record(true, now: now))
        XCTAssertFalse(streak.record(true, now: now))
        XCTAssertTrue(streak.record(true, now: now))
        XCTAssertFalse(streak.record(true, now: now))
    }
}

extension IncidentTests {
    func testMetricKitProjectionAndMaximumSize() throws {
        let uuid = UUID()
        func frame(_ offset: Int, name: String, children: [[String: Any]]) -> [String: Any] {
            ["binaryName": name, "binaryUUID": uuid.uuidString, "offsetIntoBinaryTextSegment": offset,
             "address": 4294967296, "subFrames": children, "private": "never"]
        }
        var chain = [[String: Any]]()
        for offset in (1...4).reversed() {
            chain = [frame(0x10000000 - offset, name: "YunTodo", children: chain)]
        }
        let stacks: [[String: Any]] = [
            ["threadAttributed": false, "callStackRootFrames": [frame(1, name: "YunTodo", children: [])]],
            ["threadAttributed": true, "callStackRootFrames": [frame(2, name: "System", children: chain)]]
        ]
        let data = try JSONSerialization.data(withJSONObject: ["callStackTree": ["callStacks": stacks]])
        let trace = try XCTUnwrap(IncidentTrace.extract(data, executable: "YunTodo", crash: true))
        XCTAssertEqual(trace.image, uuid)
        XCTAssertEqual(trace.offsets, [268435455, 268435454, 268435453])
        XCTAssertNil(IncidentTrace.extract(data, executable: "Wrong", crash: true))
        XCTAssertNil(Incident(.todo, .sync, version: "1", build: "9", trace: trace))
        let item = try XCTUnwrap(Incident(.todo, .crash, version: "9999.9999.9999", build: "999999999", trace: trace))
        let body = try JSONEncoder().encode(item)
        XCTAssertLessThanOrEqual(body.count, 256)
        XCTAssertFalse(String(decoding: body, as: UTF8.self).contains("never"))
    }

    func testBoundedRetriesAndSampling() throws {
        let item = try XCTUnwrap(Incident(.www, .runtime, version: "1", build: "28"))
        let now = Date()
        var queue = IncidentQueue()
        queue.append(item, now: now)
        XCTAssertEqual(queue.take(now)?.id, item.id)
        queue.finish(item.id, status: 503)
        queue = try JSONDecoder().decode(IncidentQueue.self, from: JSONEncoder().encode(queue))
        XCTAssertNil(queue.take(now.addingTimeInterval(59)))
        for time in [60.0, 360, 2160] {
            XCTAssertEqual(queue.take(now.addingTimeInterval(time))?.id, item.id)
        }
        XCTAssertNil(queue.take(now.addingTimeInterval(7200)))
        queue.append(item, now: now)
        queue.finish(item.id, status: 429)
        XCTAssertTrue(queue.entries.isEmpty)
        queue.append(item, now: now)
        XCTAssertNil(queue.take(now.addingTimeInterval(86400)))
        XCTAssertTrue(IncidentQueue.sampled(item.id, rate: 100))
        XCTAssertFalse(IncidentQueue.sampled(item.id, rate: 0))
        XCTAssertFalse(IncidentQueue.sampled(UUID(uuidString: "80000000-0000-4000-8000-000000000000")!, rate: 50))
    }
}
