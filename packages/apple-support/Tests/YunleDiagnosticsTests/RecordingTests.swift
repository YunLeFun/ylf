import XCTest
import YunleDiagnostics

final class RecordingTests: XCTestCase {
    func testFailureRequiresTrustedResponseAndSession() {
        let failures = FeedbackFailures(host: "api.example.org")
        let id = UUID().uuidString
        func record(_ url: String, _ status: Int, _ header: String, _ scope: String = "private") {
            let response = HTTPURLResponse(url: URL(string: url)!, statusCode: status,
                httpVersion: nil, headerFields: ["X-Request-Id": header])!
            failures.record(response, scope: scope)
        }
        let url = "https://api.example.org"
        record(url, 200, id)
        record(url, 500, "email@example.org")
        record(url, 500, id, "")
        record("https://api.example.org.other.org", 500, id)
        record("http://api.example.org", 500, id)
        XCTAssertTrue(failures.events(scope: "private").isEmpty)
        record(url, 503, id)
        XCTAssertEqual(failures.events(scope: "private").map(\.requestId), [id])
        XCTAssertTrue(failures.events(scope: "other").isEmpty)
    }

    func testSnapshotRejectsMetadataOutsideFailureAndExpiredRecords() {
        let events: [FeedbackDiagnostics.Event] = [
            .init(code: "sync.failed", time: 1_099_999),
            .init(code: "sync.failed", time: 1_999_999, requestId: UUID().uuidString),
            .init(code: "sync.failed", time: 2_000_000, status: 500)
        ]
        XCTAssertNil(FeedbackDiagnostics(version: "1", build: "2", events: events,
            allowed: ["sync.failed"], now: Date(timeIntervalSince1970: 2000)))
    }
}
