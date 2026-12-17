using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Yunle.Auth;

public sealed record YunleUsagePeriod
{
    [JsonPropertyName("kind")] public required string Kind { get; init; }
    [JsonPropertyName("timeZone")] public required string TimeZone { get; init; }
    [JsonPropertyName("startAt")] public required long StartAt { get; init; }
    [JsonPropertyName("endAt")] public required long EndAt { get; init; }
}

public sealed record YunleUsagePoints
{
    [JsonPropertyName("chargedMicroPoints")] public required long ChargedMicroPoints { get; init; }
    [JsonPropertyName("refundedMicroPoints")] public required long RefundedMicroPoints { get; init; }
    [JsonPropertyName("netChargedMicroPoints")] public required long NetChargedMicroPoints { get; init; }
    [JsonPropertyName("transactionCount")] public required long TransactionCount { get; init; }
}

public sealed record YunleAccountUsageSummary
{
    [JsonPropertyName("schemaVersion")] public required long SchemaVersion { get; init; }
    [JsonPropertyName("uid")] public required string Uid { get; init; }
    [JsonPropertyName("business")] public required string Business { get; init; }
    [JsonPropertyName("period")] public required YunleUsagePeriod Period { get; init; }
    [JsonPropertyName("aiPoints")] public required YunleUsagePoints AiPoints { get; init; }
}

public sealed record YunleUsageTransaction
{
    [JsonPropertyName("id")] public required string Id { get; init; }
    [JsonPropertyName("type")] public required string Type { get; init; }
    [JsonPropertyName("appId")] public required string AppId { get; init; }
    [JsonPropertyName("scope")] public required string Scope { get; init; }
    [JsonPropertyName("taskId")] public required string? TaskId { get; init; }
    [JsonPropertyName("chargedMicroPoints")] public required long ChargedMicroPoints { get; init; }
    [JsonPropertyName("availableDelta")] public required long AvailableDelta { get; init; }
    [JsonPropertyName("createdAt")] public required long CreatedAt { get; init; }
}

public sealed record YunleUsageTransactionPage
{
    [JsonPropertyName("schemaVersion")] public required long SchemaVersion { get; init; }
    [JsonPropertyName("uid")] public required string Uid { get; init; }
    [JsonPropertyName("business")] public required string Business { get; init; }
    [JsonPropertyName("items")] public required List<YunleUsageTransaction> Items { get; init; }
    [JsonPropertyName("nextCursor")] public required string? NextCursor { get; init; }
}

public sealed record YunleAccountBalances
{
    [JsonPropertyName("uid")] public required string Uid { get; init; }
    [JsonPropertyName("coin")] public required long Coin { get; init; }
    [JsonPropertyName("availableMicroPoints")] public required long AvailableMicroPoints { get; init; }
    public string FormattedPoints => (AvailableMicroPoints / 1000m).ToString("0.###", System.Globalization.CultureInfo.CurrentCulture);
    public const string HistoryUrl = "https://www.yunle.fun/wallet?view=history&asset=ai-points";
}

public sealed record YunlePendingStepUpRequest(
    Uri AuthorizationUri,
    AuthRedirect Redirect,
    string RedirectUri,
    string State,
    string Nonce,
    string CodeVerifier,
    string Resource,
    IReadOnlyList<string> Scopes,
    int MaxAge
);

public sealed record YunleStepUpAccessToken(
    string AccessToken,
    string Uid,
    long ExpiresAtMs,
    string? Scope = null,
    string? IdToken = null
);

public sealed record YunleAccountMembership
{
    [JsonPropertyName("isActive")]
    public bool IsActive { get; init; }

    [JsonPropertyName("level")]
    public string? Level { get; init; }

    [JsonPropertyName("expireAt")]
    public long? ExpireAt { get; init; }
}

public sealed record YunleAccountSnapshot
{
    [JsonPropertyName("coin")]
    public int Coin { get; init; }

    [JsonPropertyName("membership")]
    public YunleAccountMembership Membership { get; init; } = new();
}

public sealed record YunleAccountDeletionStatus
{
    [JsonPropertyName("status")]
    public string Status { get; init; } = "active";

    [JsonPropertyName("requestedAt")]
    public string? RequestedAt { get; init; }

