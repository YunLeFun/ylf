using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Yunle.Auth;

/// <summary>
/// Shared Desktop/Device Grant (POST /desktop-auth with DPoP proof) abstractions
/// reusable across native Windows tools such as Skykeeper when targeting YunLeFun desktop entitlements.
/// </summary>
public interface IDpopProofSigner
{
    ValueTask<JsonElement> GetPublicJwkAsync(CancellationToken cancellationToken = default);
    ValueTask<string> CreateProofAsync(string htm, Uri htu, string? nonce = null, CancellationToken cancellationToken = default);
}

public sealed record DesktopDeviceGrantConfig
{
    public const string DefaultDesktopAuthEndpoint = "https://api.yunle.fun/desktop-auth";

    public required string ClientId { get; init; }
    public required IReadOnlyList<string> Scopes { get; init; }
    public string EndpointUrl { get; init; } = DefaultDesktopAuthEndpoint;
    public bool AllowLocalhostHttp { get; init; }
    public string? DeviceName { get; init; }
}

public sealed record DesktopDeviceStartResponse
{
    [JsonPropertyName("deviceCode")]
    public string DeviceCode { get; init; } = "";

    [JsonPropertyName("userCode")]
    public string UserCode { get; init; } = "";

    [JsonPropertyName("verificationUri")]
    public string VerificationUri { get; init; } = "";

    [JsonPropertyName("verificationUriComplete")]
    public string? VerificationUriComplete { get; init; }

    [JsonPropertyName("expiresIn")]
    public int ExpiresIn { get; init; }

    [JsonPropertyName("interval")]
    public int IntervalSeconds { get; init; } = 5;
}

public sealed record DesktopDeviceEntitlement
{
    [JsonPropertyName("status")]
    public string Status { get; init; } = "";

    [JsonPropertyName("accessToken")]
    public string? AccessToken { get; init; }

    [JsonPropertyName("deviceRefreshToken")]
    public string? DeviceRefreshToken { get; init; }

    [JsonPropertyName("scopes")]
    public IReadOnlyList<string>? Scopes { get; init; }

    [JsonPropertyName("expiresAt")]
    public long? ExpiresAtMs { get; init; }

    [JsonPropertyName("policyVersion")]
    public string? PolicyVersion { get; init; }
}

public sealed class DesktopDeviceGrantClient
{
    private readonly DesktopDeviceGrantConfig _config;
    private readonly IDpopProofSigner _proofSigner;
    private readonly HttpClient _httpClient;
    private readonly Uri _endpointUri;
    private readonly SemaphoreSlim _refreshLock = new(1, 1);

    public DesktopDeviceGrantClient(
        DesktopDeviceGrantConfig config,
        IDpopProofSigner proofSigner,
        HttpClient? httpClient = null)
    {
        if (string.IsNullOrWhiteSpace(config.ClientId))
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "DesktopDeviceGrantConfig.ClientId is required");

        if (!OAuthProtocol.IsSecureAuthUrl(config.EndpointUrl, config.AllowLocalhostHttp)
            || !Uri.TryCreate(config.EndpointUrl.Trim(), UriKind.Absolute, out var uri))
        {
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"Invalid desktop-auth endpoint: {config.EndpointUrl}");
        }

        _config = config;
        _proofSigner = proofSigner;
        _httpClient = httpClient ?? new HttpClient();
        _endpointUri = uri;
    }

    public async Task<DesktopDeviceStartResponse> StartDeviceAuthAsync(CancellationToken cancellationToken = default)
    {
        var jwk = await _proofSigner.GetPublicJwkAsync(cancellationToken).ConfigureAwait(false);
        return await PostActionAsync<DesktopDeviceStartResponse>(
            new
            {
                action = "startDeviceAuth",
                clientId = _config.ClientId.Trim(),
                scopes = _config.Scopes,
                devicePublicJwk = jwk,
                deviceName = _config.DeviceName,
            },
            cancellationToken).ConfigureAwait(false);
    }

    public Task<DesktopDeviceEntitlement> PollDeviceTokenAsync(string deviceCode, CancellationToken cancellationToken = default) =>
        PostActionAsync<DesktopDeviceEntitlement>(
            new
            {
                action = "pollDeviceToken",
                deviceCode,
            },
            cancellationToken);

    public async Task<DesktopDeviceEntitlement> RefreshEntitlementAsync(string deviceRefreshToken, CancellationToken cancellationToken = default)
    {
        await _refreshLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            return await PostActionAsync<DesktopDeviceEntitlement>(
                new
                {
                    action = "refreshEntitlement",
                    deviceRefreshToken,
                },
                cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _refreshLock.Release();
        }
    }

    public async Task RevokeEntitlementAsync(string deviceRefreshToken, CancellationToken cancellationToken = default)
    {
        await _refreshLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            using var _ = await SendActionRawAsync(
                new
                {
                    action = "revokeEntitlement",
                    deviceRefreshToken,
                },
                cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _refreshLock.Release();
        }
    }

    private async Task<T> PostActionAsync<T>(object body, CancellationToken cancellationToken)
    {
        var json = await SendActionRawAsync(body, cancellationToken).ConfigureAwait(false);
        return JsonSerializer.Deserialize<T>(json)
            ?? throw new YunleAuthException(YunleAuthErrorCode.TokenRequestFailed, "桌面授权接口返回了空响应");
    }

    private async Task<string> SendActionRawAsync(object body, CancellationToken cancellationToken)
    {
        var proof = await _proofSigner.CreateProofAsync("POST", _endpointUri, null, cancellationToken).ConfigureAwait(false);
        using var request = new HttpRequestMessage(HttpMethod.Post, _endpointUri)
        {
            Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json"),
        };
        request.Headers.TryAddWithoutValidation("DPoP", proof);

        using var response = await _httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
        var responseText = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.TokenRequestFailed,
                $"桌面授权请求失败 (HTTP {(int)response.StatusCode}): {responseText}",
                (int)response.StatusCode);
        }
        return responseText;
    }
}
