namespace Yunle.Auth;

public delegate Task<string> SubjectValidatorAsync(
    string accessToken,
    string userInfoSubject,
    CancellationToken cancellationToken);

/// <summary>
/// Single-writer OAuth 2.0 + PKCE session state machine.
/// Serializes refreshes, persists rotated refresh tokens before releasing waiters,
/// and fences late results with a monotonic session generation counter.
/// </summary>
public sealed class YunleAuthClient : IDisposable
{
    private sealed record MemoryAccessToken(string Subject, string SessionId, string Token, long ExpiresAtMs);

    private const long TokenSkewMs = 15_000;

    public YunleAuthConfig Config { get; }

    private readonly IAuthSessionStorage _storage;
    private readonly OAuthHttpClient _httpClient;
    private readonly SubjectValidatorAsync? _subjectValidator;
    private readonly Func<long> _nowMs;
    private readonly SemaphoreSlim _stateLock = new(1, 1);

    private long _sessionGeneration;
    private MemoryAccessToken? _memoryAccessToken;
    private PersistedAuthSession? _activeSession;
    private PersistedAuthSession? _pendingDurableSession;
    private Task<string>? _inFlightRefresh;
    private long _inFlightRefreshGeneration;
    private AuthSnapshot _snapshot = AuthSnapshot.Guest;

    public event EventHandler<AuthSnapshot>? SnapshotChanged;

    public AuthSnapshot CurrentSnapshot => _snapshot;

