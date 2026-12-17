import XCTest
@testable import YunleAuth

final class YunleNativeContinuationTests: XCTestCase {
    @MainActor
    func testContinuationIsBoundToRegisteredTodoRequest() async throws {
        let config = YunleAuthConfig(
            clientID: "todo-ios",
            redirect: .customScheme(scheme: "fun.yunle.todo", path: "/oauth/callback"),
            resource: "https://todo-api.yunle.fun",
            scopes: ["openid", "profile", "offline_access", "todos:read", "todos:write"],
            storageNamespace: "continuation-test"
        )
        let pending = try await YunleAuthClient(config: config, storage: InMemoryAuthStorage()).beginSignIn()
        let url = pending.authorizationURL
        let request = try YunleNativeContinuation.makeRequest(uid: "user", ticket: "fixture", url: url)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertNil(request.url?.query)
        let payload = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
        XCTAssertEqual(payload["state"], pending.state)
        XCTAssertEqual(payload["challenge"]?.count, 43)
        XCTAssertEqual(Set(payload.keys), ["ticket", "uid", "challenge", "state", "nonce"])
        for altered in [url.absoluteString + "&scope=openid", url.absoluteString + "&state=other",
                        url.absoluteString.replacingOccurrences(of: "auth.yunle.fun", with: "other.invalid")] {
            XCTAssertThrowsError(try YunleNativeContinuation.makeRequest(uid: "user", ticket: "fixture",
                                                                         url: XCTUnwrap(URL(string: altered))))
        }
    }

    @MainActor
    func testContinuationIsBoundToRegisteredBotRequest() async throws {
        let config = YunleAuthConfig(
            clientID: "bot-ios",
            redirect: .customScheme(scheme: "fun.yunle.bot", path: "/oauth/callback"),
            resource: "https://bot-api.yunle.fun",
            scopes: ["openid", "profile", "offline_access", "bot:read", "bot:write"],
            storageNamespace: "continuation-bot-test"
        )
        let pending = try await YunleAuthClient(config: config, storage: InMemoryAuthStorage()).beginSignIn()
        let url = pending.authorizationURL
        let request = try YunleNativeContinuation.makeRequest(
            uid: "user",
            ticket: "fixture",
            url: url,
            target: .botIOS
        )
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertNil(request.url?.query)
        let payload = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(request.httpBody))
        XCTAssertEqual(payload["state"], pending.state)
        XCTAssertEqual(payload["challenge"]?.count, 43)
        XCTAssertEqual(payload["target"], "bot-ios")
        XCTAssertEqual(Set(payload.keys), ["ticket", "uid", "challenge", "state", "nonce", "target"])
        for altered in [
            url.absoluteString + "&scope=openid",
            url.absoluteString + "&state=other",
            url.absoluteString.replacingOccurrences(of: "bot-api.yunle.fun", with: "todo-api.yunle.fun"),
            url.absoluteString.replacingOccurrences(of: "auth.yunle.fun", with: "other.invalid"),
        ] {
            XCTAssertThrowsError(
                try YunleNativeContinuation.makeRequest(
                    uid: "user",
                    ticket: "fixture",
                    url: XCTUnwrap(URL(string: altered)),
                    target: .botIOS
                )
            )
        }
        XCTAssertThrowsError(
            try YunleNativeContinuation.makeRequest(uid: "user", ticket: "fixture", url: url, target: .todoIOS)
        )
    }
}