    [JsonPropertyName("scheduledFor")]
    public string? ScheduledFor { get; init; }
}

public enum AccountDeletionErrorKind
{
    Canceled,
    AccountMismatch,
    StepUpRequired,
    SyntheticAccountForbidden,
    HttpError,
    InvalidResponse,
}

public sealed class YunleAccountDeletionException : Exception
{
    public AccountDeletionErrorKind Kind { get; }
    public int? HttpStatus { get; }
    public string? ErrorCode { get; }
    public int? RequiredMaxAge { get; }
    public string? RequiredScope { get; }

    public YunleAccountDeletionException(
        AccountDeletionErrorKind kind,
        string message,
        int? httpStatus = null,
        string? errorCode = null,
        int? requiredMaxAge = null,
        string? requiredScope = null,
        Exception? innerException = null)
        : base(message, innerException)
    {
        Kind = kind;
        HttpStatus = httpStatus;
        ErrorCode = errorCode;
        RequiredMaxAge = requiredMaxAge;
        RequiredScope = requiredScope;
    }
}

/// <summary>
/// Client for YunLeFun unified account lifecycle endpoints and RFC 9470 Step-Up authorization.
/// Step-Up tokens remain strictly ephemeral in memory and never request offline_access.
/// </summary>
public sealed class YunleAccountClient
{
    public const string DefaultPlatformApiOrigin = "https://api.yunle.fun";
    public const string DeletionReadScope = "account:deletion:read";
    public const string DeletionWriteScope = "account:deletion:write";
    public const int DefaultStepUpMaxAgeSeconds = 300;
    public static readonly IReadOnlyList<string> DefaultStepUpScopes = ["openid", DeletionReadScope, DeletionWriteScope];

    public YunleAuthConfig Config { get; }
    public string PlatformApiOrigin { get; }

    private readonly OAuthHttpClient _oauthHttpClient;
    private readonly HttpClient _httpClient;
    private readonly Func<long> _nowMs;

    public YunleAccountClient(
        YunleAuthConfig config,
        string platformApiOrigin = DefaultPlatformApiOrigin,
        HttpClient? httpClient = null,
        Func<long>? nowMs = null)
    {
        Config = config;
        PlatformApiOrigin = platformApiOrigin.Trim().TrimEnd('/');
        _httpClient = httpClient ?? new HttpClient();
        _oauthHttpClient = new OAuthHttpClient(config, _httpClient);
        _nowMs = nowMs ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    public YunlePendingStepUpRequest BeginStepUpAuthorization(
        IEnumerable<string>? scopes = null,
        bool? requiresConsent = null,
        int maxAge = DefaultStepUpMaxAgeSeconds)
    {
        if (!OAuthProtocol.IsSecureAuthUrl(PlatformApiOrigin, Config.AllowLocalhostHttp)
            || PlatformApiOrigin.Contains('?'))
        {
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"Invalid platformApiOrigin: {PlatformApiOrigin}");
        }

        var filteredScopes = SanitizeStepUpScopes(scopes);
        var needsConsent = requiresConsent ?? Config.Redirect is AuthRedirect.CustomSchemeRedirect;
        var prompt = needsConsent
            ? new[] { AuthPromptToken.Login, AuthPromptToken.Consent }
            : new[] { AuthPromptToken.Login };

        var state = PkceUtils.GenerateRandomToken(24);
        var nonce = PkceUtils.GenerateRandomToken(24);
        var codeVerifier = PkceUtils.GenerateRandomToken(32);
        var codeChallenge = PkceUtils.ComputeCodeChallenge(codeVerifier);

        var stepUpConfig = Config with
        {
            Resource = PlatformApiOrigin,
            Scopes = filteredScopes,
        };

        var authorizeUri = OAuthProtocol.BuildAuthorizeUri(
            stepUpConfig,
            state,
            nonce,
            codeChallenge,
            prompt,
            maxAge);

        return new YunlePendingStepUpRequest(
            AuthorizationUri: authorizeUri,
            Redirect: Config.Redirect,
            RedirectUri: Config.Redirect.UriString,
            State: state,
            Nonce: nonce,
            CodeVerifier: codeVerifier,
            Resource: PlatformApiOrigin,
            Scopes: filteredScopes,
            MaxAge: maxAge);
    }

