import Foundation
import XCTest
@testable import YunleAuth
@testable import YunleAuthBrowser

private final class MutableClock: @unchecked Sendable {
    private let lock = NSLock()
    private var currentMs: Int64

    init(_ initialMs: Int64 = 1_700_000_000_000) {
        self.currentMs = initialMs
    }

    func now() -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        return currentMs
    }

    func advance(byMs delta: Int64) {
        lock.lock()
        defer { lock.unlock() }
        currentMs += delta
    }
}

private final class CounterBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0

    func increment() -> Int {
        lock.lock()
        defer { lock.unlock() }
        value += 1
        return value
    }

    func get() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}

private final class FlagBox: @unchecked Sendable {
    private let lock = NSLock()
    private var flag = false

    func set(_ next: Bool) {
        lock.lock()
        defer { lock.unlock() }
        flag = next
    }

    func get() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return flag
    }
}

private final class MockHttpTransport: @unchecked Sendable {
    private let lock = NSLock()
    private var handler: @Sendable (URLRequest) async throws -> (Int, Data)
    private(set) var requests: [URLRequest] = []

    init(handler: @escaping @Sendable (URLRequest) async throws -> (Int, Data)) {
        self.handler = handler
    }

    func setHandler(_ handler: @escaping @Sendable (URLRequest) async throws -> (Int, Data)) {
        lock.lock()
        defer { lock.unlock() }
        self.handler = handler
    }

    private func recordAndGetHandler(_ request: URLRequest) -> (@Sendable (URLRequest) async throws -> (Int, Data)) {
        lock.lock()
        defer { lock.unlock() }
        requests.append(request)
        return handler
    }

    func transport() -> AuthHttpTransport {
        { request in
            let currentHandler = self.recordAndGetHandler(request)
            let (status, data) = try await currentHandler(request)
            let url = request.url ?? URL(string: "https://auth.yunle.fun")!
            let response = HTTPURLResponse(
                url: url,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            return (data, response)
        }
    }
}

private func jsonData(_ dict: [String: Any]) -> Data {
    try! JSONSerialization.data(withJSONObject: dict)
}

final class YunleAuthClientTests: XCTestCase {
    private func makeConfig(
        redirect: AuthRedirect = .customScheme(scheme: "fun.yunle.todo", path: "/oauth/callback"),
        requireIss: Bool = true
    ) -> YunleAuthConfig {
        YunleAuthConfig(
            issuerURL: "https://auth.yunle.fun/api/auth",
            clientID: "todo-ios",
            redirect: redirect,
            resource: "https://todo-api.yunle.fun",
            scopes: ["openid", "offline_access", "todos:read"],
            storageNamespace: "official",
            requireIss: requireIss
        )
    }

