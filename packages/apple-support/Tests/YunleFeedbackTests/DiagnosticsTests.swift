import XCTest
import YunleFeedback

final class DiagnosticsTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 2000)
    private func snapshot(_ events: [FeedbackDiagnostics.Event]) -> FeedbackDiagnostics? {
        FeedbackDiagnostics(version: "1.0.0", build: "8", events: events,
                            allowed: ["app.started", "sync.failed"], now: now)
    }

    func testReviewExcludesUnknownEventsAndLimitsTheWindow() throws {
        let value = try XCTUnwrap(snapshot([
            .init(code: "app.started", time: 1099999),
            .init(code: "app.started", time: 2000001),
            .init(code: "user@example.com", time: 1500000),
            .init(code: "unknown.event", time: 1500001),
            .init(code: "sync.failed", time: 1500002),
            .init(code: "sync.failed", time: 1500012),
        ]))
        XCTAssertEqual(value.events, [.init(code: "sync.failed", time: 1500012)])
        XCTAssertThrowsError(try value.attachment(ticketID: "../another"))
        XCTAssertNil(snapshot([]))
    }

    func testNewest64EventsHaveStableBytesAndFitTheHTTPBudget() throws {
        let events = (0..<80).map { FeedbackDiagnostics.Event(code: "app.started", time: 1100000 + Int64($0) * 10000) }
        let value = try XCTUnwrap(snapshot(events))
        XCTAssertEqual(value.events, Array(events.suffix(64)))
        let request = try value.attachment(ticketID: "fb_1")
        XCTAssertEqual(request.path, "api/v1/tickets/fb_1/diagnostics")
        XCTAssertEqual(request.body, try value.attachment(ticketID: "fb_1").body)
        XCTAssertLessThan(request.body.count, 8192)
    }

    func testPublicSubmissionSupportsMultipleHostProductsWithoutAppImports() throws {
        for id in ["www", "life", "cook", "todo"] {
            let submission = SupportFeedbackSubmission(product: id, category: "problem", description: "加载时出现错误")
            try submission.validate()
            XCTAssertEqual(submission.productId, id)
            XCTAssertFalse(String(decoding: try JSONEncoder().encode(submission), as: UTF8.self).contains("events"))
        }
    }
}

extension DiagnosticsTests {
    func testFailureScopeAndBound() throws {
        let recorder = FeedbackFailures(host: "api.example.org")
        for index in 0..<8 {
            let url = URL(string: "https://api.example.org/private?q=secret")!
            recorder.record(HTTPURLResponse(url: url, statusCode: 500 + index, httpVersion: nil,
                headerFields: ["X-Request-Id": UUID().uuidString])!, scope: "account-a", now: now)
        }
        XCTAssertTrue(recorder.events(scope: "account-b").isEmpty)
        let result = try XCTUnwrap(FeedbackDiagnostics(version: "1", build: "2",
            events: recorder.events(scope: "account-a"), allowed: ["network.request.failed"], now: now))
        XCTAssertEqual(result.events.compactMap(\.status), [504, 505, 506, 507])
        let body = String(decoding: try result.attachment(ticketID: "ticket").body, as: UTF8.self)
        XCTAssertFalse(body.contains("secret"))
        XCTAssertFalse(body.contains("account-a"))
    }
}