    public YunleAuthClient(
        YunleAuthConfig config,
        IAuthSessionStorage? storage = null,
        HttpClient? httpClient = null,
        SubjectValidatorAsync? subjectValidator = null,
        Func<long>? nowMs = null)
    {
        Config = config;
        _storage = storage ?? new InMemoryAuthSessionStorage();
        _httpClient = new OAuthHttpClient(config, httpClient ?? new HttpClient());
        _subjectValidator = subjectValidator;
        _nowMs = nowMs ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    public async Task<AuthSnapshot> InitializeAsync(CancellationToken cancellationToken = default)
    {
        await _stateLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await FlushPendingDurableSessionLockedAsync(cancellationToken).ConfigureAwait(false);
            var normalizedIssuer = OAuthProtocol.NormalizeIssuerUrl(Config.IssuerUrl, Config.AllowLocalhostHttp);
            var stored = _pendingDurableSession
                ?? await _storage.LoadSessionAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);
            if (stored is not null
                && string.Equals(stored.Namespace, Config.StorageNamespace, StringComparison.Ordinal)
                && string.Equals(stored.Issuer, normalizedIssuer, StringComparison.Ordinal)
                && string.Equals(stored.ClientId, Config.ClientId.Trim(), StringComparison.Ordinal)
                && string.Equals(stored.Resource, Config.Resource.Trim(), StringComparison.Ordinal))
            {
                var errorMessage = stored.RequiresReauth
                    && _snapshot.Status == AuthSessionStatus.ReauthRequired
                    && string.Equals(_activeSession?.SessionId, stored.SessionId, StringComparison.Ordinal)
                    ? _snapshot.ErrorMessage
                    : null;
                _activeSession = stored;
                SetSnapshot(new AuthSnapshot(
                    stored.RequiresReauth ? AuthSessionStatus.ReauthRequired : AuthSessionStatus.Authenticated,
                    stored.Subject,
                    stored.Profile,
                    errorMessage));
            }
            else
            {
                _activeSession = null;
                SetSnapshot(AuthSnapshot.Guest);
            }

            return _snapshot;
        }
        finally
        {
            _stateLock.Release();
        }
    }

    public async Task<PendingSignInRequest> BeginSignInAsync(
        AuthSignInMode mode = AuthSignInMode.Standard,
        CancellationToken cancellationToken = default)
    {
        await _stateLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            OAuthProtocol.NormalizeIssuerUrl(Config.IssuerUrl, Config.AllowLocalhostHttp);
            var prompt = ResolvePromptTokens(Config.Redirect, mode);

            var attemptId = Guid.NewGuid();
            var state = PkceUtils.GenerateRandomToken(24);
            var nonce = PkceUtils.GenerateRandomToken(24);
            var codeVerifier = PkceUtils.GenerateRandomToken(32);
            var codeChallenge = PkceUtils.ComputeCodeChallenge(codeVerifier);
            var createdAt = _nowMs();
            var expiresAt = createdAt + Math.Max(Config.PendingFlowTtlMs, 30_000);

            var authorizeUri = OAuthProtocol.BuildAuthorizeUri(
                Config,
                state,
                nonce,
                codeChallenge,
                prompt);

            var flow = new PersistedPendingFlow(
                Config.StorageNamespace,
                attemptId,
                Config.Redirect.UriString,
                state,
                nonce,
                codeVerifier,
                createdAt,
                expiresAt,
                mode);

            await _storage.SavePendingFlowAsync(flow, cancellationToken).ConfigureAwait(false);

            return new PendingSignInRequest(
                AttemptId: attemptId,
                AuthorizationUri: authorizeUri,
                Redirect: Config.Redirect,
                RedirectUri: Config.Redirect.UriString,
                State: state,
                Nonce: nonce,
                CodeVerifier: codeVerifier,
                CreatedAtMs: createdAt,
                ExpiresAtMs: expiresAt,
                Mode: mode);
        }
        finally
        {
            _stateLock.Release();
        }
    }

    public async Task CancelSignInAsync(Guid? attemptId = null, CancellationToken cancellationToken = default)
    {
        await _stateLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var pending = await _storage.LoadPendingFlowAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);
            if (pending is not null && (!attemptId.HasValue || pending.AttemptId == attemptId.Value))
                await _storage.DeletePendingFlowAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _stateLock.Release();
        }
    }

    public async Task<AuthSnapshot> CompleteCallbackAsync(
        Uri callbackUri,
        Guid? expectedAttemptId = null,
        CancellationToken cancellationToken = default)
    {
        PersistedPendingFlow pending;
        string normalizedIssuer;

        await _stateLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            normalizedIssuer = OAuthProtocol.NormalizeIssuerUrl(Config.IssuerUrl, Config.AllowLocalhostHttp);
            pending = await _storage.LoadPendingFlowAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false)
                ?? throw new YunleAuthException(YunleAuthErrorCode.FlowNotFound, "未找到待完成的登录会话");

            if (expectedAttemptId.HasValue && pending.AttemptId != expectedAttemptId.Value)
                throw new YunleAuthException(YunleAuthErrorCode.FlowNotFound, "登录尝试已过期或被新请求替代");

            if (_nowMs() > pending.ExpiresAtMs)
            {
                await _storage.DeletePendingFlowAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);
                throw new YunleAuthException(YunleAuthErrorCode.FlowExpired, "登录授权已超时，请重试");
            }

            var parsed = OAuthProtocol.ParseNativeCallbackUri(
                callbackUri.OriginalString,
                Config.Redirect,
                normalizedIssuer,
                Config.RequireIss);

            string code;
            switch (parsed)
            {
                case CallbackParseResult.Failure failure:
                    await _storage.DeletePendingFlowAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);
                    if (failure.Code == YunleAuthErrorCode.ProviderError
                        && string.Equals(failure.OAuthError, "access_denied", StringComparison.OrdinalIgnoreCase))
                    {
                        throw new YunleAuthException(YunleAuthErrorCode.Canceled, failure.Message, oauthError: failure.OAuthError);
                    }
                    throw new YunleAuthException(failure.Code, failure.Message, oauthError: failure.OAuthError);
                case CallbackParseResult.Success success:
                    if (!string.Equals(success.State, pending.State, StringComparison.Ordinal))
                        throw new YunleAuthException(YunleAuthErrorCode.StateMismatch, "回调状态校验失败");
                    code = success.Code;
                    break;
                default:
                    throw new YunleAuthException(YunleAuthErrorCode.InvalidCallback, "回调解析失败");
            }

            // Consume one-use pending flow before exchanging code.
            await _storage.DeletePendingFlowAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);

            var tokens = await _httpClient.ExchangeAuthorizationCodeAsync(
                code,
                pending.RedirectUri,
                pending.CodeVerifier,
                Config.Resource.Trim(),
                cancellationToken).ConfigureAwait(false);

            if (string.IsNullOrWhiteSpace(tokens.RefreshToken))
            {
                throw new YunleAuthException(
                    YunleAuthErrorCode.TokenRequestFailed,
                    "令牌响应缺少 refresh_token");
            }

            var userInfo = await _httpClient.FetchUserInfoAsync(tokens.AccessToken, cancellationToken).ConfigureAwait(false);

            var authoritativeSubject = _subjectValidator is not null
                ? await _subjectValidator(tokens.AccessToken, userInfo.Sub, cancellationToken).ConfigureAwait(false)
                : userInfo.Sub;

            if (string.IsNullOrWhiteSpace(authoritativeSubject))
                throw new YunleAuthException(YunleAuthErrorCode.SubjectMismatch, "无法确认权威账号身份");

            var now = _nowMs();
            var sessionId = Guid.NewGuid().ToString("N");
            var profile = new AuthProfile(authoritativeSubject.Trim(), userInfo.DisplayName, userInfo.AvatarUrl, now);
            var newSession = new PersistedAuthSession(
                Namespace: Config.StorageNamespace,
                Issuer: normalizedIssuer,
                ClientId: Config.ClientId.Trim(),
                Resource: Config.Resource.Trim(),
                SessionId: sessionId,
                Subject: authoritativeSubject.Trim(),
                RefreshToken: tokens.RefreshToken.Trim(),
                Profile: profile,
                UpdatedAtMs: now,
                RequiresReauth: false);

            await _storage.SaveSessionAsync(newSession, cancellationToken).ConfigureAwait(false);

            _sessionGeneration++;
            _inFlightRefresh = null;
            _pendingDurableSession = null;
            _activeSession = newSession;
            _memoryAccessToken = new MemoryAccessToken(
                newSession.Subject,
                newSession.SessionId,
                tokens.AccessToken,
                now + Math.Max(tokens.ExpiresIn, 1) * 1000);

            var snapshot = new AuthSnapshot(AuthSessionStatus.Authenticated, newSession.Subject, profile);
            SetSnapshot(snapshot);
            return snapshot;
        }
        finally
        {
            _stateLock.Release();
        }
    }

    public async Task<string> GetValidAccessTokenAsync(bool forceRefresh = false, CancellationToken cancellationToken = default)
    {
        Task<string> refreshTask;

        await _stateLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await FlushPendingDurableSessionLockedAsync(cancellationToken).ConfigureAwait(false);

            var session = _activeSession
                ?? throw new YunleAuthException(YunleAuthErrorCode.InvalidGrant, "当前未登录");

            if (session.RequiresReauth)
                throw new YunleAuthException(YunleAuthErrorCode.InvalidGrant, "登录已失效，请重新授权");

            var now = _nowMs();
            if (!forceRefresh
                && _memoryAccessToken is { } mem
                && string.Equals(mem.SessionId, session.SessionId, StringComparison.Ordinal)
                && string.Equals(mem.Subject, session.Subject, StringComparison.Ordinal)
                && mem.ExpiresAtMs - TokenSkewMs > now)
            {
                return mem.Token;
            }

            if (_inFlightRefresh is not null && _inFlightRefreshGeneration == _sessionGeneration)
            {
                refreshTask = _inFlightRefresh;
            }
            else
            {
                var capturedGen = _sessionGeneration;
                _inFlightRefreshGeneration = capturedGen;
                _inFlightRefresh = RefreshLockedSessionAsync(session, capturedGen, cancellationToken);
                refreshTask = _inFlightRefresh;
            }
        }
        finally
        {
            _stateLock.Release();
        }

        return await refreshTask.WaitAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task SignOutAsync(bool revokeRemote = true, CancellationToken cancellationToken = default)
    {
        string? refreshTokenToRevoke = null;

        await _stateLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await _storage.DeletePendingFlowAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);
            await _storage.DeleteSessionAsync(Config.StorageNamespace, cancellationToken).ConfigureAwait(false);

            _sessionGeneration++;
            _inFlightRefresh = null;
            _memoryAccessToken = null;
            _pendingDurableSession = null;
            refreshTokenToRevoke = _activeSession?.RefreshToken;
            _activeSession = null;
            SetSnapshot(AuthSnapshot.Guest);
        }
        finally
        {
            _stateLock.Release();
        }

        if (revokeRemote && !string.IsNullOrWhiteSpace(refreshTokenToRevoke))
            await _httpClient.RevokeRefreshTokenBestEffortAsync(refreshTokenToRevoke, cancellationToken).ConfigureAwait(false);
    }

    private async Task FlushPendingDurableSessionLockedAsync(CancellationToken cancellationToken)
    {
        if (_pendingDurableSession is not { } pending)
            return;

        try
        {
            await _storage.SaveSessionAsync(pending, cancellationToken).ConfigureAwait(false);
            if (ReferenceEquals(_pendingDurableSession, pending))
                _pendingDurableSession = null;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            // Keep pending credential in memory so the next operation retries persisting the newest session.
        }
    }

    private async Task<string> RefreshLockedSessionAsync(
        PersistedAuthSession expectedSession,
        long capturedGeneration,
        CancellationToken cancellationToken)
    {
        try
        {
            var tokens = await _httpClient.RefreshAccessTokenAsync(expectedSession.RefreshToken, cancellationToken).ConfigureAwait(false);
            var rotatedRefresh = string.IsNullOrWhiteSpace(tokens.RefreshToken)
                ? expectedSession.RefreshToken
                : tokens.RefreshToken.Trim();

            var now = _nowMs();
            var updatedSession = expectedSession with
            {
                RefreshToken = rotatedRefresh,
                UpdatedAtMs = now,
                RequiresReauth = false,
            };

            await _stateLock.WaitAsync(CancellationToken.None).ConfigureAwait(false);
            try
            {
                if (_sessionGeneration != capturedGeneration
                    || _activeSession is null
                    || !string.Equals(_activeSession.SessionId, expectedSession.SessionId, StringComparison.Ordinal))
                {
                    throw new YunleAuthException(YunleAuthErrorCode.InvalidGrant, "会话在刷新期间已切换或退出");
                }

                // Retain rotated credentials in memory BEFORE attempting durable storage write,
                // so transient storage failures never discard the rotated refresh token.
                _activeSession = updatedSession;
                _memoryAccessToken = new MemoryAccessToken(
                    updatedSession.Subject,
                    updatedSession.SessionId,
                    tokens.AccessToken,
                    now + Math.Max(tokens.ExpiresIn, 1) * 1000);

                try
                {
                    await _storage.SaveSessionAsync(updatedSession, CancellationToken.None).ConfigureAwait(false);
                    _pendingDurableSession = null;
                }
                catch
                {
                    _pendingDurableSession = updatedSession;
                }

                SetSnapshot(new AuthSnapshot(AuthSessionStatus.Authenticated, updatedSession.Subject, updatedSession.Profile));

                return tokens.AccessToken;
            }
            finally
            {
                _stateLock.Release();
            }
        }
        catch (YunleAuthException ex) when (
            ex is { Code: YunleAuthErrorCode.InvalidGrant, HttpStatus: 400 or 401 or 403 }
            || ex is { Code: YunleAuthErrorCode.TokenRequestFailed, HttpStatus: 401 or 403 })
        {
            await _stateLock.WaitAsync(CancellationToken.None).ConfigureAwait(false);
            try
            {
                if (_sessionGeneration == capturedGeneration
                    && _activeSession is not null
                    && string.Equals(_activeSession.SessionId, expectedSession.SessionId, StringComparison.Ordinal))
                {
                    var reauthSession = _activeSession with { RequiresReauth = true, UpdatedAtMs = _nowMs() };
                    _activeSession = reauthSession;
                    _memoryAccessToken = null;
                    try
                    {
                        await _storage.SaveSessionAsync(reauthSession, CancellationToken.None).ConfigureAwait(false);
                        _pendingDurableSession = null;
                    }
                    catch
                    {
                        // Reauth supersedes any prior pending authenticated write even while storage is unavailable.
                        _pendingDurableSession = reauthSession;
                    }
                    SetSnapshot(new AuthSnapshot(AuthSessionStatus.ReauthRequired, reauthSession.Subject, reauthSession.Profile, ex.Message));
                }
            }
            finally
            {
                _stateLock.Release();
            }
            throw;
        }
        finally
        {
            await _stateLock.WaitAsync(CancellationToken.None).ConfigureAwait(false);
            try
            {
                if (_inFlightRefreshGeneration == capturedGeneration)
                    _inFlightRefresh = null;
            }
            finally
            {
                _stateLock.Release();
            }
        }
    }

    private static IReadOnlyList<AuthPromptToken> ResolvePromptTokens(AuthRedirect redirect, AuthSignInMode mode)
    {
        return (redirect, mode) switch
        {
            (AuthRedirect.CustomSchemeRedirect, AuthSignInMode.Standard) => [AuthPromptToken.Consent],
            (AuthRedirect.CustomSchemeRedirect, AuthSignInMode.SwitchAccount) => [AuthPromptToken.Login, AuthPromptToken.Consent, AuthPromptToken.SelectAccount],
            (AuthRedirect.HttpsRedirect, AuthSignInMode.Standard) => [],
            (AuthRedirect.HttpsRedirect, AuthSignInMode.SwitchAccount) => [AuthPromptToken.Login, AuthPromptToken.SelectAccount],
            _ => [AuthPromptToken.Consent],
        };
    }

    private void SetSnapshot(AuthSnapshot next)
    {
        if (Equals(_snapshot, next))
            return;
        _snapshot = next;
        SnapshotChanged?.Invoke(this, next);
    }

    public void Dispose()
    {
        _stateLock.Dispose();
    }
}