    func testFullSignInAndColdStartPendingFlowRecovery() async throws {
        let clock = MutableClock()
        let storage = InMemoryAuthStorage(nowMs: { clock.now() })
        let mockHttp = MockHttpTransport { request in
            let path = request.url?.path ?? ""
            if path.hasSuffix("/oauth2/token") {
                return (200, jsonData([
                    "access_token": "at_1",
                    "refresh_token": "rt_1",
                    "token_type": "Bearer",
                    "expires_in": 300,
                ]))
            }
            if path.hasSuffix("/oauth2/userinfo") {
                return (200, jsonData([
                    "sub": "uid-1",
                    "name": "YunYou",
                    "picture": "https://cdn.yunle.fun/a.png",
                ]))
            }
            return (404, Data())
        }

        let clientA = YunleAuthClient(
            config: makeConfig(),
            storage: storage,
            transport: mockHttp.transport(),
            nowMs: { clock.now() }
        )

        let req = try await clientA.beginSignIn(mode: .standard)
        XCTAssertTrue(req.authorizationURL.absoluteString.contains("prompt=consent"))
        XCTAssertTrue(req.authorizationURL.absoluteString.contains("code_challenge_method=S256"))

        // Verify persisted code_verifier derives the exact URL code_challenge.
        let storedFlow = try XCTUnwrap(storage.consumePendingFlow(state: req.state, namespace: "official"))
        try storage.writePendingFlow(storedFlow, namespace: "official")
        let expectedChallenge = try PkceUtils.computeCodeChallenge(storedFlow.codeVerifier)
        let authQuery = URLComponents(url: req.authorizationURL, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(authQuery.first(where: { $0.name == "code_challenge" })?.value, expectedChallenge)

        // Rejected callbacks (wrong issuer / missing iss) must make zero HTTP token requests.
        let rejected = await clientA.completeCallback(
            url: URL(string: "fun.yunle.todo:/oauth/callback?code=bad&state=\(req.state)&iss=https%3A%2F%2Fevil.example%2Fauth")!
        )
        XCTAssertThrowsError(try rejected.get())
        XCTAssertEqual(mockHttp.requests.count, 0)

        // Re-initiate fresh flow for process-restart test since rejected callback with valid state cleared it.
        let reqRestart = try await clientA.beginSignIn(mode: .standard)

        // Simulate app process termination before callback arrives: new client instance shares durable storage.
        let clientB = YunleAuthClient(
            config: makeConfig(),
            storage: storage,
            transport: mockHttp.transport(),
            nowMs: { clock.now() }
        )

        let callbackURL = URL(string: "fun.yunle.todo:/oauth/callback?code=code_1&state=\(reqRestart.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!
        let result = await clientB.completeCallback(url: callbackURL)
        let snapshot = try result.get()
        XCTAssertEqual(snapshot.status, .authenticated)
        XCTAssertEqual(snapshot.uid, "uid-1")
        XCTAssertEqual(snapshot.displayName, "YunYou")
        XCTAssertEqual(snapshot.avatarURL, "https://cdn.yunle.fun/a.png")
        XCTAssertNotNil(snapshot.sessionID)

        // Verify token exchange carried matching redirect_uri and resource.
        let tokenReq = try XCTUnwrap(mockHttp.requests.first { $0.url?.path.hasSuffix("/oauth2/token") == true })
        let tokenBody = String(data: tokenReq.httpBody ?? Data(), encoding: .utf8) ?? ""
        XCTAssertTrue(tokenBody.contains("redirect_uri=fun.yunle.todo%3A%2Foauth%2Fcallback"))
        XCTAssertTrue(tokenBody.contains("resource=https%3A%2F%2Ftodo-api.yunle.fun"))

        let token = try await clientB.getAccessToken()
        XCTAssertEqual(token, "at_1")

        // Duplicate callback replay must fail with stateMismatch and keep authenticated session intact.
        let replay = await clientB.completeCallback(url: callbackURL)
        switch replay {
        case .success:
            XCTFail("Expected replay to fail")
        case .failure(let err):
            XCTAssertEqual(err as? YunleAuthError, .stateMismatch)
        }
    }

    func testSubjectValidatorRejectionDoesNotCommitSession() async throws {
        let clock = MutableClock()
        let storage = InMemoryAuthStorage(nowMs: { clock.now() })
        let mockHttp = MockHttpTransport { request in
            if request.url?.path.hasSuffix("/oauth2/token") == true {
                return (200, jsonData([
                    "access_token": "at_1",
                    "refresh_token": "rt_1",
                    "token_type": "Bearer",
                    "expires_in": 300,
                ]))
            }
            return (404, Data())
        }

        let client = YunleAuthClient(
            config: makeConfig(),
            storage: storage,
            transport: mockHttp.transport(),
            subjectValidator: { _ in
                throw YunleAuthError.tokenRequestFailed(status: 403, code: "forbidden", message: "尚未开通云待办权限")
            },
            nowMs: { clock.now() }
        )

        let req = try await client.beginSignIn()
        let callbackURL = URL(string: "fun.yunle.todo:/oauth/callback?code=code_1&state=\(req.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!
        let result = await client.completeCallback(url: callbackURL)
        switch result {
        case .success:
            XCTFail("Expected validator failure")
        case .failure(let error):
            XCTAssertEqual(error as? YunleAuthError, .tokenRequestFailed(status: 403, code: "forbidden", message: "尚未开通云待办权限"))
        }

        let snapshot = await client.currentSnapshot()
        XCTAssertEqual(snapshot.status, .guest)
        XCTAssertNil(try storage.readSession(namespace: "official"))
    }

    func testRefreshForbiddenPreservesSubjectAndRequiresReauthorization() async throws {
        let mock = MockHttpTransport { request in
            guard request.url?.path.hasSuffix("/oauth2/token") == true else {
                return (200, jsonData(["sub": "uid-1"]))
            }
            if String(decoding: request.httpBody ?? Data(), as: UTF8.self).contains("grant_type=refresh_token") {
                return (403, jsonData(["error": "ADMISSION_INCONSISTENT"]))
            }
            return (200, jsonData(["access_token": "at", "refresh_token": "rt", "token_type": "Bearer", "expires_in": 300]))
        }
        let client = YunleAuthClient(config: makeConfig(), storage: InMemoryAuthStorage(), transport: mock.transport())
        let req = try await client.beginSignIn()
        let url = try XCTUnwrap(URL(string: "fun.yunle.todo:/oauth/callback?code=c1&state=\(req.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth"))
        _ = try await client.completeCallback(url: url).get()
        do {
            _ = try await client.getAccessToken(forceRefresh: true)
            XCTFail("Refresh denial must invalidate the token")
        } catch YunleAuthError.reauthRequired {
            let snapshot = await client.currentSnapshot()
            XCTAssertEqual(snapshot.status, .reauthRequired)
            XCTAssertEqual(snapshot.uid, "uid-1")
        }
    }

    func testRefreshTransient503AndNonTerminal400PreserveSessionWhile400InvalidGrantRequiresReauth() async throws {
        let responses: [(Int, Data)] = [
            (503, jsonData(["error": "invalid_grant", "error_description": "db unavailable"])),
            (400, jsonData(["error": "invalid_request", "error_description": "malformed"])),
            (400, jsonData(["error": "invalid_grant", "error_description": "revoked"])),
        ]
        let callCounter = CounterBox()
        let mock = MockHttpTransport { request in
            guard request.url?.path.hasSuffix("/oauth2/token") == true else {
                return (200, jsonData(["sub": "uid-1"]))
            }
            if String(decoding: request.httpBody ?? Data(), as: UTF8.self).contains("grant_type=refresh_token") {
                return responses[callCounter.increment() - 1]
            }
            return (200, jsonData(["access_token": "at", "refresh_token": "rt", "token_type": "Bearer", "expires_in": 300]))
        }
        let client = YunleAuthClient(config: makeConfig(), storage: InMemoryAuthStorage(), transport: mock.transport())
        let req = try await client.beginSignIn()
        let url = try XCTUnwrap(URL(string: "fun.yunle.todo:/oauth/callback?code=c1&state=\(req.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth"))
        _ = try await client.completeCallback(url: url).get()

        do {
            _ = try await client.getAccessToken(forceRefresh: true)
            XCTFail("Expected HTTP 503 failure")
        } catch YunleAuthError.tokenRequestFailed(let status, let code, _) {
            XCTAssertEqual(status, 503)
            XCTAssertEqual(code, "invalid_grant")
            let snapshot = await client.currentSnapshot()
            XCTAssertEqual(snapshot.status, .authenticated)
        }

        do {
            _ = try await client.getAccessToken(forceRefresh: true)
            XCTFail("Expected HTTP 400 invalid_request failure")
        } catch YunleAuthError.tokenRequestFailed(let status, let code, _) {
            XCTAssertEqual(status, 400)
            XCTAssertEqual(code, "invalid_request")
            let snapshot = await client.currentSnapshot()
            XCTAssertEqual(snapshot.status, .authenticated)
        }

        do {
            _ = try await client.getAccessToken(forceRefresh: true)
            XCTFail("Expected HTTP 400 invalid_grant to require reauth")
        } catch YunleAuthError.reauthRequired {
            let snapshot = await client.currentSnapshot()
            XCTAssertEqual(snapshot.status, .reauthRequired)
            XCTAssertEqual(snapshot.uid, "uid-1")
        }
    }

    func testSingleFlightRefreshPreservesSessionIDAndRecoversFromTransientWriteFailure() async throws {
        let clock = MutableClock()
        let storage = InMemoryAuthStorage(nowMs: { clock.now() })
        let refreshCalls = CounterBox()

        let mockHttp = MockHttpTransport { request in
            let path = request.url?.path ?? ""
            if path.hasSuffix("/oauth2/token") {
                let body = String(data: request.httpBody ?? Data(), encoding: .utf8) ?? ""
                if body.contains("grant_type=authorization_code") {
                    return (200, jsonData([
                        "access_token": "at_initial",
                        "refresh_token": "rt_1",
                        "token_type": "Bearer",
                        "expires_in": 60,
                    ]))
                }
                let n = refreshCalls.increment()
                try await Task.sleep(nanoseconds: 30_000_000)
                // Simulate transient read+write outage right as server rotates token.
                storage.readError = YunleAuthError.storageUnavailable("Keychain locked")
                return (200, jsonData([
                    "access_token": "at_rotated_\(n)",
                    "refresh_token": "rt_rotated_\(n)",
                    "token_type": "Bearer",
                    "expires_in": 300,
                ]))
            }
            if path.hasSuffix("/oauth2/userinfo") {
                return (200, jsonData(["sub": "uid-1"]))
            }
            return (404, Data())
        }

        let client = YunleAuthClient(
            config: makeConfig(),
            storage: storage,
            transport: mockHttp.transport(),
            nowMs: { clock.now() }
        )

        let req = try await client.beginSignIn()
        let initialSnapshot = try await client.completeCallback(
            url: URL(string: "fun.yunle.todo:/oauth/callback?code=c1&state=\(req.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!
        ).get()
        let originalSessionID = try XCTUnwrap(initialSnapshot.sessionID)

        // Advance clock past access token expiry (60s).
        clock.advance(byMs: 61_000)

        // Simulate transient storage write failure right during refresh rotation (and read failure triggered on response).
        storage.writeError = YunleAuthError.storageUnavailable("Keychain locked")

        async let t1 = client.getAccessToken()
        async let t2 = client.getAccessToken()
        let (tok1, tok2) = try await (t1, t2)
        XCTAssertEqual(tok1, "at_rotated_1")
        XCTAssertEqual(tok2, "at_rotated_1")
        XCTAssertEqual(refreshCalls.get(), 1, "Single-flight refresh must only invoke token endpoint once")

        // reloadFromStorage while storage is still unavailable must preserve pendingDurableSession.
        await client.reloadFromStorage()
        let duringOutage = await client.currentSnapshot()
        XCTAssertEqual(duringOutage.status, .authenticated)
        XCTAssertEqual(duringOutage.sessionID, originalSessionID, "Ordinary refresh must preserve sessionID")

        // Restore storage and verify pending durable sync flushes rotated refresh token rt_rotated_1.
        storage.writeError = nil
        storage.readError = nil
        _ = try await client.getAccessToken()
        let persisted = try XCTUnwrap(try storage.readSession(namespace: "official"))
        XCTAssertEqual(persisted.refreshToken, "rt_rotated_1")
    }

    func testStaleCallbackCannotCancelNewerSignInFlow() async throws {
        let clock = MutableClock()
        let storage = InMemoryAuthStorage(nowMs: { clock.now() })
        let mockHttp = MockHttpTransport { _ in (404, Data()) }
        let client = YunleAuthClient(
            config: makeConfig(),
            storage: storage,
            transport: mockHttp.transport(),
            nowMs: { clock.now() }
        )

        let req1 = try await client.beginSignIn()
        let req2 = try await client.beginSignIn()

        // Cancel attempt 1; attempt 2 must stay intact in storage.
        await client.cancelSignIn(attemptID: req1.attemptID)
        let staleErrorCallback = URL(string: "fun.yunle.todo:/oauth/callback?error=access_denied&state=\(req1.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!
        let staleResult = await client.completeCallback(url: staleErrorCallback)
        XCTAssertThrowsError(try staleResult.get())

        // Attempt 2's state must still be consumable.
        mockHttp.setHandler { request in
            if request.url?.path.hasSuffix("/oauth2/token") == true {
                return (200, jsonData([
                    "access_token": "at_2",
                    "refresh_token": "rt_2",
                    "token_type": "Bearer",
                    "expires_in": 300,
                ]))
            }
            return (200, jsonData(["sub": "uid-2"]))
        }

        let successCallback = URL(string: "fun.yunle.todo:/oauth/callback?code=c2&state=\(req2.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!
        let finalSnapshot = try await client.completeCallback(url: successCallback, attemptID: req2.attemptID).get()
        XCTAssertEqual(finalSnapshot.status, .authenticated)
        XCTAssertEqual(finalSnapshot.uid, "uid-2")
    }

    func testProfileRefreshTtl401RetryAndInactiveOutcome() async throws {
        let clock = MutableClock()
        let storage = InMemoryAuthStorage(nowMs: { clock.now() })
        let userInfoCalls = CounterBox()

        let mockHttp = MockHttpTransport { request in
            let path = request.url?.path ?? ""
            if path.hasSuffix("/oauth2/token") {
                let body = String(data: request.httpBody ?? Data(), encoding: .utf8) ?? ""
                if body.contains("grant_type=authorization_code") {
                    return (200, jsonData([
                        "access_token": "at_1",
                        "refresh_token": "rt_1",
                        "token_type": "Bearer",
                        "expires_in": 300,
                    ]))
                }
                return (200, jsonData([
                    "access_token": "at_2",
                    "refresh_token": "rt_2",
                    "token_type": "Bearer",
                    "expires_in": 300,
                ]))
            }
            if path.hasSuffix("/oauth2/userinfo") {
                let attempt = userInfoCalls.increment()
                if attempt == 1 {
                    return (200, jsonData(["sub": "uid-1", "name": "Initial"]))
                }
                if attempt == 2 {
                    return (401, Data())
                }
                if attempt == 3 {
                    return (200, jsonData(["sub": "uid-1", "name": "Updated"]))
                }
                return (200, jsonData(["sub": "uid-1", "banned": true]))
            }
            return (404, Data())
        }

        let client = YunleAuthClient(
            config: makeConfig(),
            storage: storage,
            transport: mockHttp.transport(),
            nowMs: { clock.now() }
        )

        let req = try await client.beginSignIn()
        _ = try await client.completeCallback(
            url: URL(string: "fun.yunle.todo:/oauth/callback?code=c1&state=\(req.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!
        ).get()

        // Within 15m TTL: skipped.
        let skipped = await client.refreshProfileIfNeeded()
        XCTAssertEqual(skipped, .skipped)

        // Advance past 15m TTL: 401 triggers single force-refresh retry and updates profile.
        clock.advance(byMs: 16 * 60 * 1000)
        let updated = await client.refreshProfileIfNeeded()
        guard case .updated(let snap) = updated else {
            return XCTFail("Expected .updated, got \(updated)")
        }
        XCTAssertEqual(snap.displayName, "Updated")

        // Next forced refresh gets banned=true -> .inactiveAccount.
        let inactive = await client.refreshProfileIfNeeded(force: true)
        XCTAssertEqual(inactive, .inactiveAccount)
    }

    func testStorageUnavailableDistinguishedFromGuestAndSignOutRevokes() async throws {
        let storage = InMemoryAuthStorage()
        storage.readError = YunleAuthError.storageUnavailable("Keychain locked")

        var config = makeConfig(redirect: .https(URL(string: "https://life.yunle.fun/auth/callback")!))
        config.endpointOverrides.revocationEndpoint = URL(string: "https://auth.yunle.fun/api/auth/oauth2/revoke")

        let revoked = FlagBox()
        let mockHttp = MockHttpTransport { request in
            if request.url?.path.hasSuffix("/oauth2/revoke") == true {
                revoked.set(true)
                return (200, Data())
            }
            if request.url?.path.hasSuffix("/oauth2/token") == true {
                return (200, jsonData([
                    "access_token": "at_1",
                    "refresh_token": "rt_1",
                    "token_type": "Bearer",
                    "expires_in": 300,
                ]))
            }
            return (200, jsonData(["sub": "uid-1"]))
        }

        let client = YunleAuthClient(config: config, storage: storage, transport: mockHttp.transport())
        let initial = await client.currentSnapshot()
        XCTAssertEqual(initial.status, .reauthRequired, "Storage failure must not appear as .guest")
        XCTAssertNotNil(initial.errorMessage)

        storage.readError = nil
        await client.reloadFromStorage()
        let afterReload = await client.currentSnapshot()
        XCTAssertEqual(afterReload.status, .guest)

        let req = try await client.beginSignIn(mode: .switchAccount)
        XCTAssertTrue(req.authorizationURL.absoluteString.contains("prompt=login%20select_account"))
        _ = try await client.completeCallback(
            url: URL(string: "https://life.yunle.fun/auth/callback?code=c1&state=\(req.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!
        ).get()

        let signedOut = await client.signOut(revokeRemote: true)
        XCTAssertTrue(signedOut)
        XCTAssertTrue(revoked.get())
        let guestSnap = await client.currentSnapshot()
        XCTAssertEqual(guestSnap.status, .guest)
    }

    @MainActor
    func testWebAuthSessionCanBeInstantiatedAndCancelledSafely() {
        let presenter = YunleWebAuthSession()
        presenter.cancel()
    }

    func testCancelDuringInFlightExchangePreventsCommit() async throws {
        let storage = InMemoryAuthStorage()
        let mockHttp = MockHttpTransport { request in
            if request.url?.path.hasSuffix("/oauth2/token") == true {
                try await Task.sleep(nanoseconds: 50_000_000)
                return (200, jsonData([
                    "access_token": "at_late",
                    "refresh_token": "rt_late",
                    "token_type": "Bearer",
                    "expires_in": 300,
                ]))
            }
            return (200, jsonData(["sub": "uid-late"]))
        }

        let client = YunleAuthClient(config: makeConfig(), storage: storage, transport: mockHttp.transport())
        let req = try await client.beginSignIn()
        let callbackTask = Task {
            await client.completeCallback(
                url: URL(string: "fun.yunle.todo:/oauth/callback?code=c1&state=\(req.state)&iss=https%3A%2F%2Fauth.yunle.fun%2Fapi%2Fauth")!,
                attemptID: req.attemptID
            )
        }
        try await Task.sleep(nanoseconds: 15_000_000)
        await client.cancelSignIn(attemptID: req.attemptID)
        let result = await callbackTask.value
        XCTAssertThrowsError(try result.get())
        let snap = await client.currentSnapshot()
        XCTAssertEqual(snap.status, .guest)
        XCTAssertNil(try storage.readSession(namespace: "official"))
    }

    func testPkceBase64URLAndSha256Helpers() throws {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        let expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        XCTAssertEqual(try PkceUtils.computeCodeChallenge(verifier), expectedChallenge)
        XCTAssertEqual(PkceUtils.sha256Base64URL(Data(verifier.utf8)), expectedChallenge)

        let raw = Data([0x00, 0xFF, 0x3E, 0x7F, 0x42])
        let encoded = PkceUtils.base64URL(raw)
        XCTAssertFalse(encoded.contains("="))
        XCTAssertEqual(PkceUtils.decodeBase64URL(encoded), raw)

        XCTAssertNil(PkceUtils.decodeBase64URL(""))
        XCTAssertNil(PkceUtils.decodeBase64URL("A"))
        XCTAssertNil(PkceUtils.decodeBase64URL("YQ=="))
        XCTAssertNil(PkceUtils.decodeBase64URL("YQ+a"))
        XCTAssertNil(PkceUtils.decodeBase64URL("YQ/a"))
    }
}
