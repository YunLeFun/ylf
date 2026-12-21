import XCTest
@_spi(Host) import YunleFeedback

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

    func testSubmissionContactValidationAndEncoding() throws {
        for channel in ["email", "wechat", "phone", "other"] {
            let submission = SupportFeedbackSubmission(
                product: "saier",
                category: "problem",
                description: "测试带联系方式的反馈",
                contact: .init(channel: channel, value: "  user@example.invalid  "),
                context: .init(source: "saier-macos", version: "0.4.0")
            )
            try submission.validate()
            let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(submission)) as? [String: Any]
            let contact = json?["contact"] as? [String: Any]
            XCTAssertEqual(contact?["channel"] as? String, channel)
            XCTAssertEqual(contact?["value"] as? String, "user@example.invalid")
        }

        let withoutContact = SupportFeedbackSubmission(product: "saier", category: "problem", description: "无联系方式反馈")
        try withoutContact.validate()
        let encoded = String(decoding: try JSONEncoder().encode(withoutContact), as: UTF8.self)
        XCTAssertFalse(encoded.contains("\"contact\""))

        let badChannel = SupportFeedbackSubmission(
            product: "saier",
            category: "problem",
            description: "非法渠道测试",
            contact: .init(channel: "sms", value: "12345")
        )
        XCTAssertThrowsError(try badChannel.validate())

        let emptyValue = SupportFeedbackSubmission(
            product: "saier",
            category: "problem",
            description: "空联系方式测试",
            contact: .init(channel: "email", value: "   ")
        )
        XCTAssertThrowsError(try emptyValue.validate())

        XCTAssertEqual(SupportFeedbackError.invalidInput.errorDescription, SupportFeedbackError.invalidInput.message)
    }

    func testWebSupportURLBuilder() throws {
        let url = SupportFeedbackClient.webSupportURL(
            product: "saier",
            intent: "ticket",
            source: "saier-macos",
            appVersion: "0.4.0",
            errorCode: "desktop_crash"
        )
        let components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(components.scheme, "https")
        XCTAssertEqual(components.host, "support.yunle.fun")
        XCTAssertEqual(components.path, "/contact")
        let query = Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(query["v"], "1")
        XCTAssertEqual(query["product"], "saier")
        XCTAssertEqual(query["type"], "ticket")
        XCTAssertEqual(query["source"], "saier-macos")
        XCTAssertEqual(query["appVersion"], "0.4.0")
        XCTAssertEqual(query["errorCode"], "desktop_crash")
    }

    func testAttachDiagnosticsJSONValidationAndUpload() async throws {
        let cookie = try XCTUnwrap(HTTPCookie(properties: [
            .domain: "support.yunle.fun",
            .path: "/",
            .name: "__Host-ylf-support-guest",
            .value: "synthetic",
            .secure: "TRUE",
            .init(rawValue: "HttpOnly"): "TRUE",
        ]))
        let access = SupportFeedbackAccess(csrfToken: "csrf-synthetic", cookies: [cookie])

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubDiagnosticsURLProtocol.self]
        let client = SupportFeedbackClient(session: URLSession(configuration: config))

        // Invalid inputs fail before reaching the network
        let validV2 = Data(#"{"schema":2,"version":"0.4.0","platform":"macos-arm64","logs":[{"time":1,"level":"error","message":"boom"}]}"#.utf8)
        for (badTicket, badData) in [
            ("../bad", validV2),
            ("fb_1", Data()),
            ("fb_1", Data(repeating: 0x7b, count: SupportFeedbackClient.maxDiagnosticsBytes + 1)),
            ("fb_1", Data(#"{"schema":3,"version":"0.4.0"}"#.utf8)),
            ("fb_1", Data("not-json".utf8)),
        ] {
            do {
                try await client.attachDiagnosticsJSON(badData, ticketID: badTicket, access: access)
                XCTFail("Expected invalidInput error")
            } catch let error as SupportFeedbackError {
                XCTAssertEqual(error, .invalidInput)
            }
        }

        // Valid schema v2 JSON uploads to the expected endpoint
        let expectation = expectation(description: "diagnostics upload")
        StubDiagnosticsURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/api/v1/tickets/fb_v2/diagnostics")
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "x-csrf-token"), "csrf-synthetic")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://support.yunle.fun")
            expectation.fulfill()
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            return (response, Data(#"{"ok":true}"#.utf8))
        }
        defer { StubDiagnosticsURLProtocol.handler = nil }

        try await client.attachDiagnosticsJSON(validV2, ticketID: "fb_v2", access: access)
        await fulfillment(of: [expectation], timeout: 2)
    }
}

private final class StubDiagnosticsURLProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
