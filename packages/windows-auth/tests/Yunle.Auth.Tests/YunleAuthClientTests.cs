using System.Net;
using System.Text;
using System.Text.Json;
using Xunit;

namespace Yunle.Auth.Tests;

public sealed class YunleAuthClientTests
{
    private static YunleAuthConfig CreateTestConfig() => new()
    {
        ClientId = "todo-windows",
        Redirect = AuthRedirect.CustomScheme("fun.yunle.todo.windows", "/oauth/callback"),
        Resource = "https://todo-api.yunle.fun",
        Scopes = ["openid", "profile", "offline_access", "todos:read", "todos:write"],
        StorageNamespace = "todo.windows.official",
        IssuerUrl = "https://auth.yunle.fun/api/auth",
    };

    private sealed class StubHttpMessageHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> handler) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            handler(request);
    }

    private sealed class FakeDpopSigner : IDpopProofSigner
    {
        public int ProofCount { get; private set; }

        public ValueTask<JsonElement> GetPublicJwkAsync(CancellationToken cancellationToken = default)
        {
            using var doc = JsonDocument.Parse("""{"kty":"EC","crv":"P-256","x":"abc","y":"def"}""");
            return ValueTask.FromResult(doc.RootElement.Clone());
        }

        public ValueTask<string> CreateProofAsync(string htm, Uri htu, string? nonce = null, CancellationToken cancellationToken = default)
        {
            ProofCount++;
            return ValueTask.FromResult($"dpop-proof-{ProofCount}-{htm}");
        }
    }

    [Theory]
    [InlineData(HttpStatusCode.Forbidden, AuthSessionStatus.ReauthRequired)]
    [InlineData(HttpStatusCode.Unauthorized, AuthSessionStatus.ReauthRequired)]
    [InlineData(HttpStatusCode.ServiceUnavailable, AuthSessionStatus.Authenticated)]
    public async Task RefreshDenialKeepsSubjectAndDistinguishesOutage(HttpStatusCode status, AuthSessionStatus expected)
    {
        var storage = new InMemoryAuthSessionStorage();
        var config = CreateTestConfig();
        await storage.SaveSessionAsync(new PersistedAuthSession(
            Namespace: config.StorageNamespace, Issuer: config.IssuerUrl, ClientId: config.ClientId,
            Resource: config.Resource, SessionId: "s1", Subject: "uid-1", RefreshToken: "test",
            Profile: new AuthProfile("uid-1", "Tester", null, 1_700_000_000_000), UpdatedAtMs: 1_700_000_000_000));
        using var http = new HttpClient(new StubHttpMessageHandler(_ =>
            Task.FromResult(new HttpResponseMessage(status) {
                Content = new StringContent("""{"error":"ADMISSION_INCONSISTENT"}"""),
            })));
        using var client = new YunleAuthClient(config, storage, http);
        await client.InitializeAsync();
        var error = await Assert.ThrowsAsync<YunleAuthException>(() => client.GetValidAccessTokenAsync());
        Assert.Equal("ADMISSION_INCONSISTENT", error.OAuthError);
        Assert.Equal(expected, client.CurrentSnapshot.Status);
        Assert.Equal("uid-1", client.CurrentSnapshot.Subject);
        Assert.Equal(expected, (await client.InitializeAsync()).Status);
    }

    [Fact]
    public async Task ConcurrentRefreshPersistsRotatedTokenBeforeReleasingWaiters()
    {
        var tokenRequests = 0;
        var storage = new InMemoryAuthSessionStorage();
        long now = 1_700_000_000_000;

        await storage.SaveSessionAsync(new PersistedAuthSession(
            Namespace: "todo.windows.official",
            Issuer: "https://auth.yunle.fun/api/auth",
            ClientId: "todo-windows",
            Resource: "https://todo-api.yunle.fun",
            SessionId: "sess-1",
            Subject: "uid-1",
            RefreshToken: "rt-initial",
            Profile: new AuthProfile("uid-1", "Tester", null, now),
            UpdatedAtMs: now));

        var refreshEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var allowRefreshFinish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        using var httpClient = new HttpClient(new StubHttpMessageHandler(async req =>
        {
            if (req.RequestUri!.AbsolutePath.EndsWith("/oauth2/token", StringComparison.Ordinal))
            {
                Interlocked.Increment(ref tokenRequests);
                refreshEntered.TrySetResult();
                await allowRefreshFinish.Task;
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        """{"access_token":"at-new","refresh_token":"rt-rotated","expires_in":300}""",
                        Encoding.UTF8,
                        "application/json"),
                };
            }
            throw new InvalidOperationException($"Unexpected URI: {req.RequestUri}");
        }));

        using var client = new YunleAuthClient(CreateTestConfig(), storage, httpClient, nowMs: () => now);
        await client.InitializeAsync();

        var t1 = client.GetValidAccessTokenAsync();
        await refreshEntered.Task;
        var t2 = client.GetValidAccessTokenAsync();
        allowRefreshFinish.SetResult();

        var results = await Task.WhenAll(t1, t2);
        Assert.Equal("at-new", results[0]);
        Assert.Equal("at-new", results[1]);
        Assert.Equal(1, tokenRequests);

        var persisted = await storage.LoadSessionAsync("todo.windows.official");
        Assert.NotNull(persisted);
        Assert.Equal("rt-rotated", persisted!.RefreshToken);
    }

    [Fact]
    public async Task SignOutDuringInFlightRefreshFencesLateTokenCommit()
    {
        var storage = new InMemoryAuthSessionStorage();
        long now = 1_700_000_000_000;

        await storage.SaveSessionAsync(new PersistedAuthSession(
            Namespace: "todo.windows.official",
            Issuer: "https://auth.yunle.fun/api/auth",
            ClientId: "todo-windows",
            Resource: "https://todo-api.yunle.fun",
            SessionId: "sess-1",
            Subject: "uid-1",
            RefreshToken: "rt-initial",
            Profile: new AuthProfile("uid-1", "Tester", null, now),
            UpdatedAtMs: now));

        var refreshEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var allowRefreshFinish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        using var httpClient = new HttpClient(new StubHttpMessageHandler(async req =>
        {
            if (req.RequestUri!.AbsolutePath.EndsWith("/oauth2/token", StringComparison.Ordinal))
            {
                refreshEntered.TrySetResult();
                await allowRefreshFinish.Task;
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        """{"access_token":"at-stale","refresh_token":"rt-stale","expires_in":300}""",
                        Encoding.UTF8,
                        "application/json"),
                };
            }
            return new HttpResponseMessage(HttpStatusCode.OK);
        }));

        using var client = new YunleAuthClient(CreateTestConfig(), storage, httpClient, nowMs: () => now);
        await client.InitializeAsync();

        var refreshTask = client.GetValidAccessTokenAsync();
        await refreshEntered.Task;
        await client.SignOutAsync(revokeRemote: false);
        allowRefreshFinish.SetResult();

        await Assert.ThrowsAsync<YunleAuthException>(() => refreshTask);
        Assert.Equal(AuthSessionStatus.Guest, client.CurrentSnapshot.Status);
        Assert.Null(await storage.LoadSessionAsync("todo.windows.official"));
    }

    [Fact]
    public async Task SwitchAccountFailurePreservesExistingAuthenticatedSession()
    {
        var storage = new InMemoryAuthSessionStorage();
        long now = 1_700_000_000_000;

        await storage.SaveSessionAsync(new PersistedAuthSession(
            Namespace: "todo.windows.official",
            Issuer: "https://auth.yunle.fun/api/auth",
            ClientId: "todo-windows",
            Resource: "https://todo-api.yunle.fun",
            SessionId: "sess-1",
            Subject: "uid-original",
            RefreshToken: "rt-original",
            Profile: new AuthProfile("uid-original", "Original", null, now),
            UpdatedAtMs: now));

        using var httpClient = new HttpClient(new StubHttpMessageHandler(req =>
        {
            if (req.RequestUri!.AbsolutePath.EndsWith("/oauth2/token", StringComparison.Ordinal))
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        """{"access_token":"at-2","refresh_token":"rt-2","expires_in":300}""",
                        Encoding.UTF8,
                        "application/json"),
                });
            }
            if (req.RequestUri!.AbsolutePath.EndsWith("/oauth2/userinfo", StringComparison.Ordinal))
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"sub":"uid-new","name":"New"}""", Encoding.UTF8, "application/json"),
                });
            }
            throw new InvalidOperationException($"Unexpected URI: {req.RequestUri}");
        }));

        using var client = new YunleAuthClient(
            CreateTestConfig(),
            storage,
            httpClient,
            subjectValidator: (_, _, _) => throw new YunleAuthException(YunleAuthErrorCode.SubjectMismatch, "Subject probe denied"),
            nowMs: () => now);
        await client.InitializeAsync();

        var pending = await client.BeginSignInAsync(AuthSignInMode.SwitchAccount);
        var callbackUri = new Uri($"fun.yunle.todo.windows:/oauth/callback?code=c1&state={Uri.EscapeDataString(pending.State)}&iss={Uri.EscapeDataString("https://auth.yunle.fun/api/auth")}");

        var ex = await Assert.ThrowsAsync<YunleAuthException>(() => client.CompleteCallbackAsync(callbackUri, pending.AttemptId));
        Assert.Equal(YunleAuthErrorCode.SubjectMismatch, ex.Code);
        Assert.Equal(AuthSessionStatus.Authenticated, client.CurrentSnapshot.Status);
        Assert.Equal("uid-original", client.CurrentSnapshot.Subject);
    }

    [Fact]
    public void AccountClientStepUpStripsOfflineAccessAndEnforcesPlatformResource()
    {
        var accountClient = new YunleAccountClient(CreateTestConfig());
        var req = accountClient.BeginStepUpAuthorization(["openid", "offline_access", "account:deletion:write"]);

        Assert.DoesNotContain("offline_access", req.Scopes);
        Assert.Equal(YunleAccountClient.DefaultPlatformApiOrigin, req.Resource);
        Assert.Contains("prompt=login%20consent", req.AuthorizationUri.Query);
        Assert.Contains("max_age=300", req.AuthorizationUri.Query);
    }

    [Fact]
    public async Task DesktopDeviceGrantClientSendsDpopProofForStartAndRefresh()
    {
        var seenMethods = new List<(string Action, string Dpop)>();
        using var httpClient = new HttpClient(new StubHttpMessageHandler(async req =>
        {
            var body = await req.Content!.ReadAsStringAsync();
            using var doc = JsonDocument.Parse(body);
            var action = doc.RootElement.GetProperty("action").GetString()!;
            var dpop = req.Headers.GetValues("DPoP").Single();
            seenMethods.Add((action, dpop));

            if (action == "startDeviceAuth")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        """{"deviceCode":"dc-1","userCode":"ABCD-1234","verificationUri":"https://www.yunle.fun/device","expiresIn":600,"interval":5}""",
                        Encoding.UTF8,
                        "application/json"),
                };
            }

            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    """{"status":"approved","accessToken":"ent-1","deviceRefreshToken":"drt-2","scopes":["membership:read"]}""",
                    Encoding.UTF8,
                    "application/json"),
            };
        }));

        var signer = new FakeDpopSigner();
        var grantClient = new DesktopDeviceGrantClient(
            new DesktopDeviceGrantConfig
            {
                ClientId = "skykeeper-desktop",
                Scopes = ["membership:read"],
                DeviceName = "Windows Workstation",
            },
            signer,
            httpClient);

        var start = await grantClient.StartDeviceAuthAsync();
        Assert.Equal("dc-1", start.DeviceCode);

        var refreshed = await grantClient.RefreshEntitlementAsync("drt-1");
        Assert.Equal("ent-1", refreshed.AccessToken);
        Assert.Equal(2, seenMethods.Count);
        Assert.Equal("startDeviceAuth", seenMethods[0].Action);
        Assert.Equal("refreshEntitlement", seenMethods[1].Action);
    }

    [Fact]
    public async Task UsageValidatesAccountAndCursor()
    {
        using var http = new HttpClient(new StubHttpMessageHandler(req => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(req.RequestUri!.AbsolutePath.EndsWith("summary") ? """{"uid":"u","schemaVersion":1,"business":"todo","period":{"kind":"month","timeZone":"Asia/Shanghai","startAt":1,"endAt":2},"aiPoints":{"chargedMicroPoints":30,"refundedMicroPoints":10,"netChargedMicroPoints":20,"transactionCount":2}}""" : """{"uid":"u","schemaVersion":1,"business":"todo","items":[{"id":"i","type":"refund","scope":"s","taskId":null,"appId":"todo","chargedMicroPoints":-10,"availableDelta":10,"createdAt":1}],"nextCursor":"next"}"""),
        })));
        var client = new YunleAccountClient(CreateTestConfig(), httpClient: http);
        Assert.Equal(20L, (await client.FetchUsageSummaryAsync("test", "u")).AiPoints.NetChargedMicroPoints);
        Assert.Equal(-10L, (await client.ListUsageTransactionsAsync("test", "u")).Items.Single().ChargedMicroPoints);
        await Assert.ThrowsAsync<InvalidDataException>(() => client.ListUsageTransactionsAsync("test", "u", "next"));
        await Assert.ThrowsAsync<InvalidDataException>(() => client.FetchUsageSummaryAsync("test", "other"));
    }

    [Fact]
    public async Task ReadOnlyBalancesCheckIdentity()
    {
        using var http = new HttpClient(new StubHttpMessageHandler(req =>
        {
            Assert.Equal("/v1/account/balances", req.RequestUri?.AbsolutePath);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""{"uid":"u","coin":0,"availableMicroPoints":301}"""),
            });
        }));
        var client = new YunleAccountClient(CreateTestConfig(), httpClient: http);
        Assert.Equal(301L, (await client.FetchBalancesAsync("test", "u")).AvailableMicroPoints);
        await Assert.ThrowsAsync<InvalidDataException>(() => client.FetchBalancesAsync("test", "other"));
    }

    [Fact]
    public async Task FetchAccountSnapshotAsync_ParsesMemberFreeAndHttpErrors()
    {
        var nextStatus = HttpStatusCode.OK;
        var nextBody = """{"coin":88,"membership":{"isActive":true,"level":"pro","expireAt":1800000000000}}""";
        using var httpClient = new HttpClient(new StubHttpMessageHandler(request =>
        {
            Assert.Equal(HttpMethod.Get, request.Method);
            Assert.Equal("https://api.yunle.fun/v1/account/me", request.RequestUri?.ToString());
            Assert.Equal("Bearer", request.Headers.Authorization?.Scheme);
            Assert.Equal("token-win", request.Headers.Authorization?.Parameter);
            return Task.FromResult(new HttpResponseMessage(nextStatus)
            {
                Content = new StringContent(nextBody, Encoding.UTF8, "application/json"),
            });
        }));

        var accountClient = new YunleAccountClient(CreateTestConfig(), httpClient: httpClient);

        var member = await accountClient.FetchAccountSnapshotAsync("token-win");
        Assert.Equal(88, member.Coin);
        Assert.True(member.Membership.IsActive);
        Assert.Equal("pro", member.Membership.Level);
        Assert.Equal(1800000000000, member.Membership.ExpireAt);

        nextBody = """{"coin":0,"membership":{"isActive":false,"level":null,"expireAt":null}}""";
        var free = await accountClient.FetchAccountSnapshotAsync("token-win");
        Assert.False(free.Membership.IsActive);
        Assert.Null(free.Membership.Level);
        Assert.Null(free.Membership.ExpireAt);

        nextStatus = HttpStatusCode.Unauthorized;
        nextBody = """{"error":"unauthorized","code":"invalid_token"}""";
        var ex = await Assert.ThrowsAsync<YunleAccountDeletionException>(() => accountClient.FetchAccountSnapshotAsync("token-win"));
        Assert.Equal(AccountDeletionErrorKind.HttpError, ex.Kind);
        Assert.Equal(401, ex.HttpStatus);
        Assert.Equal("invalid_token", ex.ErrorCode);
    }

    private sealed class FaultyAuthSessionStorage : IAuthSessionStorage
    {
        private readonly InMemoryAuthSessionStorage _inner = new();
        public bool FailSaves { get; set; }
        public bool FailDelete { get; set; }
        public List<string> SavedRefreshTokens { get; } = [];
        public List<bool> SavedReauthFlags { get; } = [];

        public Task<PersistedAuthSession?> LoadSessionAsync(string ns, CancellationToken ct = default) =>
            _inner.LoadSessionAsync(ns, ct);

        public Task SaveSessionAsync(PersistedAuthSession session, CancellationToken ct = default)
        {
            if (FailSaves)
                throw new IOException("transient storage failure");
            SavedRefreshTokens.Add(session.RefreshToken);
            SavedReauthFlags.Add(session.RequiresReauth);
            return _inner.SaveSessionAsync(session, ct);
        }

        public Task DeleteSessionAsync(string ns, CancellationToken ct = default)
        {
            if (FailDelete)
                throw new IOException("transient delete failure");
            return _inner.DeleteSessionAsync(ns, ct);
        }

        public Task<PersistedPendingFlow?> LoadPendingFlowAsync(string ns, CancellationToken ct = default) =>
            _inner.LoadPendingFlowAsync(ns, ct);

        public Task SavePendingFlowAsync(PersistedPendingFlow flow, CancellationToken ct = default) =>
            _inner.SavePendingFlowAsync(flow, ct);

        public Task DeletePendingFlowAsync(string ns, CancellationToken ct = default) =>
            _inner.DeletePendingFlowAsync(ns, ct);
    }

    [Fact]
    public async Task TransientSaveFailureRetainsNewestRotatedTokenAndFlushesLater()
    {
        var storage = new FaultyAuthSessionStorage();
        var config = CreateTestConfig();
        long now = 1_700_000_000_000;
        await storage.SaveSessionAsync(new PersistedAuthSession(
            config.StorageNamespace, config.IssuerUrl, config.ClientId, config.Resource,
            "s1", "uid-1", "rt-1", new AuthProfile("uid-1", "Tester", null, now), now));

        var sentRefreshTokens = new List<string>();
        var step = 0;
        using var http = new HttpClient(new StubHttpMessageHandler(async req =>
        {
            var body = await req.Content!.ReadAsStringAsync();
            var rt = body.Split('&').First(p => p.StartsWith("refresh_token=")).Split('=')[1];
            sentRefreshTokens.Add(rt);
            step++;
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    $$"""{"access_token":"at-{{step + 1}}","refresh_token":"rt-{{step + 1}}","expires_in":300}""",
                    Encoding.UTF8, "application/json"),
            };
        }));

        using var client = new YunleAuthClient(config, storage, http, nowMs: () => now);
        await client.InitializeAsync();

        // Keep storage unavailable through both rotations and verify durable state remains stale (rt-1).
        storage.FailSaves = true;
        Assert.Equal("at-2", await client.GetValidAccessTokenAsync(forceRefresh: true));
        Assert.Equal("rt-1", (await storage.LoadSessionAsync(config.StorageNamespace))?.RefreshToken);
        Assert.Equal("at-3", await client.GetValidAccessTokenAsync(forceRefresh: true));
        Assert.Equal("rt-1", (await storage.LoadSessionAsync(config.StorageNamespace))?.RefreshToken);
        Assert.Equal(["rt-1", "rt-2"], sentRefreshTokens);

        // Reinitializing while storage is still unavailable must keep rt-3 authoritative instead of reverting to rt-1.
        await client.InitializeAsync();
        Assert.Equal(AuthSessionStatus.Authenticated, client.CurrentSnapshot.Status);

        // Failed SignOut while authenticated must preserve the cached access token and pending rotated refresh token.
        storage.FailDelete = true;
        await Assert.ThrowsAsync<IOException>(() => client.SignOutAsync(revokeRemote: false));
        Assert.Equal(AuthSessionStatus.Authenticated, client.CurrentSnapshot.Status);
        Assert.Equal("at-3", await client.GetValidAccessTokenAsync(forceRefresh: false));
        storage.FailDelete = false;

        // Storage recovers; next call flushes rt-3 without re-rotating.
        storage.FailSaves = false;
        Assert.Equal("at-3", await client.GetValidAccessTokenAsync(forceRefresh: false));
        var persisted = await storage.LoadSessionAsync(config.StorageNamespace);
        Assert.Equal("rt-3", persisted?.RefreshToken);
    }

    [Fact]
    public async Task PendingWriteCannotResurrectAfterSignOutOrReauth()
    {
        var storage = new FaultyAuthSessionStorage();
        var config = CreateTestConfig();
        long now = 1_700_000_000_000;
        await storage.SaveSessionAsync(new PersistedAuthSession(
            config.StorageNamespace, config.IssuerUrl, config.ClientId, config.Resource,
            "s1", "uid-1", "rt-1", new AuthProfile("uid-1", "Tester", null, now), now));

        var refreshCount = 0;
        using var http = new HttpClient(new StubHttpMessageHandler(_ =>
        {
            refreshCount++;
            if (refreshCount == 1)
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"access_token":"at-2","refresh_token":"rt-2","expires_in":300}""", Encoding.UTF8, "application/json"),
                });
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent("""{"error":"invalid_grant","error_description":"session not found"}""", Encoding.UTF8, "application/json"),
            });
        }));

        using var client = new YunleAuthClient(config, storage, http, nowMs: () => now);
        await client.InitializeAsync();

        // Keep storage failing across both rt-2 rotation and subsequent terminal reauth failure.
        storage.FailSaves = true;
        Assert.Equal("at-2", await client.GetValidAccessTokenAsync(forceRefresh: true));
        Assert.Equal("rt-1", (await storage.LoadSessionAsync(config.StorageNamespace))?.RefreshToken);

        await Assert.ThrowsAsync<YunleAuthException>(() => client.GetValidAccessTokenAsync(forceRefresh: true));
        Assert.Equal(AuthSessionStatus.ReauthRequired, client.CurrentSnapshot.Status);
        Assert.False((await storage.LoadSessionAsync(config.StorageNamespace))?.RequiresReauth);

        // Reinitializing while storage is still unavailable must keep ReauthRequired authoritative.
        await client.InitializeAsync();
        Assert.Equal(AuthSessionStatus.ReauthRequired, client.CurrentSnapshot.Status);

        // Failed SignOut preserves state.
        storage.FailDelete = true;
        await Assert.ThrowsAsync<IOException>(() => client.SignOutAsync(revokeRemote: false));
        Assert.Equal(AuthSessionStatus.ReauthRequired, client.CurrentSnapshot.Status);

        // SignOut while pending reauth write is still outstanding clears it so recovery cannot recreate the session.
        storage.FailDelete = false;
        await client.SignOutAsync(revokeRemote: false);
        Assert.Null(await storage.LoadSessionAsync(config.StorageNamespace));
        Assert.Equal(AuthSessionStatus.Guest, client.CurrentSnapshot.Status);

        storage.FailSaves = false;
        await Assert.ThrowsAsync<YunleAuthException>(() => client.GetValidAccessTokenAsync());
        Assert.Null(await storage.LoadSessionAsync(config.StorageNamespace));
        Assert.Equal(AuthSessionStatus.Guest, client.CurrentSnapshot.Status);
    }

    [Fact]
    public async Task PendingReauthWriteFlushesAfterStorageRecoveryWithoutResurrectingAuthenticated()
    {
        var storage = new FaultyAuthSessionStorage();
        var config = CreateTestConfig();
        long now = 1_700_000_000_000;
        await storage.SaveSessionAsync(new PersistedAuthSession(
            config.StorageNamespace, config.IssuerUrl, config.ClientId, config.Resource,
            "s1", "uid-1", "rt-1", new AuthProfile("uid-1", "Tester", null, now), now));

        using var http = new HttpClient(new StubHttpMessageHandler(_ =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent("""{"error":"invalid_grant","error_description":"session not found"}""", Encoding.UTF8, "application/json"),
            })));

        using var client = new YunleAuthClient(config, storage, http, nowMs: () => now);
        await client.InitializeAsync();

        storage.FailSaves = true;
        await Assert.ThrowsAsync<YunleAuthException>(() => client.GetValidAccessTokenAsync(forceRefresh: true));
        Assert.Equal(AuthSessionStatus.ReauthRequired, client.CurrentSnapshot.Status);
        Assert.False((await storage.LoadSessionAsync(config.StorageNamespace))?.RequiresReauth);

        storage.FailSaves = false;
        await Assert.ThrowsAsync<YunleAuthException>(() => client.GetValidAccessTokenAsync());
        Assert.True((await storage.LoadSessionAsync(config.StorageNamespace))?.RequiresReauth);
    }

    [Fact]
    public async Task NonTerminalHttp400RefreshErrorPreservesAuthenticatedSession()
    {
        var storage = new InMemoryAuthSessionStorage();
        var config = CreateTestConfig();
        long now = 1_700_000_000_000;
        await storage.SaveSessionAsync(new PersistedAuthSession(
            config.StorageNamespace, config.IssuerUrl, config.ClientId, config.Resource,
            "s1", "uid-1", "rt-1", new AuthProfile("uid-1", "Tester", null, now), now));

        using var http = new HttpClient(new StubHttpMessageHandler(_ =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent("""{"error":"invalid_request","error_description":"temporary bad request"}""", Encoding.UTF8, "application/json"),
            })));

        using var client = new YunleAuthClient(config, storage, http, nowMs: () => now);
        await client.InitializeAsync();
        var ex = await Assert.ThrowsAsync<YunleAuthException>(() => client.GetValidAccessTokenAsync(forceRefresh: true));
        Assert.Equal(YunleAuthErrorCode.TokenRequestFailed, ex.Code);
        Assert.Equal(400, ex.HttpStatus);
        Assert.Equal(AuthSessionStatus.Authenticated, client.CurrentSnapshot.Status);
        Assert.False((await storage.LoadSessionAsync(config.StorageNamespace))?.RequiresReauth);
    }

    [Fact]
    public async Task Http503WithInvalidGrantPreservesAuthenticatedSession()
    {
        var storage = new InMemoryAuthSessionStorage();
        var config = CreateTestConfig();
        long now = 1_700_000_000_000;
        await storage.SaveSessionAsync(new PersistedAuthSession(
            config.StorageNamespace, config.IssuerUrl, config.ClientId, config.Resource,
            "s1", "uid-1", "rt-1", new AuthProfile("uid-1", "Tester", null, now), now));

        using var http = new HttpClient(new StubHttpMessageHandler(_ =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
            {
                Content = new StringContent("""{"error":"invalid_grant","error_description":"session not found"}""", Encoding.UTF8, "application/json"),
            })));

        using var client = new YunleAuthClient(config, storage, http, nowMs: () => now);
        await client.InitializeAsync();
        var ex = await Assert.ThrowsAsync<YunleAuthException>(() => client.GetValidAccessTokenAsync());
        Assert.Equal(YunleAuthErrorCode.TokenRequestFailed, ex.Code);
        Assert.Equal(503, ex.HttpStatus);
        Assert.Equal(AuthSessionStatus.Authenticated, client.CurrentSnapshot.Status);
        Assert.False((await storage.LoadSessionAsync(config.StorageNamespace))?.RequiresReauth);
    }
}
