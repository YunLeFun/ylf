package `fun`.yunle.auth

import android.net.Uri
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.UUID

class YunleAuthClient(
    val config: YunleAuthConfig,
    private val storage: AuthSessionStorage,
    private val httpClient: OAuthHttpClient = OAuthHttpClient(config),
    private val subjectValidator: SubjectValidator? = null,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    eagerLoad: Boolean = false,
) {
    private val sessionStateMutex = Mutex()
    private val profileRefreshMutex = Mutex()
    private val refreshScope = CoroutineScope(SupervisorJob() + ioDispatcher)

    private var callbackGeneration: Long = 0L
    private var activeCallbackGeneration: Long? = null
    private var activeAttemptId: String? = null
    private var sessionGeneration: Long = 0L
    private var memoryAccessToken: MemoryAccessToken? = null
    private var activeSessionCache: PersistedAuthSession? = null
    private var pendingDurableSession: PersistedAuthSession? = null
    private var inFlightRefresh: Pair<Long, Deferred<String>>? = null

    private val _snapshot = MutableStateFlow(
        if (eagerLoad) {
            val initial = readInitialState()
            activeSessionCache = initial.session
            initial.snapshot
        } else {
            AuthSnapshot(status = AuthStatus.GUEST)
        },
    )
    val snapshot: StateFlow<AuthSnapshot> = _snapshot.asStateFlow()

    suspend fun initialize(): AuthSnapshot = reloadFromStorage()

    suspend fun beginSignIn(mode: AuthSignInMode = AuthSignInMode.Standard): PendingSignInRequest {
        val normalizedIssuer = OAuthProtocol.normalizeIssuerUrl(config.issuer, config.allowLocalhostHttp)
        val prompts = when (mode) {
            AuthSignInMode.Standard -> config.promptPolicy.standard
            AuthSignInMode.SwitchAccount -> config.promptPolicy.switchAccount
            is AuthSignInMode.Custom -> mode.prompts
        }

        val attemptId = UUID.randomUUID().toString().lowercase()
        val state = PkceUtils.generateRandomToken(24)
        val nonce = PkceUtils.generateRandomToken(24)
        val codeVerifier = PkceUtils.generateRandomToken(32)
        val codeChallenge = PkceUtils.computeCodeChallenge(codeVerifier)

        val authorizationUrl = OAuthProtocol.buildAuthorizeUrl(
            config = config,
            state = state,
            nonce = nonce,
            codeChallenge = codeChallenge,
            prompts = prompts,
        )

        val flow = PendingAuthFlow(
            attemptId = attemptId,
            state = state,
            nonce = nonce,
            codeVerifier = codeVerifier,
            redirectUri = config.redirect.uriString,
            issuer = normalizedIssuer,
            clientId = config.clientId.trim(),
            resource = config.resource.trim(),
            namespace = config.storageNamespace,
            createdAtMs = nowMs(),
        )

        withContext(ioDispatcher) {
            sessionStateMutex.withLock {
                try {
                    storage.writePendingFlow(flow, config.storageNamespace)
                    callbackGeneration += 1L
                    activeAttemptId = attemptId
                } catch (e: Throwable) {
                    _snapshot.value = _snapshot.value.copy(
                        busy = activeCallbackGeneration != null,
                        errorMessage = e.message ?: "无法初始化登录事务",
                    )
                    throw e
                }
            }
        }

        return PendingSignInRequest(
            attemptId = attemptId,
            authorizationUrl = authorizationUrl,
            redirect = config.redirect,
            state = state,
        )
    }

    suspend fun cancelSignIn(attemptId: String? = null) {
        withContext(NonCancellable + ioDispatcher) {
            sessionStateMutex.withLock {
                runCatching { storage.clearPendingFlow(config.storageNamespace, attemptId) }
                if (attemptId == null || activeAttemptId == attemptId) {
                    callbackGeneration += 1L
                    activeCallbackGeneration = null
                    activeAttemptId = null
                    if (_snapshot.value.busy) {
                        _snapshot.value = _snapshot.value.copy(busy = false)
                    }
                }
            }
        }
    }

    suspend fun completeCallback(uri: Uri, attemptId: String? = null): Result<AuthSnapshot> =
        completeCallback(uri.toString(), attemptId)

    suspend fun completeCallback(rawUrl: String, attemptId: String? = null): Result<AuthSnapshot> {
        val expectedIssuer = try {
            OAuthProtocol.normalizeIssuerUrl(config.issuer, config.allowLocalhostHttp)
        } catch (e: Exception) {
            return Result.failure(e)
        }

        val parsed = when (
            val result = OAuthProtocol.parseCallbackUrl(
                rawUrl = rawUrl,
                redirect = config.redirect,
                expectedIssuer = expectedIssuer,
                requireIss = config.requireIss,
            )
        ) {
            is CallbackParseResult.Failure -> {
                withContext(ioDispatcher) {
                    sessionStateMutex.withLock {
                        val failureState = result.state
                        if (failureState != null) {
                            try {
                                val consumed = storage.consumePendingFlow(failureState, config.storageNamespace)
                                if (consumed != null) {
                                    if (activeAttemptId == consumed.attemptId) activeAttemptId = null
                                    activeCallbackGeneration = null
                                    _snapshot.value = _snapshot.value.copy(
                                        busy = false,
                                        errorMessage = result.error.message,
                                    )
                                }
                            } catch (e: Throwable) {
                                activeCallbackGeneration = null
                                _snapshot.value = _snapshot.value.copy(
                                    busy = false,
                                    errorMessage = e.message ?: result.error.message,
                                )
                            }
                        } else if (activeCallbackGeneration == null && !_snapshot.value.busy) {
                            _snapshot.value = _snapshot.value.copy(errorMessage = result.error.message)
                        }
                    }
                }
                return Result.failure(result.error)
            }
            is CallbackParseResult.Success -> result
        }

        val consumedFlow: PendingAuthFlow
        val startGeneration: Long
        try {
            val prepared = withContext(ioDispatcher) {
                sessionStateMutex.withLock {
                    val flow = storage.consumePendingFlow(parsed.state, config.storageNamespace)
                    val normalizedClientId = config.clientId.trim()
                    val normalizedResource = config.resource.trim()
                    val attemptMatches = (attemptId == null) || (flow?.attemptId == attemptId)
                    if (
                        flow == null ||
                        !attemptMatches ||
                        flow.namespace != config.storageNamespace ||
                        flow.issuer != expectedIssuer ||
                        flow.clientId != normalizedClientId ||
                        flow.resource != normalizedResource ||
                        flow.redirectUri != config.redirect.uriString
                    ) {
                        if (activeCallbackGeneration == null && !_snapshot.value.busy) {
                            _snapshot.value = _snapshot.value.copy(
                                errorMessage = YunleAuthException.StateMismatch().message,
                            )
                        }
                        return@withLock null
                    }
                    val gen = callbackGeneration
                    activeCallbackGeneration = gen
                    _snapshot.value = _snapshot.value.copy(busy = true, errorMessage = null)
                    flow to gen
                }
            } ?: return Result.failure(YunleAuthException.StateMismatch())
            consumedFlow = prepared.first
            startGeneration = prepared.second
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            withContext(NonCancellable + ioDispatcher) {
                sessionStateMutex.withLock {
                    activeCallbackGeneration = null
                    _snapshot.value = _snapshot.value.copy(busy = false, errorMessage = e.message)
                }
            }
            return Result.failure(e)
        }

        return try {
            val tokens = httpClient.exchangeAuthorizationCode(
                code = parsed.code,
                redirectUri = consumedFlow.redirectUri,
                codeVerifier = consumedFlow.codeVerifier,
            )

            var resolvedUserInfo: AuthUserInfo? = null
            val resolvedUid = if (subjectValidator != null) {
                subjectValidator.invoke(tokens).trim()
            } else {
                val info = httpClient.fetchUserInfo(tokens.accessToken)
                resolvedUserInfo = info
                info.sub
            }

            if (resolvedUid.isEmpty()) {
                throw YunleAuthException.SubjectMismatch()
            }
            val refreshToken = tokens.refreshToken
                ?: throw YunleAuthException.MissingRefreshToken()

            val sessionId = UUID.randomUUID().toString().lowercase()
            val profileUpdatedAt = if (resolvedUserInfo != null) nowMs() else null
            val newSession = PersistedAuthSession(
                uid = resolvedUid,
                sessionId = sessionId,
                namespace = config.storageNamespace,
                issuer = consumedFlow.issuer,
                clientId = consumedFlow.clientId,
                resource = consumedFlow.resource,
                refreshToken = refreshToken,
                reauthRequired = false,
                updatedAtMs = nowMs(),
                displayName = resolvedUserInfo?.displayName,
                avatarUrl = resolvedUserInfo?.avatarUrl,
                profileUpdatedAtMs = profileUpdatedAt,
            )

            val committedSnapshot = AuthSnapshot(
                status = AuthStatus.AUTHENTICATED,
                uid = resolvedUid,
                sessionId = sessionId,
                displayName = resolvedUserInfo?.displayName,
                avatarUrl = resolvedUserInfo?.avatarUrl,
                profileUpdatedAt = profileUpdatedAt,
            )

            val committedGeneration = withContext(ioDispatcher) {
                sessionStateMutex.withLock {
                    if (callbackGeneration != startGeneration) {
                        return@withLock null
                    }
                    storage.writeSession(newSession, config.storageNamespace)
                    callbackGeneration += 1L
                    activeCallbackGeneration = null
                    activeAttemptId = null
                    sessionGeneration += 1L
                    inFlightRefresh = null
                    activeSessionCache = newSession
                    pendingDurableSession = null
                    memoryAccessToken = MemoryAccessToken(
                        uid = resolvedUid,
                        sessionId = sessionId,
                        token = tokens.accessToken,
                        expiresAtMs = nowMs() + tokens.expiresIn * 1000L,
                    )
                    _snapshot.value = committedSnapshot
                    sessionGeneration
                }
            } ?: return Result.failure(YunleAuthException.SessionSwitched())

            if (resolvedUserInfo == null) {
                val info = try {
                    httpClient.fetchUserInfo(tokens.accessToken).takeIf { it.sub == resolvedUid }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                if (info != null) {
                    val enrichedResult = withContext(ioDispatcher) {
                        sessionStateMutex.withLock {
                            val current = if (sessionGeneration == committedGeneration) {
                                runCatching { activePersistedSessionLocked() }.getOrNull() ?: activeSessionCache
                            } else {
                                null
                            }
                            if (current == null || current.uid != resolvedUid || current.sessionId != sessionId) {
                                return@withLock null
                            }
                            val checkedAt = nowMs()
                            val enriched = current.copy(
                                displayName = info.displayName,
                                avatarUrl = info.avatarUrl,
                                profileUpdatedAtMs = checkedAt,
                            )
                            runCatching { persistSessionLocked(enriched) }
                            val enrichedSnapshot = AuthSnapshot(
                                status = if (enriched.reauthRequired) AuthStatus.REAUTH_REQUIRED else AuthStatus.AUTHENTICATED,
                                uid = resolvedUid,
                                sessionId = sessionId,
                                displayName = enriched.displayName,
                                avatarUrl = enriched.avatarUrl,
                                profileUpdatedAt = checkedAt,
                                busy = activeCallbackGeneration != null,
                                errorMessage = _snapshot.value.errorMessage,
                            )
                            _snapshot.value = enrichedSnapshot
                            enrichedSnapshot
                        }
                    }
                    if (enrichedResult != null) {
                        return Result.success(enrichedResult)
                    }
                }
            }

            Result.success(committedSnapshot)
        } catch (e: CancellationException) {
            withContext(NonCancellable + ioDispatcher) {
                sessionStateMutex.withLock {
                    if (activeCallbackGeneration == startGeneration) {
                        activeCallbackGeneration = null
                        if (activeAttemptId == consumedFlow.attemptId) activeAttemptId = null
                        _snapshot.value = fallbackSnapshotLocked(busy = false, errorMessage = null)
                    }
                }
            }
            throw e
        } catch (e: Exception) {
            withContext(NonCancellable + ioDispatcher) {
                sessionStateMutex.withLock {
                    if (activeCallbackGeneration == startGeneration) {
                        activeCallbackGeneration = null
                        if (activeAttemptId == consumedFlow.attemptId) activeAttemptId = null
                        _snapshot.value = fallbackSnapshotLocked(
                            busy = false,
                            errorMessage = e.message ?: "登录失败，请稍后重试",
                        )
                    }
                }
            }
            Result.failure(e)
        }
    }

    private sealed interface AccessLookup {
        data class Cached(val token: String) : AccessLookup
        data class Flight(
            val deferred: Deferred<String>,
            val uid: String,
            val sessionId: String,
            val generation: Long,
        ) : AccessLookup
    }

    suspend fun getAccessToken(
        forceRefresh: Boolean = false,
        expectedUid: String? = null,
        expectedSessionId: String? = null,
        allowReauthOnFailure: Boolean = true,
    ): String {
        val lookup = withContext(ioDispatcher) {
            sessionStateMutex.withLock {
                runCatching { flushPendingDurableSyncLocked() }
                val session = activePersistedSessionLocked()
                    ?: throw YunleAuthException.ReauthRequired("尚未登录云乐坊账号")
                assertSessionMatches(session, expectedUid, expectedSessionId)
                if (session.reauthRequired || session.refreshToken.isBlank()) {
                    throw YunleAuthException.ReauthRequired()
                }
                val current = memoryAccessToken
                if (
                    !forceRefresh &&
                    current != null &&
                    current.uid == session.uid &&
                    current.sessionId == session.sessionId &&
                    current.expiresAtMs - TOKEN_SKEW_MS > nowMs()
                ) {
                    AccessLookup.Cached(current.token)
                } else {
                    val generation = sessionGeneration
                    val existing = inFlightRefresh?.takeIf { it.first == generation }?.second
                    val deferred = existing ?: refreshScope.async {
                        performRefresh(
                            uid = session.uid,
                            sessionId = session.sessionId,
                            refreshToken = session.refreshToken,
                            generation = generation,
                        )
                    }.also { created ->
                        inFlightRefresh = generation to created
                    }
                    AccessLookup.Flight(
                        deferred = deferred,
                        uid = session.uid,
                        sessionId = session.sessionId,
                        generation = generation,
                    )
                }
            }
        }

        return when (lookup) {
            is AccessLookup.Cached -> lookup.token
            is AccessLookup.Flight -> {
                try {
                    lookup.deferred.await()
                } catch (e: YunleAuthException.TokenRequestFailed) {
                    withContext(NonCancellable + ioDispatcher) {
                        sessionStateMutex.withLock {
                            val currentAfter = runCatching { activePersistedSessionLocked() }.getOrNull()
                                ?: activeSessionCache
                            if (
                                sessionGeneration != lookup.generation ||
                                currentAfter == null ||
                                currentAfter.uid != lookup.uid ||
                                currentAfter.sessionId != lookup.sessionId
                            ) {
                                throw YunleAuthException.SessionSwitched()
                            }
                            if (
                                allowReauthOnFailure &&
                                isTerminalRefreshFailure(e.status, e.code)
                            ) {
                                markReauthRequiredLocked(
                                    errorMessage = e.message,
                                    expectedUid = lookup.uid,
                                    expectedSessionId = lookup.sessionId,
                                )
                                throw YunleAuthException.ReauthRequired(e.message)
                            }
                        }
                    }
                    throw e
                }
            }
        }
    }

    private suspend fun performRefresh(
        uid: String,
        sessionId: String,
        refreshToken: String,
        generation: Long,
    ): String {
        try {
            val refreshed = httpClient.refreshAccessToken(refreshToken)
            return withContext(NonCancellable) {
                sessionStateMutex.withLock {
                    val baseSession = (runCatching { activePersistedSessionLocked() }.getOrNull()) ?: activeSessionCache
                    if (
                        sessionGeneration != generation ||
                        baseSession == null ||
                        baseSession.uid != uid ||
                        baseSession.sessionId != sessionId
                    ) {
                        throw YunleAuthException.SessionSwitched()
                    }
                    val updated = baseSession.copy(
                        refreshToken = refreshed.refreshToken ?: baseSession.refreshToken,
                        reauthRequired = false,
                        updatedAtMs = nowMs(),
                    )
                    activeSessionCache = updated
                    try {
                        storage.writeSession(updated, config.storageNamespace)
                        pendingDurableSession = null
                    } catch (_: Throwable) {
                        pendingDurableSession = updated
                    }
                    memoryAccessToken = MemoryAccessToken(
                        uid = uid,
                        sessionId = sessionId,
                        token = refreshed.accessToken,
                        expiresAtMs = nowMs() + refreshed.expiresIn * 1000L,
                    )
                    _snapshot.value = AuthSnapshot(
                        status = AuthStatus.AUTHENTICATED,
                        uid = uid,
                        sessionId = sessionId,
                        displayName = updated.displayName,
                        avatarUrl = updated.avatarUrl,
                        profileUpdatedAt = updated.profileUpdatedAtMs,
                        busy = activeCallbackGeneration != null,
                        errorMessage = if (activeCallbackGeneration != null) _snapshot.value.errorMessage else null,
                    )
                    refreshed.accessToken
                }
            }
        } finally {
            withContext(NonCancellable) {
                sessionStateMutex.withLock {
                    if (inFlightRefresh?.first == generation) {
                        inFlightRefresh = null
                    }
                }
            }
        }
    }

    suspend fun refreshProfileIfNeeded(force: Boolean = false): AuthProfileRefreshOutcome =
        profileRefreshMutex.withLock {
            val captured = withContext(ioDispatcher) {
                sessionStateMutex.withLock {
                    runCatching { flushPendingDurableSyncLocked() }
                    val session = runCatching { activePersistedSessionLocked() }.getOrNull() ?: return@withLock null
                    if (session.reauthRequired || session.refreshToken.isBlank()) return@withLock null
                    val updatedAt = session.profileUpdatedAtMs
                    val age = if (updatedAt != null) nowMs() - updatedAt else Long.MAX_VALUE
                    if (!force && updatedAt != null && age in 0 until PROFILE_TTL_MS) {
                        return@withLock null
                    }
                    Triple(session.uid, session.sessionId, sessionGeneration)
                }
            } ?: return@withLock AuthProfileRefreshOutcome.Skipped

            val (capturedUid, capturedSessionId, capturedGeneration) = captured

            val info = try {
                val initialToken = getAccessToken(
                    expectedUid = capturedUid,
                    expectedSessionId = capturedSessionId,
                    allowReauthOnFailure = false,
                )
                try {
                    httpClient.fetchUserInfo(initialToken)
                } catch (e: YunleAuthException.TokenRequestFailed) {
                    if (e.status != 401) throw e
                    val isSameGen = sessionStateMutex.withLock { sessionGeneration == capturedGeneration }
                    if (!isSameGen) return@withLock AuthProfileRefreshOutcome.PreservedOnTransientError
                    val refreshedToken = getAccessToken(
                        forceRefresh = true,
                        expectedUid = capturedUid,
                        expectedSessionId = capturedSessionId,
                        allowReauthOnFailure = false,
                    )
                    httpClient.fetchUserInfo(refreshedToken)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: YunleAuthException.InactiveAccount) {
                return@withLock AuthProfileRefreshOutcome.InactiveAccount
            } catch (_: Exception) {
                return@withLock AuthProfileRefreshOutcome.PreservedOnTransientError
            }

            if (info.sub != capturedUid) {
                return@withLock AuthProfileRefreshOutcome.SubjectMismatch(expected = capturedUid, actual = info.sub)
            }

            withContext(ioDispatcher) {
                sessionStateMutex.withLock {
                    val latest = if (sessionGeneration == capturedGeneration) {
                        runCatching { activePersistedSessionLocked() }.getOrNull() ?: activeSessionCache
                    } else {
                        null
                    }
                    if (latest == null || latest.uid != capturedUid || latest.sessionId != capturedSessionId) {
                        return@withLock AuthProfileRefreshOutcome.PreservedOnTransientError
                    }

                    val nextDisplayName = if (info.hasProfileClaims) info.displayName else latest.displayName
                    val nextAvatarUrl = if (info.hasProfileClaims) {
                        if (info.pictureRejected) latest.avatarUrl else info.avatarUrl
                    } else {
                        latest.avatarUrl
                    }
                    val checkedAt = nowMs()
                    val updated = latest.copy(
                        displayName = nextDisplayName,
                        avatarUrl = nextAvatarUrl,
                        profileUpdatedAtMs = checkedAt,
                    )
                    runCatching { persistSessionLocked(updated) }

                    val snap = AuthSnapshot(
                        status = if (updated.reauthRequired) AuthStatus.REAUTH_REQUIRED else AuthStatus.AUTHENTICATED,
                        uid = updated.uid,
                        sessionId = updated.sessionId,
                        displayName = nextDisplayName,
                        avatarUrl = nextAvatarUrl,
                        profileUpdatedAt = checkedAt,
                        busy = activeCallbackGeneration != null,
                        errorMessage = _snapshot.value.errorMessage,
                    )
                    _snapshot.value = snap
                    AuthProfileRefreshOutcome.Updated(snap)
                }
            }
        }

    suspend fun markReauthRequired(
        errorMessage: String? = null,
        expectedUid: String? = null,
        expectedSessionId: String? = null,
    ) {
        withContext(NonCancellable + ioDispatcher) {
            sessionStateMutex.withLock {
                markReauthRequiredLocked(errorMessage, expectedUid, expectedSessionId)
            }
        }
    }

    suspend fun reloadFromStorage(): AuthSnapshot = withContext(ioDispatcher) {
        sessionStateMutex.withLock {
            runCatching { flushPendingDurableSyncLocked() }
            pendingDurableSession?.let { pending ->
                activeSessionCache = pending
                val snap = snapshotFromSession(pending)
                _snapshot.value = snap
                return@withLock snap
            }
            val state = readInitialState()
            activeSessionCache = state.session
            _snapshot.value = state.snapshot
            state.snapshot
        }
    }

    suspend fun clearError() {
        sessionStateMutex.withLock {
            _snapshot.value = _snapshot.value.copy(errorMessage = null)
        }
    }

    suspend fun setBusy(busy: Boolean) {
        sessionStateMutex.withLock {
            _snapshot.value = _snapshot.value.copy(busy = busy || activeCallbackGeneration != null)
        }
    }

    suspend fun setAuthError(message: String?) {
        sessionStateMutex.withLock {
            _snapshot.value = _snapshot.value.copy(
                busy = activeCallbackGeneration != null,
                errorMessage = message,
            )
        }
    }

    suspend fun signOut(revokeRemote: Boolean = false): Boolean {
        val previousRefreshToken = withContext(NonCancellable + ioDispatcher) {
            sessionStateMutex.withLock {
                val token = runCatching { activePersistedSessionLocked()?.refreshToken }.getOrNull()
                    ?: activeSessionCache?.refreshToken
                try {
                    storage.writeSession(null, config.storageNamespace)
                    storage.clearPendingFlow(config.storageNamespace, null)
                } catch (e: Throwable) {
                    _snapshot.value = _snapshot.value.copy(
                        busy = activeCallbackGeneration != null,
                        errorMessage = e.message ?: "安全凭据清理失败",
                    )
                    return@withLock null to false
                }
                activeSessionCache = null
                pendingDurableSession = null
                callbackGeneration += 1L
                activeCallbackGeneration = null
                activeAttemptId = null
                sessionGeneration += 1L
                inFlightRefresh = null
                memoryAccessToken = null
                _snapshot.value = AuthSnapshot(status = AuthStatus.GUEST, uid = null, sessionId = null)
                token to true
            }
        }
        if (!previousRefreshToken.second) return false

        val refreshToken = previousRefreshToken.first
        if (revokeRemote && !refreshToken.isNullOrBlank()) {
            return runCatching {
                httpClient.revokeToken(refreshToken, "refresh_token")
                true
            }.getOrDefault(false)
        }
        return true
    }

    private fun isTerminalRefreshFailure(status: Int, code: String): Boolean {
        if (status == 401 || status == 403) return true
        if (status != 400) return false
        return when (code.trim().lowercase()) {
            "invalid_grant", "invalid_token", "unauthorized_client", "invalid_client" -> true
            else -> false
        }
    }

    private fun markReauthRequiredLocked(
        errorMessage: String?,
        expectedUid: String?,
        expectedSessionId: String?,
    ) {
        val existing = runCatching { activePersistedSessionLocked() }.getOrNull() ?: activeSessionCache ?: return
        if (expectedUid != null && existing.uid != expectedUid) return
        if (expectedSessionId != null && existing.sessionId != expectedSessionId) return

        val updated = existing.copy(reauthRequired = true, updatedAtMs = nowMs())
        runCatching { persistSessionLocked(updated) }
        memoryAccessToken = null
        _snapshot.value = AuthSnapshot(
            status = AuthStatus.REAUTH_REQUIRED,
            uid = existing.uid,
            sessionId = existing.sessionId,
            displayName = existing.displayName,
            avatarUrl = existing.avatarUrl,
            profileUpdatedAt = existing.profileUpdatedAtMs,
            busy = false,
            errorMessage = errorMessage,
        )
    }

    private fun flushPendingDurableSyncLocked() {
        val pending = pendingDurableSession ?: return
        storage.writeSession(pending, config.storageNamespace)
        if (pendingDurableSession == pending) {
            pendingDurableSession = null
        }
    }

    private fun persistSessionLocked(session: PersistedAuthSession) {
        activeSessionCache = session
        try {
            storage.writeSession(session, config.storageNamespace)
            pendingDurableSession = null
        } catch (e: Throwable) {
            pendingDurableSession = session
            throw e
        }
    }

    private fun activePersistedSessionLocked(): PersistedAuthSession? {
        pendingDurableSession?.let {
            if (it.namespace == config.storageNamespace) return it
        }
        val loaded = readMatchingSession()
        activeSessionCache = loaded
        return loaded
    }

    private fun fallbackSnapshotLocked(busy: Boolean, errorMessage: String?): AuthSnapshot {
        pendingDurableSession?.let { pending ->
            return snapshotFromSession(pending).copy(busy = busy, errorMessage = errorMessage)
        }
        val state = readInitialState()
        activeSessionCache = state.session
        return state.snapshot.copy(
            busy = busy,
            errorMessage = errorMessage ?: state.snapshot.errorMessage,
        )
    }

    private fun assertSessionMatches(
        session: PersistedAuthSession,
        expectedUid: String?,
        expectedSessionId: String?,
    ) {
        if (expectedUid != null && session.uid != expectedUid) {
            throw YunleAuthException.SessionSwitched()
        }
        if (expectedSessionId != null && session.sessionId != expectedSessionId) {
            throw YunleAuthException.SessionSwitched()
        }
    }

    private fun readMatchingSession(): PersistedAuthSession? {
        val persisted = storage.readSession(config.storageNamespace) ?: return null
        val expectedIssuer = runCatching {
            OAuthProtocol.normalizeIssuerUrl(config.issuer, config.allowLocalhostHttp)
        }.getOrDefault(config.issuer)
        val expectedClientId = config.clientId.trim()
        val expectedResource = config.resource.trim()

        if (
            persisted.namespace != config.storageNamespace ||
            persisted.issuer != expectedIssuer ||
            persisted.clientId != expectedClientId ||
            persisted.resource != expectedResource
        ) {
            return null
        }
        return persisted
    }

    private fun snapshotFromSession(persisted: PersistedAuthSession): AuthSnapshot =
        if (persisted.reauthRequired || persisted.refreshToken.isBlank()) {
            AuthSnapshot(
                status = AuthStatus.REAUTH_REQUIRED,
                uid = persisted.uid,
                sessionId = persisted.sessionId,
                displayName = persisted.displayName,
                avatarUrl = persisted.avatarUrl,
                profileUpdatedAt = persisted.profileUpdatedAtMs,
            )
        } else {
            AuthSnapshot(
                status = AuthStatus.AUTHENTICATED,
                uid = persisted.uid,
                sessionId = persisted.sessionId,
                displayName = persisted.displayName,
                avatarUrl = persisted.avatarUrl,
                profileUpdatedAt = persisted.profileUpdatedAtMs,
            )
        }

    private fun readInitialState(): InitialState = try {
        val persisted = readMatchingSession()
        if (persisted == null) {
            InitialState(null, AuthSnapshot(status = AuthStatus.GUEST))
        } else {
            InitialState(persisted, snapshotFromSession(persisted))
        }
    } catch (e: Throwable) {
        InitialState(
            null,
            AuthSnapshot(
                status = AuthStatus.REAUTH_REQUIRED,
                uid = null,
                sessionId = null,
                busy = false,
                errorMessage = e.message ?: "无法读取安全登录凭据",
            ),
        )
    }

    private data class InitialState(
        val session: PersistedAuthSession?,
        val snapshot: AuthSnapshot,
    )

    private data class MemoryAccessToken(
        val uid: String,
        val sessionId: String,
        val token: String,
        val expiresAtMs: Long,
    )

    companion object {
        private const val TOKEN_SKEW_MS = 15_000L
        private const val PROFILE_TTL_MS = 15 * 60 * 1000L
    }
}
