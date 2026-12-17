import Foundation
import XCTest
@testable import YunleAuth
@testable import YunleAccountUI

private func makeJWT(payload: [String: Any]) throws -> String {
    let headerData = try JSONSerialization.data(withJSONObject: ["alg": "EdDSA", "typ": "at+jwt"])
    let payloadData = try JSONSerialization.data(withJSONObject: payload)
    return "\(PkceUtils.base64URL(headerData)).\(PkceUtils.base64URL(payloadData)).sig"
}

private final class StepUpMockTransport: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: @Sendable (URLRequest) async throws -> (Int, [String: String], Data)
    private(set) var requests: [URLRequest] = []

    init(_ handler: @escaping @Sendable (URLRequest) async throws -> (Int, [String: String], Data)) {
        self.handler = handler
    }

    func setHandler(_ next: @escaping @Sendable (URLRequest) async throws -> (Int, [String: String], Data)) {
        lock.lock()
        defer { lock.unlock() }
        handler = next
    }

    func transport() -> AuthHttpTransport {
        { request in
            let current: @Sendable (URLRequest) async throws -> (Int, [String: String], Data) = self.lock.withLock {
                self.requests.append(request)
                return self.handler
            }
            let (status, headers, data) = try await current(request)
            let url = request.url ?? URL(string: "https://api.yunle.fun")!
            let response = HTTPURLResponse(
                url: url,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: headers
            )!
            return (data, response)
        }
    }
}

final class YunleAccountClientTests: XCTestCase {
    private func makeCustomSchemeConfig() -> YunleAuthConfig {
        YunleAuthConfig(
            issuerURL: "https://auth.yunle.fun/api/auth",
            clientID: "todo-ios",
            redirect: .customScheme(scheme: "fun.yunle.todo", path: "/oauth/callback"),
            resource: "https://todo-api.yunle.fun",
            scopes: ["openid", "profile", "offline_access", "todos:read", "todos:write"],
            requireIss: false
        )
    }