    public async Task<YunleStepUpAccessToken> CompleteStepUpAuthorizationAsync(
        Uri callbackUri,
        YunlePendingStepUpRequest pending,
        string expectedUid,
        CancellationToken cancellationToken = default)
    {
        var trimmedExpected = expectedUid.Trim();
        if (string.IsNullOrEmpty(trimmedExpected))
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "expectedUid is required for Step-Up verification");

        var expectedIssuer = OAuthProtocol.NormalizeIssuerUrl(Config.IssuerUrl, Config.AllowLocalhostHttp);
        var parsed = OAuthProtocol.ParseNativeCallbackUri(
            callbackUri.OriginalString,
            pending.Redirect,
            expectedIssuer,
            Config.RequireIss);

        string code;
        switch (parsed)
        {
            case CallbackParseResult.Failure failure:
                if (failure.Code == YunleAuthErrorCode.ProviderError
                    && string.Equals(failure.OAuthError, "access_denied", StringComparison.OrdinalIgnoreCase))
                {
                    throw new YunleAccountDeletionException(AccountDeletionErrorKind.Canceled, "用户已取消授权");
                }
                throw new YunleAuthException(failure.Code, failure.Message, oauthError: failure.OAuthError);
            case CallbackParseResult.Success success:
                if (!string.Equals(success.State, pending.State, StringComparison.Ordinal))
                    throw new YunleAuthException(YunleAuthErrorCode.StateMismatch, "Step-Up 回调状态校验失败");
                code = success.Code;
                break;
            default:
                throw new YunleAuthException(YunleAuthErrorCode.InvalidCallback, "Step-Up 回调解析失败");
        }

        var tokens = await _oauthHttpClient.ExchangeAuthorizationCodeAsync(
            code,
            pending.RedirectUri,
            pending.CodeVerifier,
            pending.Resource,
            cancellationToken).ConfigureAwait(false);

        var resolvedUid = OAuthProtocol.DecodeJwtSubject(tokens.IdToken)
            ?? OAuthProtocol.DecodeJwtSubject(tokens.AccessToken);
        if (string.IsNullOrEmpty(resolvedUid))
        {
            var userInfo = await _oauthHttpClient.FetchUserInfoAsync(tokens.AccessToken, cancellationToken).ConfigureAwait(false);
            resolvedUid = userInfo.Sub;
        }

        var actualUid = resolvedUid?.Trim();
        if (string.IsNullOrEmpty(actualUid))
            throw new YunleAccountDeletionException(AccountDeletionErrorKind.InvalidResponse, "无法验证 Step-Up 令牌所属账号");

        if (!string.Equals(actualUid, trimmedExpected, StringComparison.Ordinal))
        {
            throw new YunleAccountDeletionException(
                AccountDeletionErrorKind.AccountMismatch,
                $"授权账号 ({actualUid}) 与当前登录账号 ({trimmedExpected}) 不一致");
        }

