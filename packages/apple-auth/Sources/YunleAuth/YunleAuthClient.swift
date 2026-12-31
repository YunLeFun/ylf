import Foundation

/// Single-writer session state machine and OAuth 2.0 Authorization Code + PKCE client.
///
/// Concurrency & Extension invariant: Only one designated owner (typically the host app)
/// should mutate or refresh credentials for a given `storageNamespace`. App Extensions
/// (Widgets / Share) should only read snapshots/non-credential state so concurrent token
/// refreshes cannot race against rotating refresh tokens.
public actor YunleAuthClient {
    private struct MemoryAccessToken: Sendable {
        let uid: String
        let sessionID: String
        let token: String
        let expiresAtMs: Int64
    }

    private static let tokenSkewMs: Int64 = 15_000
    private static let profileTTLMs: Int64 = 15 * 60 * 1000

    public nonisolated let config: YunleAuthConfig

    private let storage: any AuthSessionStorage
    private let httpClient: OAuthHttpClient
    private let subjectValidator: SubjectValidator?
    private let nowMs: @Sendable () -> Int64

    private var callbackGeneration: Int64 = 0
    private var activeCallbackGeneration: Int64?
    private var activeAttemptID: UUID?
    private var sessionGeneration: Int64 = 0
    private var memoryAccessToken: MemoryAccessToken?
    private var activeSessionCache: PersistedAuthSession?
    private var pendingDurableSession: PersistedAuthSession?
    private var inFlightRefresh: (generation: Int64, task: Task<String, Error>)?
    private var inFlightProfileRefresh: (generation: Int64, task: Task<AuthProfileRefreshOutcome, Never>)?
    private var _snapshot: AuthSnapshot
    private var snapshotContinuations: [UUID: AsyncStream<AuthSnapshot>.Continuation] = [:]

    public init(
        config: YunleAuthConfig,
        storage: (any AuthSessionStorage)? = nil,
        transport: AuthHttpTransport? = nil,
        subjectValidator: SubjectValidator? = nil,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        loadOnInit: Bool = true
    ) {
        self.config = config
        let resolvedStorage: any AuthSessionStorage = storage ?? KeychainAuthStorage(
            service: config.keychainService ?? Bundle.main.bundleIdentifier ?? "fun.yunle.auth",
            accessGroup: config.keychainAccessGroup,
            useDataProtectionKeychain: config.useDataProtectionKeychain,
            nowMs: nowMs
        )
        self.storage = resolvedStorage
        self.httpClient = OAuthHttpClient(config: config, transport: transport)
        self.subjectValidator = subjectValidator
        self.nowMs = nowMs
        if loadOnInit {
            let initial = Self.readInitialState(storage: resolvedStorage, config: config)
            self.activeSessionCache = initial.session
            self._snapshot = initial.snapshot
        } else {
            self.activeSessionCache = nil
            self._snapshot = AuthSnapshot(status: .guest)
        }
    }

    @discardableResult
    public func initialize() -> AuthSnapshot {
        reloadFromStorage()
        return _snapshot
    }

    public func currentSnapshot() -> AuthSnapshot {
        _snapshot
    }

    public func snapshots() -> AsyncStream<AuthSnapshot> {
        let id = UUID()
        return AsyncStream { continuation in
            continuation.yield(_snapshot)
            snapshotContinuations[id] = continuation
            continuation.onTermination = { [weak self] _ in
                Task {
                    await self?.removeContinuation(id: id)
                }
            }
        }
    }

    private func removeContinuation(id: UUID) {
        snapshotContinuations.removeValue(forKey: id)
    }

    public func beginSignIn(mode: AuthSignInMode = .standard) throws -> PendingSignInRequest {
        let normalizedIssuer = try OAuthProtocol.normalizeIssuerURL(
            config.issuerURL,
            allowLocalhostHttp: config.allowLocalhostHttp
        )
        let prompt: [AuthPromptToken]
        switch mode {
        case .standard:
            prompt = config.promptPolicy.standard
        case .switchAccount:
            prompt = config.promptPolicy.switchAccount
        case .custom(let tokens):
            prompt = tokens
        }

        let attemptID = UUID()
        let state = try PkceUtils.generateRandomToken(byteCount: 24)
        let nonce = try PkceUtils.generateRandomToken(byteCount: 24)
        let codeVerifier = try PkceUtils.generateRandomToken(byteCount: 32)
        let codeChallenge = try PkceUtils.computeCodeChallenge(codeVerifier)

        let url = try OAuthProtocol.buildAuthorizeURL(
            config: config,
            state: state,
            nonce: nonce,
            codeChallenge: codeChallenge,
            prompt: prompt
        )

        let flow = PendingAuthFlow(
            attemptID: attemptID,
            state: state,
            nonce: nonce,
            codeVerifier: codeVerifier,
            redirectURI: config.redirect.uriString,
            issuer: normalizedIssuer,
            clientID: config.clientID.trimmingCharacters(in: .whitespacesAndNewlines),
            resource: config.resource.trimmingCharacters(in: .whitespacesAndNewlines),
            namespace: config.storageNamespace,
            createdAtMs: nowMs()
        )

        do {
            try storage.writePendingFlow(flow, namespace: config.storageNamespace)
            callbackGeneration += 1
            activeAttemptID = attemptID
        } catch {
            let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            publishSnapshot(withPatch(_snapshot, busy: false, errorMessage: .set(message)))
            throw error
        }

        return PendingSignInRequest(
            attemptID: attemptID,
            authorizationURL: url,
            redirect: config.redirect,
            state: state
        )
    }

    public func cancelSignIn(attemptID: UUID? = nil) {
        try? storage.clearPendingFlow(namespace: config.storageNamespace, attemptID: attemptID)
        if attemptID == nil || activeAttemptID == attemptID {
            callbackGeneration += 1
            activeCallbackGeneration = nil
            activeAttemptID = nil
            if _snapshot.busy {
                publishSnapshot(withPatch(_snapshot, busy: false))
            }
        }
    }

    @discardableResult
    public func completeCallback(url: URL, attemptID: UUID? = nil) async -> Result<AuthSnapshot, Error> {
        let expectedIssuer: String
        do {
            expectedIssuer = try OAuthProtocol.normalizeIssuerURL(
                config.issuerURL,
                allowLocalhostHttp: config.allowLocalhostHttp
            )
        } catch {
            return .failure(error)
        }

        let parsed = OAuthProtocol.parseCallbackURL(
            url,
            redirect: config.redirect,
            expectedIssuer: expectedIssuer,
            requireIss: config.requireIss
        )

        switch parsed {
        case .failure(let parseError, let failureState):
            if let failureState {
                do {
                    if let consumed = try storage.consumePendingFlow(state: failureState, namespace: config.storageNamespace) {
                        if activeAttemptID == consumed.attemptID {
                            activeAttemptID = nil
                        }
                        activeCallbackGeneration = nil
                        publishSnapshot(withPatch(_snapshot, busy: false, errorMessage: .set(parseError.localizedDescription)))
                    }
                } catch {
                    activeCallbackGeneration = nil
                    publishSnapshot(withPatch(_snapshot, busy: false, errorMessage: .set(error.localizedDescription)))
                }
            } else if activeCallbackGeneration == nil && !_snapshot.busy {
                publishSnapshot(withPatch(_snapshot, errorMessage: .set(parseError.localizedDescription)))
            }
            return .failure(parseError)

        case .success(let code, let state, _):
            let consumed: PendingAuthFlow
            do {
                guard let flow = try storage.consumePendingFlow(state: state, namespace: config.storageNamespace) else {
                    if activeCallbackGeneration == nil && !_snapshot.busy {
                        publishSnapshot(withPatch(_snapshot, errorMessage: .set(YunleAuthError.stateMismatch.localizedDescription)))
                    }
                    return .failure(YunleAuthError.stateMismatch)
                }

                let normalizedClientID = config.clientID.trimmingCharacters(in: .whitespacesAndNewlines)
                let normalizedResource = config.resource.trimmingCharacters(in: .whitespacesAndNewlines)
                let attemptMatches = (attemptID == nil) || (flow.attemptID == attemptID)

                guard attemptMatches,
                      flow.namespace == config.storageNamespace,
                      flow.issuer == expectedIssuer,
                      flow.clientID == normalizedClientID,
                      flow.resource == normalizedResource,
                      flow.redirectURI == config.redirect.uriString
                else {
                    if activeCallbackGeneration == nil && !_snapshot.busy {
                        publishSnapshot(withPatch(_snapshot, errorMessage: .set(YunleAuthError.stateMismatch.localizedDescription)))
                    }
                    return .failure(YunleAuthError.stateMismatch)
                }
                consumed = flow
            } catch {
                activeCallbackGeneration = nil
                publishSnapshot(withPatch(_snapshot, busy: false, errorMessage: .set(error.localizedDescription)))
                return .failure(error)
            }

            let startGeneration = callbackGeneration
            activeCallbackGeneration = startGeneration
            publishSnapshot(withPatch(_snapshot, busy: true, errorMessage: .set(nil)))

            do {
                let tokens = try await httpClient.exchangeAuthorizationCode(
                    code: code,
                    redirectURI: consumed.redirectURI,
                    codeVerifier: consumed.codeVerifier
                )

                let resolvedUID: String
                var resolvedUserInfo: AuthUserInfo?
                if let subjectValidator {
                    resolvedUID = try await subjectValidator(tokens).trimmingCharacters(in: .whitespacesAndNewlines)
                } else {
                    let info = try await httpClient.fetchUserInfo(accessToken: tokens.accessToken)
                    resolvedUserInfo = info
                    resolvedUID = info.sub
                }

                guard !resolvedUID.isEmpty else {
                    throw YunleAuthError.subjectMismatch
                }
                guard let refreshToken = tokens.refreshToken, !refreshToken.isEmpty else {
                    throw YunleAuthError.missingRefreshToken
                }

                if callbackGeneration != startGeneration {
                    return .failure(YunleAuthError.sessionSwitched)
                }

                let sessionID = UUID().uuidString.lowercased()
                let profileUpdatedAt = resolvedUserInfo != nil ? nowMs() : nil
                let newSession = PersistedAuthSession(
                    uid: resolvedUID,
                    sessionID: sessionID,
                    namespace: config.storageNamespace,
                    issuer: consumed.issuer,
                    clientID: consumed.clientID,
                    resource: consumed.resource,
                    refreshToken: refreshToken,
                    reauthRequired: false,
                    updatedAtMs: nowMs(),
                    displayName: resolvedUserInfo?.displayName,
                    avatarURL: resolvedUserInfo?.avatarURL,
                    profileUpdatedAtMs: profileUpdatedAt
                )

                try storage.writeSession(newSession, namespace: config.storageNamespace)
                activeSessionCache = newSession
                pendingDurableSession = nil

                callbackGeneration += 1
                activeCallbackGeneration = nil
                activeAttemptID = nil
                sessionGeneration += 1
                let committedGeneration = sessionGeneration
                inFlightRefresh = nil
                inFlightProfileRefresh = nil
                memoryAccessToken = MemoryAccessToken(
                    uid: resolvedUID,
                    sessionID: sessionID,
                    token: tokens.accessToken,
                    expiresAtMs: nowMs() + tokens.expiresIn * 1000
                )

                let committedSnapshot = AuthSnapshot(
                    status: .authenticated,
                    uid: resolvedUID,
                    sessionID: sessionID,
                    displayName: resolvedUserInfo?.displayName,
                    avatarURL: resolvedUserInfo?.avatarURL,
                    profileUpdatedAt: profileUpdatedAt
                )
                publishSnapshot(committedSnapshot)

                if resolvedUserInfo == nil,
                   let info = try? await httpClient.fetchUserInfo(accessToken: tokens.accessToken),
                   info.sub == resolvedUID,
                   sessionGeneration == committedGeneration,
                   let current = try? activePersistedSession(),
                   current.uid == resolvedUID,
                   current.sessionID == sessionID
                {
                    let checkedAt = nowMs()
                    var enriched = current
                    enriched.displayName = info.displayName
                    enriched.avatarURL = info.avatarURL
                    enriched.profileUpdatedAtMs = checkedAt
                    try? persistSession(enriched)

                    let enrichedSnapshot = AuthSnapshot(
                        status: enriched.reauthRequired ? .reauthRequired : .authenticated,
                        uid: resolvedUID,
                        sessionID: sessionID,
                        displayName: enriched.displayName,
                        avatarURL: enriched.avatarURL,
                        profileUpdatedAt: checkedAt,
                        busy: activeCallbackGeneration != nil,
                        errorMessage: _snapshot.errorMessage
                    )
                    publishSnapshot(enrichedSnapshot)
                    return .success(enrichedSnapshot)
                }

                return .success(committedSnapshot)
            } catch {
                if activeCallbackGeneration == startGeneration {
                    activeCallbackGeneration = nil
                    if activeAttemptID == consumed.attemptID {
                        activeAttemptID = nil
                    }
                    var fallback = Self.readInitialSnapshot(storage: storage, config: config)
                    fallback.busy = false
                    fallback.errorMessage = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
                    publishSnapshot(fallback)
                }
                return .failure(error)
            }
        }
    }

    public func getAccessToken(
        forceRefresh: Bool = false,
        expectedUID: String? = nil,
        expectedSessionID: String? = nil,
        allowReauthOnFailure: Bool = true
    ) async throws -> String {
        try? flushPendingDurableSyncIfNeeded()

        guard let session = try activePersistedSession() else {
            throw YunleAuthError.reauthRequired(message: "尚未登录云乐坊账号")
        }
        try assertSessionMatches(session, expectedUID: expectedUID, expectedSessionID: expectedSessionID)
        if session.reauthRequired || session.refreshToken.isEmpty {
            throw YunleAuthError.reauthRequired(message: "需要重新授权云乐坊账号")
        }

        if !forceRefresh,
           let current = memoryAccessToken,
           current.uid == session.uid,
           current.sessionID == session.sessionID,
           current.expiresAtMs - Self.tokenSkewMs > nowMs()
        {
            return current.token
        }

        let generation = sessionGeneration
        let task: Task<String, Error>
        if let existing = inFlightRefresh, existing.generation == generation {
            task = existing.task
        } else {
            let uid = session.uid
            let sessionID = session.sessionID
            let refreshToken = session.refreshToken
            let refreshTask = Task<String, Error> {
                try await self.performRefresh(
                    uid: uid,
                    sessionID: sessionID,
                    refreshToken: refreshToken,
                    generation: generation
                )
            }
            inFlightRefresh = (generation: generation, task: refreshTask)
            task = refreshTask
        }

        do {
            return try await task.value
        } catch let authError as YunleAuthError {
            let currentAfter = try? activePersistedSession()
            guard sessionGeneration == generation,
                  let currentAfter,
                  currentAfter.uid == session.uid,
                  currentAfter.sessionID == session.sessionID
            else {
                throw YunleAuthError.sessionSwitched
            }
            if case .tokenRequestFailed(let status, let code, let message) = authError,
               allowReauthOnFailure,
               Self.isTerminalRefreshFailure(status: status, code: code)
            {
                markReauthRequiredLocked(
                    errorMessage: message,
                    expectedUID: session.uid,
                    expectedSessionID: session.sessionID
                )
                throw YunleAuthError.reauthRequired(message: message)
            }
            throw authError
        }
    }

    private func performRefresh(
        uid: String,
        sessionID: String,
        refreshToken: String,
        generation: Int64
    ) async throws -> String {
        defer {
            if inFlightRefresh?.generation == generation {
                inFlightRefresh = nil
            }
        }

        let refreshed = try await httpClient.refreshAccessToken(refreshToken: refreshToken)
        let baseSession = (try? activePersistedSession()) ?? activeSessionCache
        guard sessionGeneration == generation,
              let currentAfter = baseSession,
              currentAfter.uid == uid,
              currentAfter.sessionID == sessionID
        else {
            throw YunleAuthError.sessionSwitched
        }

        var updated = currentAfter
        updated.refreshToken = refreshed.refreshToken ?? currentAfter.refreshToken
        updated.reauthRequired = false
        updated.updatedAtMs = nowMs()
        activeSessionCache = updated

        // Retain rotated credential in memory even if durable Keychain write temporarily fails,
        // so the next call flushes the new refresh token instead of reusing a revoked token.
        do {
            try storage.writeSession(updated, namespace: config.storageNamespace)
            pendingDurableSession = nil
        } catch {
            pendingDurableSession = updated
        }

        memoryAccessToken = MemoryAccessToken(
            uid: uid,
            sessionID: sessionID,
            token: refreshed.accessToken,
            expiresAtMs: nowMs() + refreshed.expiresIn * 1000
        )

        publishSnapshot(
            AuthSnapshot(
                status: .authenticated,
                uid: uid,
                sessionID: sessionID,
                displayName: updated.displayName,
                avatarURL: updated.avatarURL,
                profileUpdatedAt: updated.profileUpdatedAtMs,
                busy: activeCallbackGeneration != nil,
                errorMessage: activeCallbackGeneration != nil ? _snapshot.errorMessage : nil
            )
        )
        return refreshed.accessToken
    }

    @discardableResult
    public func refreshProfileIfNeeded(force: Bool = false) async -> AuthProfileRefreshOutcome {
        try? flushPendingDurableSyncIfNeeded()

        guard let session = try? activePersistedSession(),
              !session.reauthRequired,
              !session.refreshToken.isEmpty
        else {
            return .skipped
        }
        if !force, let updatedAt = session.profileUpdatedAtMs {
            let age = nowMs() - updatedAt
            if age >= 0 && age < Self.profileTTLMs {
                return .skipped
            }
        }
        if let existing = inFlightProfileRefresh, existing.generation == sessionGeneration {
            return await existing.task.value
        }

        let uid = session.uid
        let sessionID = session.sessionID
        let generation = sessionGeneration
        let task = Task<AuthProfileRefreshOutcome, Never> {
            await self.performProfileRefresh(uid: uid, sessionID: sessionID, generation: generation)
        }
        inFlightProfileRefresh = (generation: generation, task: task)
        return await task.value
    }

    private func performProfileRefresh(
        uid: String,
        sessionID: String,
        generation: Int64
    ) async -> AuthProfileRefreshOutcome {
        defer {
            if inFlightProfileRefresh?.generation == generation {
                inFlightProfileRefresh = nil
            }
        }

        do {
            let initialToken = try await getAccessToken(
                expectedUID: uid,
                expectedSessionID: sessionID,
                allowReauthOnFailure: false
            )
            let info: AuthUserInfo
            do {
                info = try await httpClient.fetchUserInfo(accessToken: initialToken)
            } catch YunleAuthError.tokenRequestFailed(let status, _, _) where status == 401 {
                guard sessionGeneration == generation else {
                    return .preservedOnTransientError
                }
                let refreshedToken = try await getAccessToken(
                    forceRefresh: true,
                    expectedUID: uid,
                    expectedSessionID: sessionID,
                    allowReauthOnFailure: false
                )
                info = try await httpClient.fetchUserInfo(accessToken: refreshedToken)
            }

            if info.sub != uid {
                return .subjectMismatch(expected: uid, actual: info.sub)
            }

            guard sessionGeneration == generation,
                  let current = try? activePersistedSession(),
                  current.uid == uid,
                  current.sessionID == sessionID
            else {
                return .preservedOnTransientError
            }

            let nextDisplayName = info.hasProfileClaims ? info.displayName : current.displayName
            let nextAvatarURL: String?
            if info.hasProfileClaims {
                nextAvatarURL = info.pictureRejected ? current.avatarURL : info.avatarURL
            } else {
                nextAvatarURL = current.avatarURL
            }
            let checkedAt = nowMs()

            var updated = current
            updated.displayName = nextDisplayName
            updated.avatarURL = nextAvatarURL
            updated.profileUpdatedAtMs = checkedAt
            try? persistSession(updated)

            let updatedSnapshot = AuthSnapshot(
                status: updated.reauthRequired ? .reauthRequired : .authenticated,
                uid: updated.uid,
                sessionID: updated.sessionID,
                displayName: nextDisplayName,
                avatarURL: nextAvatarURL,
                profileUpdatedAt: checkedAt,
                busy: activeCallbackGeneration != nil,
                errorMessage: _snapshot.errorMessage
            )
            publishSnapshot(updatedSnapshot)
            return .updated(updatedSnapshot)
        } catch YunleAuthError.inactiveAccount {
            return .inactiveAccount
        } catch {
            return .preservedOnTransientError
        }
    }

    public func markReauthRequired(
        errorMessage: String? = nil,
        expectedUID: String? = nil,
        expectedSessionID: String? = nil
    ) {
        markReauthRequiredLocked(
            errorMessage: errorMessage,
            expectedUID: expectedUID,
            expectedSessionID: expectedSessionID
        )
    }

    public func reloadFromStorage() {
        try? flushPendingDurableSyncIfNeeded()
        if let pendingDurableSession {
            activeSessionCache = pendingDurableSession
            publishSnapshot(Self.snapshot(from: pendingDurableSession))
            return
        }
        let state = Self.readInitialState(storage: storage, config: config)
        activeSessionCache = state.session
        publishSnapshot(state.snapshot)
    }

    public func clearError() {
        publishSnapshot(withPatch(_snapshot, errorMessage: .set(nil)))
    }

    public func setBusy(_ busy: Bool) {
        let effectiveBusy = busy || activeCallbackGeneration != nil
        publishSnapshot(withPatch(_snapshot, busy: effectiveBusy))
    }

    public func setAuthError(_ message: String?) {
        publishSnapshot(withPatch(_snapshot, busy: activeCallbackGeneration != nil, errorMessage: .set(message)))
    }

    /// Performs local sign-out first, then optionally performs best-effort RFC 7009 token revocation.
    /// Returns `true` when local credential removal succeeded (and if `revokeRemote` is true, when remote revocation did not fail).
    @discardableResult
    public func signOut(revokeRemote: Bool = false) async -> Bool {
        let previousRefreshToken = (try? activePersistedSession())?.refreshToken

        do {
            try storage.writeSession(nil, namespace: config.storageNamespace)
            try storage.clearPendingFlow(namespace: config.storageNamespace, attemptID: nil)
        } catch {
            publishSnapshot(withPatch(
                _snapshot,
                busy: activeCallbackGeneration != nil,
                errorMessage: .set((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
            ))
            return false
        }

        activeSessionCache = nil
        pendingDurableSession = nil
        callbackGeneration += 1
        activeCallbackGeneration = nil
        activeAttemptID = nil
        sessionGeneration += 1
        memoryAccessToken = nil
        inFlightRefresh = nil
        inFlightProfileRefresh = nil
        publishSnapshot(AuthSnapshot(status: .guest, uid: nil, sessionID: nil))

        if revokeRemote, let previousRefreshToken, !previousRefreshToken.isEmpty {
            do {
                try await httpClient.revokeToken(token: previousRefreshToken, tokenTypeHint: "refresh_token")
            } catch {
                return false
            }
        }
        return true
    }

    private static func isTerminalRefreshFailure(status: Int, code: String) -> Bool {
        if status == 401 || status == 403 {
            return true
        }
        guard status == 400 else { return false }
        switch code.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "invalid_grant", "invalid_token", "unauthorized_client", "invalid_client":
            return true
        default:
            return false
        }
    }

    private func markReauthRequiredLocked(
        errorMessage: String?,
        expectedUID: String?,
        expectedSessionID: String?
    ) {
        guard let existing = try? activePersistedSession() else { return }
        if let expectedUID, existing.uid != expectedUID { return }
        if let expectedSessionID, existing.sessionID != expectedSessionID { return }
        memoryAccessToken = nil
        var updated = existing
        updated.reauthRequired = true
        updated.updatedAtMs = nowMs()
        try? persistSession(updated)
        publishSnapshot(
            AuthSnapshot(
                status: .reauthRequired,
                uid: existing.uid,
                sessionID: existing.sessionID,
                displayName: existing.displayName,
                avatarURL: existing.avatarURL,
                profileUpdatedAt: existing.profileUpdatedAtMs,
                busy: false,
                errorMessage: errorMessage
            )
        )
    }

    private func flushPendingDurableSyncIfNeeded() throws {
        if let pendingDurableSession {
            try storage.writeSession(pendingDurableSession, namespace: config.storageNamespace)
            self.pendingDurableSession = nil
        }
    }

    private func persistSession(_ session: PersistedAuthSession) throws {
        activeSessionCache = session
        do {
            try storage.writeSession(session, namespace: config.storageNamespace)
            pendingDurableSession = nil
        } catch {
            pendingDurableSession = session
            throw error
        }
    }

    private func activePersistedSession() throws -> PersistedAuthSession? {
        if let pendingDurableSession, pendingDurableSession.namespace == config.storageNamespace {
            return pendingDurableSession
        }
        let loaded = try Self.readMatchingSession(storage: storage, config: config)
        activeSessionCache = loaded
        return loaded
    }

    private func assertSessionMatches(
        _ session: PersistedAuthSession,
        expectedUID: String?,
        expectedSessionID: String?
    ) throws {
        if let expectedUID, session.uid != expectedUID {
            throw YunleAuthError.sessionSwitched
        }
        if let expectedSessionID, session.sessionID != expectedSessionID {
            throw YunleAuthError.sessionSwitched
        }
    }

    private func publishSnapshot(_ next: AuthSnapshot) {
        _snapshot = next
        for continuation in snapshotContinuations.values {
            continuation.yield(next)
        }
    }

    private static func readMatchingSession(
        storage: any AuthSessionStorage,
        config: YunleAuthConfig
    ) throws -> PersistedAuthSession? {
        guard let persisted = try storage.readSession(namespace: config.storageNamespace) else {
            return nil
        }
        let expectedIssuer = (try? OAuthProtocol.normalizeIssuerURL(
            config.issuerURL,
            allowLocalhostHttp: config.allowLocalhostHttp
        )) ?? config.issuerURL
        let expectedClientID = config.clientID.trimmingCharacters(in: .whitespacesAndNewlines)
        let expectedResource = config.resource.trimmingCharacters(in: .whitespacesAndNewlines)

        guard persisted.namespace == config.storageNamespace,
              persisted.issuer == expectedIssuer,
              persisted.clientID == expectedClientID,
              persisted.resource == expectedResource
        else {
            return nil
        }
        return persisted
    }

    private static func snapshot(from persisted: PersistedAuthSession) -> AuthSnapshot {
        if persisted.reauthRequired || persisted.refreshToken.isEmpty {
            return AuthSnapshot(
                status: .reauthRequired,
                uid: persisted.uid,
                sessionID: persisted.sessionID,
                displayName: persisted.displayName,
                avatarURL: persisted.avatarURL,
                profileUpdatedAt: persisted.profileUpdatedAtMs
            )
        }
        return AuthSnapshot(
            status: .authenticated,
            uid: persisted.uid,
            sessionID: persisted.sessionID,
            displayName: persisted.displayName,
            avatarURL: persisted.avatarURL,
            profileUpdatedAt: persisted.profileUpdatedAtMs
        )
    }

    private static func readInitialState(
        storage: any AuthSessionStorage,
        config: YunleAuthConfig
    ) -> (session: PersistedAuthSession?, snapshot: AuthSnapshot) {
        do {
            guard let persisted = try readMatchingSession(storage: storage, config: config) else {
                return (nil, AuthSnapshot(status: .guest))
            }
            return (persisted, snapshot(from: persisted))
        } catch {
            return (
                nil,
                AuthSnapshot(
                    status: .reauthRequired,
                    uid: nil,
                    sessionID: nil,
                    busy: false,
                    errorMessage: (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
                )
            )
        }
    }

    private static func readInitialSnapshot(
        storage: any AuthSessionStorage,
        config: YunleAuthConfig
    ) -> AuthSnapshot {
        readInitialState(storage: storage, config: config).snapshot
    }

    private enum OptionalPatch<T> {
        case unchanged
        case set(T)
    }

    private func withPatch(
        _ base: AuthSnapshot,
        busy: Bool? = nil,
        errorMessage: OptionalPatch<String?> = .unchanged
    ) -> AuthSnapshot {
        var copy = base
        if let busy { copy.busy = busy }
        if case .set(let value) = errorMessage {
            copy.errorMessage = value
        }
        return copy
    }
}
