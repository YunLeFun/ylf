using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;

namespace Yunle.Auth;

internal sealed class OAuthHttpClient
{
    private readonly YunleAuthConfig _config;
    private readonly HttpClient _httpClient;

    public OAuthHttpClient(YunleAuthConfig config, HttpClient httpClient)
    {
        _config = config;
        _httpClient = httpClient;
    }

    public async Task<TokenExchangeResponse> ExchangeAuthorizationCodeAsync(
        string code,
        string redirectUri,
        string codeVerifier,
        string resource,
        CancellationToken cancellationToken)
    {
        var endpoints = OAuthProtocol.ResolveEndpoints(_config);
        var form = new List<KeyValuePair<string, string>>
        {
            new("grant_type", "authorization_code"),
            new("client_id", _config.ClientId.Trim()),
            new("code", code),
            new("redirect_uri", redirectUri),
            new("code_verifier", codeVerifier),
            new("resource", resource),
        };
        return await PostTokenFormAsync(endpoints.TokenEndpoint, form, cancellationToken).ConfigureAwait(false);
    }

    public async Task<TokenExchangeResponse> RefreshAccessTokenAsync(
        string refreshToken,
        CancellationToken cancellationToken)
    {
        var endpoints = OAuthProtocol.ResolveEndpoints(_config);
        var form = new List<KeyValuePair<string, string>>
        {
            new("grant_type", "refresh_token"),
            new("client_id", _config.ClientId.Trim()),
            new("refresh_token", refreshToken),
            new("resource", _config.Resource.Trim()),
        };
        return await PostTokenFormAsync(endpoints.TokenEndpoint, form, cancellationToken).ConfigureAwait(false);
    }

    public async Task<AuthUserInfo> FetchUserInfoAsync(string accessToken, CancellationToken cancellationToken)
    {
        var endpoints = OAuthProtocol.ResolveEndpoints(_config);
        using var request = new HttpRequestMessage(HttpMethod.Get, endpoints.UserInfoEndpoint);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var response = await SendAsync(request, cancellationToken).ConfigureAwait(false);
        var body = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);

        if (!response.IsSuccessStatusCode)
        {
            var (oauthErr, message) = TryReadOAuthError(body);
            var code = response.StatusCode == HttpStatusCode.Unauthorized
                ? YunleAuthErrorCode.InvalidGrant
                : YunleAuthErrorCode.TokenRequestFailed;
            throw new YunleAuthException(
                code,
                message ?? $"获取用户资料失败 (HTTP {(int)response.StatusCode})",
                (int)response.StatusCode,
                oauthErr);
        }

        try
        {
            using var doc = JsonDocument.Parse(body);
            return OAuthProtocol.ParseUserInfo(doc.RootElement, _config.AllowLocalhostHttp);
        }
        catch (YunleAuthException)
        {
            throw;
        }
        catch (JsonException ex)
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.TokenRequestFailed,
                "认证服务返回了无效的用户资料 JSON",
                (int)response.StatusCode,
                "invalid_userinfo",
                ex);
        }
    }

    public async Task RevokeRefreshTokenBestEffortAsync(string refreshToken, CancellationToken cancellationToken)
    {
        var endpoints = OAuthProtocol.ResolveEndpoints(_config);
        if (endpoints.RevocationEndpoint is null)
            return;

        using var request = new HttpRequestMessage(HttpMethod.Post, endpoints.RevocationEndpoint)
        {
            Content = new FormUrlEncodedContent([
                new KeyValuePair<string, string>("client_id", _config.ClientId.Trim()),
                new KeyValuePair<string, string>("token", refreshToken),
                new KeyValuePair<string, string>("token_type_hint", "refresh_token"),
            ]),
        };

        try
        {
            using var _ = await _httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            // Best-effort revocation; local session deletion must still proceed.
        }
    }

    private async Task<TokenExchangeResponse> PostTokenFormAsync(
        Uri endpoint,
        List<KeyValuePair<string, string>> form,
        CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint)
        {
            Content = new FormUrlEncodedContent(form),
        };
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var response = await SendAsync(request, cancellationToken).ConfigureAwait(false);
        var body = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);

        if (!response.IsSuccessStatusCode)
        {
            var (oauthErr, desc) = TryReadOAuthError(body);
            var isTerminalAuthStatus = response.StatusCode is System.Net.HttpStatusCode.BadRequest
                or System.Net.HttpStatusCode.Unauthorized
                or System.Net.HttpStatusCode.Forbidden;
            var isInvalidGrant = isTerminalAuthStatus
                && (string.Equals(oauthErr, "invalid_grant", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(oauthErr, "invalid_token", StringComparison.OrdinalIgnoreCase));

            throw new YunleAuthException(
                isInvalidGrant ? YunleAuthErrorCode.InvalidGrant : YunleAuthErrorCode.TokenRequestFailed,
                desc ?? oauthErr ?? $"令牌交换失败 (HTTP {(int)response.StatusCode})",
                (int)response.StatusCode,
                oauthErr);
        }

        TokenExchangeResponse? parsed;
        try
        {
            parsed = JsonSerializer.Deserialize<TokenExchangeResponse>(body);
        }
        catch (JsonException ex)
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.TokenRequestFailed,
                "令牌响应 JSON 格式无效",
                (int)response.StatusCode,
                "invalid_token_response",
                ex);
        }

        if (parsed is null || string.IsNullOrWhiteSpace(parsed.AccessToken))
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.TokenRequestFailed,
                "令牌响应缺少 access_token",
                (int)response.StatusCode,
                "invalid_token_response");
        }

        return parsed;
    }

    private async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        try
        {
            return await _httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw new YunleAuthException(YunleAuthErrorCode.NetworkError, "认证网络请求失败", innerException: ex);
        }
    }

    private static (string? Error, string? Description) TryReadOAuthError(string body)
    {
        if (string.IsNullOrWhiteSpace(body))
            return (null, null);
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return (null, null);
            string? err = null;
            string? desc = null;
            if (doc.RootElement.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String)
                err = e.GetString()?.Trim();
            if (doc.RootElement.TryGetProperty("error_description", out var d) && d.ValueKind == JsonValueKind.String)
                desc = d.GetString()?.Trim();
            else if (doc.RootElement.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String)
                desc = m.GetString()?.Trim();
            return (err, desc);
        }
        catch (JsonException)
        {
            return (null, null);
        }
    }
}