        var expiresAt = _nowMs() + Math.Max(tokens.ExpiresIn, 1) * 1000;
        return new YunleStepUpAccessToken(tokens.AccessToken, actualUid, expiresAt, tokens.Scope, tokens.IdToken);
    }

    public Task<YunleAccountSnapshot> FetchAccountSnapshotAsync(string accessToken, CancellationToken cancellationToken = default)
        => ReadAccountAsync<YunleAccountSnapshot>("me", accessToken, cancellationToken);

    private void CheckUsage(string token, string uid)
    {
        if (PlatformApiOrigin != DefaultPlatformApiOrigin || string.IsNullOrWhiteSpace(token) || string.IsNullOrWhiteSpace(uid))
            throw new InvalidDataException("Invalid usage credentials or origin");
    }

    public async Task<YunleAccountUsageSummary> FetchUsageSummaryAsync(string accessToken, string expectedUid, CancellationToken cancellationToken = default)
    {
        CheckUsage(accessToken, expectedUid);
        var result = await ReadAccountAsync<YunleAccountUsageSummary>("usage/summary", accessToken, cancellationToken).ConfigureAwait(false);
        var a = result.AiPoints;
        if (result.SchemaVersion != 1 || result.Uid != expectedUid || result.Business is not ("todo" or "all")
            || result.Period is not { Kind: "month", TimeZone: "Asia/Shanghai", StartAt: >= 0 } || result.Period.EndAt <= result.Period.StartAt
            || a is null || a.ChargedMicroPoints < 0 || a.RefundedMicroPoints < 0 || a.TransactionCount < 0
            || a.NetChargedMicroPoints != Math.Max(0, a.ChargedMicroPoints - a.RefundedMicroPoints))
            throw new InvalidDataException("Invalid usage summary");
        return result;
    }

    public async Task<YunleUsageTransactionPage> ListUsageTransactionsAsync(string accessToken, string expectedUid, string? cursor = null, int limit = 20, CancellationToken cancellationToken = default)
    {
        CheckUsage(accessToken, expectedUid);
        if (limit is < 1 or > 50) throw new ArgumentOutOfRangeException(nameof(limit));
        var path = $"usage/transactions?limit={limit}" + (cursor == null ? "" : "&cursor=" + Uri.EscapeDataString(cursor));
        var page = await ReadAccountAsync<YunleUsageTransactionPage>(path, accessToken, cancellationToken).ConfigureAwait(false);
        if (page.SchemaVersion != 1 || page.Uid != expectedUid || page.Business is not ("todo" or "all")
            || page.Items is null || page.Items.Count > limit || page.Items.Any(i => i is null || string.IsNullOrWhiteSpace(i.Id) || i.CreatedAt < 0
                || (page.Business == "todo" && i.AppId is not ("todo" or "todo-vision"))
                || (i.Type == "settle" ? i.ChargedMicroPoints <= 0 : i.Type != "refund" || i.AvailableDelta <= 0 || i.ChargedMicroPoints != -i.AvailableDelta))
            || page.Items.Select(i => i.Id).Distinct().Count() != page.Items.Count
            || (page.NextCursor != null && (string.IsNullOrWhiteSpace(page.NextCursor) || page.NextCursor == cursor || page.Items.Count == 0)))
            throw new InvalidDataException("Invalid usage page");
        return page;
    }

    public async Task<YunleAccountBalances> FetchBalancesAsync(string accessToken, string expectedUid, CancellationToken cancellationToken = default)
    {
        var value = await ReadAccountAsync<YunleAccountBalances>("balances", accessToken, cancellationToken).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(expectedUid) || value.Uid != expectedUid || value.Coin < 0 || value.AvailableMicroPoints < 0)
            throw new InvalidDataException("Invalid account balances");
        return value;
    }

    private async Task<T> ReadAccountAsync<T>(string path, string accessToken, CancellationToken cancellationToken) where T : class
    {
        if (!OAuthProtocol.IsSecureAuthUrl(PlatformApiOrigin, Config.AllowLocalhostHttp)
            || !Uri.TryCreate($"{PlatformApiOrigin}/v1/account/{path}", UriKind.Absolute, out var uri))
        {
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"Invalid platformApiOrigin: {PlatformApiOrigin}");
        }

        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken.Trim());
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var response = await _httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
        var body = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);

        if (response.IsSuccessStatusCode)
        {
            try
            {
                return JsonSerializer.Deserialize<T>(body)
                    ?? throw new YunleAccountDeletionException(AccountDeletionErrorKind.InvalidResponse, "账号信息响应为空");
            }
            catch (JsonException ex)
            {
                throw new YunleAccountDeletionException(AccountDeletionErrorKind.InvalidResponse, "账号信息 JSON 无效", innerException: ex);
            }
        }

        string? code = null;
        string? message = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind == JsonValueKind.Object)
            {
                if (doc.RootElement.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.String)
                    code = c.GetString()?.Trim();
                if (doc.RootElement.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String)
                    message = e.GetString()?.Trim();
            }
        }
        catch (JsonException)
        {
        }

        throw new YunleAccountDeletionException(
            AccountDeletionErrorKind.HttpError,
            message ?? $"HTTP {(int)response.StatusCode}",
            (int)response.StatusCode,
            code);
    }

    public Task<YunleAccountDeletionStatus> GetDeletionStatusAsync(string accessToken, CancellationToken cancellationToken = default) =>
        SendDeletionRequestAsync(HttpMethod.Get, accessToken, null, cancellationToken);

    public Task<YunleAccountDeletionStatus> RequestDeletionAsync(YunleStepUpAccessToken stepUpToken, CancellationToken cancellationToken = default) =>
        SendDeletionRequestAsync(HttpMethod.Post, stepUpToken.AccessToken, "{}", cancellationToken);

    public Task<YunleAccountDeletionStatus> CancelDeletionAsync(string accessToken, CancellationToken cancellationToken = default) =>
        SendDeletionRequestAsync(HttpMethod.Delete, accessToken, null, cancellationToken);

    private async Task<YunleAccountDeletionStatus> SendDeletionRequestAsync(
        HttpMethod method,
        string accessToken,
        string? jsonBody,
        CancellationToken cancellationToken)
    {
        if (!OAuthProtocol.IsSecureAuthUrl(PlatformApiOrigin, Config.AllowLocalhostHttp)
            || !Uri.TryCreate($"{PlatformApiOrigin}/v1/account/deletion", UriKind.Absolute, out var uri))
        {
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"Invalid platformApiOrigin: {PlatformApiOrigin}");
        }

        using var request = new HttpRequestMessage(method, uri);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken.Trim());
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        if (jsonBody is not null)
            request.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");

        using var response = await _httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
        var body = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);

        if (response.IsSuccessStatusCode)
        {
            try
            {
                return JsonSerializer.Deserialize<YunleAccountDeletionStatus>(body)
                    ?? throw new YunleAccountDeletionException(AccountDeletionErrorKind.InvalidResponse, "账号注销状态响应为空");
            }
            catch (JsonException ex)
            {
                throw new YunleAccountDeletionException(AccountDeletionErrorKind.InvalidResponse, "账号注销状态 JSON 无效", innerException: ex);
            }
        }

        string? code = null;
        string? message = null;
        int? maxAgeFromBody = null;
        string? scopeFromBody = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind == JsonValueKind.Object)
            {
                if (doc.RootElement.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.String)
                    code = c.GetString()?.Trim();
                if (doc.RootElement.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String)
                    message = e.GetString()?.Trim();
                if (doc.RootElement.TryGetProperty("maxAge", out var m) && m.TryGetInt32(out var ma))
                    maxAgeFromBody = ma;
                if (doc.RootElement.TryGetProperty("scope", out var s) && s.ValueKind == JsonValueKind.String)
                    scopeFromBody = s.GetString()?.Trim();
            }
        }
        catch (JsonException)
        {
        }

        message ??= $"HTTP {(int)response.StatusCode}";

        if (response.StatusCode == HttpStatusCode.Unauthorized)
        {
            var wwwAuth = response.Headers.WwwAuthenticate.ToString();
            var challenge = OAuthProtocol.ParseWwwAuthenticateStepUp(wwwAuth);
            if (challenge.HasValue)
            {
                throw new YunleAccountDeletionException(
                    AccountDeletionErrorKind.StepUpRequired,
                    message,
                    (int)response.StatusCode,
                    code,
                    challenge.Value.MaxAge,
                    challenge.Value.Scope);
            }

            if (string.Equals(code, "step_up_required", StringComparison.Ordinal))
            {
                throw new YunleAccountDeletionException(
                    AccountDeletionErrorKind.StepUpRequired,
                    message,
                    (int)response.StatusCode,
                    code,
                    maxAgeFromBody ?? DefaultStepUpMaxAgeSeconds,
                    scopeFromBody);
            }
        }

        if (response.StatusCode == HttpStatusCode.Forbidden && string.Equals(code, "synthetic_action_forbidden", StringComparison.Ordinal))
        {
            throw new YunleAccountDeletionException(
                AccountDeletionErrorKind.SyntheticAccountForbidden,
                message,
                (int)response.StatusCode,
                code);
        }

        throw new YunleAccountDeletionException(
            AccountDeletionErrorKind.HttpError,
            message,
            (int)response.StatusCode,
            code);
    }

    private static IReadOnlyList<string> SanitizeStepUpScopes(IEnumerable<string>? scopes)
    {
        if (scopes is null)
            return DefaultStepUpScopes;

        var seen = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<string>();
        foreach (var raw in scopes)
        {
            if (string.IsNullOrWhiteSpace(raw))
                continue;
            foreach (var token in raw.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
            {
                if (token != "offline_access" && seen.Add(token))
                    result.Add(token);
            }
        }

        return result.Count == 0 ? DefaultStepUpScopes : result;
    }
}