    func testBeginStepUpForcesLoginConsentMaxAgeAndStripsOfflineAccess() throws {
        let client = YunleAccountClient(config: makeCustomSchemeConfig())
        let pending = try client.beginStepUpAuthorization(
            scopes: ["openid", "offline_access", "account:deletion:read", "account:deletion:write"]
        )

        let components = try XCTUnwrap(URLComponents(url: pending.authorizationURL, resolvingAgainstBaseURL: false))
        let query = Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })

        XCTAssertEqual(query["resource"], "https://api.yunle.fun")
        XCTAssertEqual(query["prompt"], "login consent")
        XCTAssertEqual(query["max_age"], "300")
        XCTAssertEqual(query["scope"], "openid account:deletion:read account:deletion:write")
        XCTAssertFalse(pending.scopes.contains("offline_access"))
    }

    func testBeginStepUpUsesLoginPromptOnlyForHTTPSRedirect() throws {
        let httpsConfig = YunleAuthConfig(
            issuerURL: "https://auth.yunle.fun/api/auth",
            clientID: "cook-ios",
            redirect: .https(URL(string: "https://cook.yunyoujun.cn/auth/native-callback")!),
            resource: "https://api.yunle.fun"
        )
        let client = YunleAccountClient(config: httpsConfig)
        let pending = try client.beginStepUpAuthorization()

        let components = try XCTUnwrap(URLComponents(url: pending.authorizationURL, resolvingAgainstBaseURL: false))
        let query = Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(query["prompt"], "login")
        XCTAssertEqual(query["max_age"], "300")
    }

    func testCompleteStepUpRejectsAccountMismatch() async throws {
        let transport = StepUpMockTransport { request in
            XCTAssertEqual(request.url?.absoluteString, "https://auth.yunle.fun/api/auth/oauth2/token")
            let jwt = try makeJWT(payload: ["sub": "u-other-account"])
            let body = try JSONSerialization.data(withJSONObject: [
                "access_token": jwt,
                "token_type": "Bearer",
                "expires_in": 300,
                "scope": "openid account:deletion:read account:deletion:write",
            ])
            return (200, ["Content-Type": "application/json"], body)
        }
        let client = YunleAccountClient(config: makeCustomSchemeConfig(), transport: transport.transport())
        let pending = try client.beginStepUpAuthorization()
        let callbackURL = URL(string: "fun.yunle.todo:/oauth/callback?code=code-1&state=\(pending.state)")!

        do {
            _ = try await client.completeStepUpAuthorization(
                callbackURL: callbackURL,
                pending: pending,
                expectedUID: "u-expected-account"
            )
            XCTFail("Expected accountMismatch error")
        } catch let error as YunleAccountDeletionError {
            XCTAssertEqual(error, .accountMismatch(expectedUID: "u-expected-account", actualUID: "u-other-account"))
        }
    }

    func testDeletionEndpointsParseRFC9470StepUpChallengeAndLifecycleStates() async throws {
        let jwt = try makeJWT(payload: ["sub": "u-1"])
        let transport = StepUpMockTransport { request in
            if request.url?.path == "/api/auth/oauth2/token" {
                let body = try JSONSerialization.data(withJSONObject: [
                    "access_token": jwt,
                    "token_type": "Bearer",
                    "expires_in": 300,
                ])
                return (200, ["Content-Type": "application/json"], body)
            }
            if request.url?.path == "/v1/account/deletion" {
                switch request.httpMethod {
                case "GET":
                    let data = try JSONSerialization.data(withJSONObject: [
                        "status": "none",
                        "requestedAt": NSNull(),
                        "scheduledAt": NSNull(),
                        "remainingMs": 0,
                        "canCancel": false,
                    ])
                    return (200, ["Content-Type": "application/json"], data)
                case "POST":
                    let data = try JSONSerialization.data(withJSONObject: [
                        "status": "pending",
                        "requestedAt": 1_700_000_000_000,
                        "scheduledAt": 1_702_592_000_000,
                        "remainingMs": 2_592_000_000,
                        "canCancel": true,
                    ])
                    return (200, ["Content-Type": "application/json"], data)
                case "DELETE":
                    let data = try JSONSerialization.data(withJSONObject: [
                        "status": "none",
                        "requestedAt": NSNull(),
                        "scheduledAt": NSNull(),
                        "remainingMs": 0,
                        "canCancel": false,
                    ])
                    return (200, ["Content-Type": "application/json"], data)
                default:
                    return (405, [:], Data())
                }
            }
            return (404, [:], Data())
        }

        let client = YunleAccountClient(
            config: makeCustomSchemeConfig(),
            transport: transport.transport(),
            nowMs: { 1_700_000_000_000 }
        )
        let pending = try client.beginStepUpAuthorization()
        let callbackURL = URL(string: "fun.yunle.todo:/oauth/callback?code=c1&state=\(pending.state)")!
        let stepUpToken = try await client.completeStepUpAuthorization(
            callbackURL: callbackURL,
            pending: pending,
            expectedUID: "u-1"
        )
        XCTAssertEqual(stepUpToken.uid, "u-1")
        XCTAssertEqual(stepUpToken.expiresAtMs, 1_700_000_300_000)

        let initial = try await client.fetchDeletionStatus(stepUpToken: stepUpToken)
        XCTAssertEqual(initial.status, .none)

        let requested = try await client.requestAccountDeletion(stepUpToken: stepUpToken)
        XCTAssertEqual(requested.status, .pending)
        XCTAssertTrue(requested.canCancel)

        let canceled = try await client.cancelAccountDeletion(stepUpToken: stepUpToken)
        XCTAssertEqual(canceled.status, .none)

        // Verify RFC 9470 WWW-Authenticate challenge parsing on 401
        transport.setHandler { _ in
            let body = try JSONSerialization.data(withJSONObject: [
                "error": "请重新验证身份后再执行此操作",
                "code": "step_up_required",
                "maxAge": 300,
            ])
            return (
                401,
                [
                    "Content-Type": "application/json",
                    "WWW-Authenticate": "Bearer error=\"insufficient_user_authentication\", max_age=\"300\", scope=\"account:deletion:write\"",
                ],
                body
            )
        }
        do {
            _ = try await client.requestAccountDeletion(stepUpToken: stepUpToken)
            XCTFail("Expected stepUpRequired")
        } catch let error as YunleAccountDeletionError {
            XCTAssertEqual(error, .stepUpRequired(maxAge: 300, scope: "account:deletion:write"))
        }

        // Verify WWW-Authenticate parser directly
        let challenge = OAuthProtocol.parseWWWAuthenticateStepUp(
            "Bearer error=\"insufficient_user_authentication\", max_age=\"180\", scope=\"account:deletion:write\""
        )
        XCTAssertEqual(challenge?.maxAge, 180)
        XCTAssertEqual(challenge?.scope, "account:deletion:write")
        XCTAssertNil(OAuthProtocol.parseWWWAuthenticateStepUp("Bearer error=\"invalid_token\""))
    }

    func testUsage() async throws {
        let transport = StepUpMockTransport { request in
            let json = request.url?.lastPathComponent == "summary" ? #"{"uid":"u","schemaVersion":1,"business":"todo","period":{"kind":"month","timeZone":"Asia/Shanghai","startAt":1,"endAt":2},"aiPoints":{"chargedMicroPoints":30,"refundedMicroPoints":10,"netChargedMicroPoints":20,"transactionCount":2}}"# : #"{"uid":"u","schemaVersion":1,"business":"todo","items":[{"id":"i","type":"refund","scope":"s","taskId":null,"appId":"todo","chargedMicroPoints":-10,"availableDelta":10,"createdAt":1}],"nextCursor":"next"}"#
            return (200, [:], Data(json.utf8))
        }
        let client = YunleAccountClient(config: makeCustomSchemeConfig(), transport: transport.transport())
        let month = try await client.fetchUsageSummary(accessToken: "test", expectedUID: "u")
        XCTAssertEqual(month.aiPoints.netChargedMicroPoints, 20)
        let page = try await client.listUsageTransactions(accessToken: "test", expectedUID: "u")
        XCTAssertEqual(page.items.first?.chargedMicroPoints, -10)
        do {
            _ = try await client.listUsageTransactions(accessToken: "test", expectedUID: "u", cursor: "next")
            XCTFail("Expected cursor failure")
        } catch YunleAccountDeletionError.invalidResponse {}
    }

    func testReadOnlyBalances() async throws {
        let transport = StepUpMockTransport { request in
            XCTAssertEqual(request.url?.path, "/v1/account/balances")
            return (200, [:], Data(#"{"uid":"u","coin":0,"availableMicroPoints":301}"#.utf8))
        }
        let client = YunleAccountClient(config: makeCustomSchemeConfig(), transport: transport.transport())
        let value = try await client.fetchBalances(accessToken: "test", expectedUID: "u")
        XCTAssertEqual(value.availableMicroPoints, 301)
        do {
            _ = try await client.fetchBalances(accessToken: "test", expectedUID: "other")
            XCTFail("Expected account mismatch")
        } catch YunleAccountDeletionError.invalidResponse {}
    }

    func testFetchAccountSnapshotParsesMemberFreeAndHttpErrors() async throws {
        let initialData = try JSONSerialization.data(withJSONObject: [
            "coin": 120,
            "membership": [
                "isActive": true,
                "level": "pro",
                "expireAt": 1_800_000_000_000,
            ],
        ])
        let transport = StepUpMockTransport { request in
            XCTAssertEqual(request.url?.path, "/v1/account/me")
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer token-123")
            return (200, ["Content-Type": "application/json"], initialData)
        }
        let client = YunleAccountClient(config: makeCustomSchemeConfig(), transport: transport.transport())

        let member = try await client.fetchAccountSnapshot(accessToken: "token-123")
        XCTAssertEqual(member.coin, 120)
        XCTAssertTrue(member.membership.isActive)
        XCTAssertEqual(member.membership.level, "pro")
        XCTAssertEqual(member.membership.expireAt, 1_800_000_000_000)

        let freeData = try JSONSerialization.data(withJSONObject: [
            "coin": 0,
            "membership": [
                "isActive": false,
                "level": NSNull(),
                "expireAt": NSNull(),
            ],
        ])
        transport.setHandler { _ in (200, ["Content-Type": "application/json"], freeData) }
        let free = try await client.fetchAccountSnapshot(accessToken: "token-123")
        XCTAssertFalse(free.membership.isActive)
        XCTAssertNil(free.membership.level)
        XCTAssertNil(free.membership.expireAt)

        let errData = try JSONSerialization.data(withJSONObject: [
            "error": "unauthorized",
            "code": "invalid_token",
        ])
        transport.setHandler { _ in (401, ["Content-Type": "application/json"], errData) }
        do {
            _ = try await client.fetchAccountSnapshot(accessToken: "token-123")
            XCTFail("Expected httpError")
        } catch let error as YunleAccountDeletionError {
            XCTAssertEqual(error, .httpError(status: 401, code: "invalid_token", message: "unauthorized"))
        }

        XCTAssertEqual(YunleMembershipTierDisplay.member.label, "云乐坊会员")
        XCTAssertEqual(YunleMembershipTierDisplay.free.label, "免费基础版")
        XCTAssertEqual(YunleMembershipTierDisplay.selfHosted.label, "自建模式")
        XCTAssertEqual(YunleMembershipTierDisplay.unavailable.label, "会员状态待确认")
    }

    func testPointFormatterMatchesUsageAndBalanceFormatting() throws {
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPoints: 0), "0")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPoints: 1_000), "1")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPoints: 1_500), "1.5")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPoints: 301), "0.301")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPoints: -10), "-0.01")

        XCTAssertEqual(YunlePointFormatter.string(fromMicroPointMagnitude: 0), "0")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPointMagnitude: 1_000), "1")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPointMagnitude: 1_500), "1.5")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPointMagnitude: 301), "0.301")
        XCTAssertEqual(YunlePointFormatter.string(fromMicroPointMagnitude: -10), "0.01")

        let points = try JSONDecoder().decode(
            YunleUsagePoints.self,
            from: Data(#"{"chargedMicroPoints":1500,"refundedMicroPoints":500,"netChargedMicroPoints":1000,"transactionCount":2}"#.utf8)
        )
        XCTAssertEqual(points.formattedPoints, YunlePointFormatter.string(fromMicroPoints: points.netChargedMicroPoints))

        let tx = try JSONDecoder().decode(
            YunleUsageTransaction.self,
            from: Data(#"{"id":"tx1","type":"refund","appId":"todo","scope":"s","taskId":null,"chargedMicroPoints":-10,"availableDelta":10,"createdAt":1}"#.utf8)
        )
        XCTAssertEqual(tx.formattedPoints, YunlePointFormatter.string(fromMicroPointMagnitude: tx.chargedMicroPoints))

        let balances = try JSONDecoder().decode(
            YunleAccountBalances.self,
            from: Data(#"{"uid":"u","coin":0,"availableMicroPoints":301}"#.utf8)
        )
        XCTAssertEqual(balances.formattedPoints, YunlePointFormatter.string(fromMicroPoints: balances.availableMicroPoints))
    }
}
