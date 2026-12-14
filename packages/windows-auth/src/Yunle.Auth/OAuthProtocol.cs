using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Yunle.Auth;

public static partial class OAuthProtocol
{
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    private static readonly HashSet<string> LoopbackHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "localhost",
        "127.0.0.1",
        "[::1]",
        "::1",
    };

    private static readonly HashSet<string> ReservedCallbackKeys = new(StringComparer.Ordinal)
    {
        "code",
        "state",
        "iss",
        "error",
        "error_description",
    };

    private static readonly HashSet<string> SdkOwnedAuthorizeKeys = new(StringComparer.Ordinal)
    {
        "response_type",
        "client_id",
        "redirect_uri",
        "resource",
        "scope",
        "state",
        "nonce",
        "code_challenge_method",
        "code_challenge",
        "prompt",
        "max_age",
    };

    private static readonly HashSet<string> InactiveAccountStatuses = new(StringComparer.OrdinalIgnoreCase)
    {
        "banned",
        "disabled",
        "suspended",
        "deleted",
    };

    [GeneratedRegex("^[A-Za-z][A-Za-z0-9+.-]*$", RegexOptions.CultureInvariant)]
    private static partial Regex CustomSchemeRegex();

    [GeneratedRegex(@"\berror\s*=\s*""?insufficient_user_authentication""?", RegexOptions.CultureInvariant)]
    private static partial Regex StepUpErrorRegex();

    [GeneratedRegex(@"\bmax_age\s*=\s*""?(\d+)""?", RegexOptions.CultureInvariant)]
    private static partial Regex StepUpMaxAgeRegex();

    [GeneratedRegex(@"\bscope\s*=\s*""([^""]+)""", RegexOptions.CultureInvariant)]
    private static partial Regex StepUpScopeRegex();

    public static bool IsSecureAuthUrl(string? raw, bool allowLocalhostHttp = false)
    {
        var trimmed = raw?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Contains('#'))
            return false;

        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri))
            return false;

        if (!string.IsNullOrEmpty(uri.UserInfo) || !string.IsNullOrEmpty(uri.Fragment))
            return false;

        var scheme = uri.Scheme;
        var host = uri.Host;
        if (string.IsNullOrEmpty(host))
            return false;

        if (string.Equals(scheme, "https", StringComparison.OrdinalIgnoreCase))
            return true;

        if (allowLocalhostHttp && string.Equals(scheme, "http", StringComparison.OrdinalIgnoreCase))
            return LoopbackHosts.Contains(host);

        return false;
    }

    public static string NormalizeIssuerUrl(string? raw, bool allowLocalhostHttp = false)
    {
        var trimmed = raw?.Trim();
        if (string.IsNullOrEmpty(trimmed)
            || !IsSecureAuthUrl(trimmed, allowLocalhostHttp)
            || trimmed.Contains('?')
            || !Uri.TryCreate(trimmed, UriKind.Absolute, out var uri)
            || !string.IsNullOrEmpty(uri.Query))
        {
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"Invalid auth issuer URL: {raw}");
        }

        return trimmed.TrimEnd('/');
    }

    public static ResolvedAuthEndpoints ResolveEndpoints(YunleAuthConfig config)
    {
        var normalizedIssuer = NormalizeIssuerUrl(config.IssuerUrl, config.AllowLocalhostHttp);

        Uri ResolveEndpoint(Uri? overrideUri, string suffix, string label)
        {
            var candidate = overrideUri?.AbsoluteUri.Trim() ?? $"{normalizedIssuer}{suffix}";
            if (!IsSecureAuthUrl(candidate, config.AllowLocalhostHttp) || !Uri.TryCreate(candidate, UriKind.Absolute, out var resolved))
                throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"Invalid {label} URL");
            return resolved;
        }

        Uri? revocation = null;
        if (config.EndpointOverrides.RevocationEndpoint is { } revOverride)
        {
            var candidate = revOverride.AbsoluteUri.Trim();
            if (!IsSecureAuthUrl(candidate, config.AllowLocalhostHttp) || !Uri.TryCreate(candidate, UriKind.Absolute, out revocation))
                throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Invalid revocationEndpoint URL");
        }

        return new ResolvedAuthEndpoints(
            Issuer: normalizedIssuer,
            AuthorizationEndpoint: ResolveEndpoint(config.EndpointOverrides.AuthorizationEndpoint, "/oauth2/authorize", "authorizationEndpoint"),
            TokenEndpoint: ResolveEndpoint(config.EndpointOverrides.TokenEndpoint, "/oauth2/token", "tokenEndpoint"),
            UserInfoEndpoint: ResolveEndpoint(config.EndpointOverrides.UserInfoEndpoint, "/oauth2/userinfo", "userInfoEndpoint"),
            RevocationEndpoint: revocation
        );
    }

    public static string NormalizeScopes(IEnumerable<string> scopes)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var unique = new List<string>();
        foreach (var raw in scopes)
        {
            if (string.IsNullOrWhiteSpace(raw))
                continue;
            foreach (var token in raw.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
            {
                if (seen.Add(token))
                    unique.Add(token);
            }
        }
        return unique.Count == 0 ? "openid" : string.Join(' ', unique);
    }

    public static void ValidateRedirect(AuthRedirect redirect, bool allowLocalhostHttp)
    {
        switch (redirect)
        {
            case AuthRedirect.HttpsRedirect https:
            {
                var raw = https.Url.OriginalString;
                if (!IsSecureAuthUrl(raw, allowLocalhostHttp))
                    throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Invalid HTTPS redirect URI");

                var rawQuery = ExtractRawQuery(raw);
                if (!string.IsNullOrEmpty(rawQuery))
                {
                    var pairs = ParseQueryPairsStrict(rawQuery)
                        ?? throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Invalid HTTPS redirect URI query");
                    foreach (var (key, _) in pairs)
                    {
                        if (ReservedCallbackKeys.Contains(key))
                            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"HTTPS redirect URI must not pre-set '{key}'");
                    }
                }
                break;
            }
            case AuthRedirect.CustomSchemeRedirect custom:
            {
                var scheme = custom.Scheme.Trim();
                if (string.IsNullOrEmpty(scheme) || !CustomSchemeRegex().IsMatch(scheme))
                    throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Invalid custom callback scheme");

                var normalizedPath = custom.NormalizedPath;
                if (normalizedPath == "/" || normalizedPath.Contains('?') || normalizedPath.Contains('#'))
                    throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Invalid custom callback path");
                break;
            }
            default:
                throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Unsupported redirect type");
        }
    }

    public static Uri BuildAuthorizeUri(
        YunleAuthConfig config,
        string state,
        string nonce,
        string codeChallenge,
        IReadOnlyList<AuthPromptToken> promptTokens,
        int? maxAge = null)
    {
        var clientId = config.ClientId.Trim();
        if (string.IsNullOrEmpty(clientId))
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "ClientId is required");

        var resource = config.Resource.Trim();
        if (!IsSecureAuthUrl(resource, config.AllowLocalhostHttp)
            || resource.Contains('?')
            || !Uri.TryCreate(resource, UriKind.Absolute, out var resourceUri)
            || !string.IsNullOrEmpty(resourceUri.Query))
        {
            throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Invalid resource indicator");
        }

        ValidateRedirect(config.Redirect, config.AllowLocalhostHttp);
        var endpoints = ResolveEndpoints(config);

        var existingParams = new List<(string Key, string Value)>();
        var rawEndpointQuery = ExtractRawQuery(endpoints.AuthorizationEndpoint.AbsoluteUri);
        if (!string.IsNullOrEmpty(rawEndpointQuery))
        {
            var parsed = ParseQueryPairsStrict(rawEndpointQuery)
                ?? throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "Invalid authorizationEndpoint query");
            foreach (var (k, v) in parsed)
            {
                if (SdkOwnedAuthorizeKeys.Contains(k))
                    throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, $"authorizationEndpoint must not pre-set '{k}'");
                existingParams.Add((k, v));
            }
        }

        var queryPairs = new List<(string Key, string Value)>(existingParams)
        {
            ("response_type", "code"),
            ("client_id", clientId),
            ("redirect_uri", config.Redirect.UriString),
            ("resource", resource),
            ("scope", NormalizeScopes(config.Scopes)),
            ("state", state),
            ("nonce", nonce),
            ("code_challenge_method", "S256"),
            ("code_challenge", codeChallenge),
        };

        if (promptTokens.Count > 0)
        {
            var promptSet = new HashSet<AuthPromptToken>();
            var promptStrings = new List<string>();
            foreach (var token in promptTokens)
            {
                if (promptSet.Add(token))
                    promptStrings.Add(ToWirePrompt(token));
            }
            queryPairs.Add(("prompt", string.Join(' ', promptStrings)));
        }

        if (maxAge.HasValue)
        {
            if (maxAge.Value < 0)
                throw new YunleAuthException(YunleAuthErrorCode.InvalidConfiguration, "maxAge must be non-negative");
            queryPairs.Add(("max_age", maxAge.Value.ToString(CultureInfo.InvariantCulture)));
        }

        var baseWithoutQuery = StripQueryAndFragment(endpoints.AuthorizationEndpoint.AbsoluteUri);
        var encodedQuery = EncodeFormPairs(queryPairs);
        return new Uri($"{baseWithoutQuery}?{encodedQuery}", UriKind.Absolute);
    }

    public static CallbackParseResult ParseNativeCallbackUri(
        string callbackUrl,
        AuthRedirect redirect,
        string expectedIssuer,
        bool requireIss = true)
    {
        if (string.IsNullOrWhiteSpace(callbackUrl))
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调地址格式无效");

        var trimmed = callbackUrl.Trim();
        if (trimmed.Contains('#'))
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调地址不允许包含片段");

        var colonIdx = trimmed.IndexOf(':');
        if (colonIdx <= 0)
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调地址格式无效");

        var actualScheme = trimmed[..colonIdx];
        var afterColon = trimmed[(colonIdx + 1)..];
        var queryIndex = afterColon.IndexOf('?');
        var beforeQuery = queryIndex >= 0 ? afterColon[..queryIndex] : afterColon;
        var rawQuery = queryIndex >= 0 ? afterColon[(queryIndex + 1)..] : "";

        var expectedFixedQuery = new List<(string Key, string Value)>();

        switch (redirect)
        {
            case AuthRedirect.CustomSchemeRedirect custom:
            {
                if (!string.Equals(actualScheme, custom.Scheme, StringComparison.OrdinalIgnoreCase))
                    return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "未知的回调协议");

                if (beforeQuery.StartsWith("//", StringComparison.Ordinal))
                    return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调地址格式无效");

                if (!string.Equals(beforeQuery, custom.NormalizedPath, StringComparison.Ordinal))
                    return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调路径不匹配");
                break;
            }
            case AuthRedirect.HttpsRedirect https:
            {
                if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var actualUri))
                    return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调地址格式无效");

                if (!string.IsNullOrEmpty(actualUri.UserInfo))
                    return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调地址格式无效");

                var expectedUri = https.Url;
                if (!string.Equals(actualUri.Scheme, expectedUri.Scheme, StringComparison.OrdinalIgnoreCase)
                    || !string.Equals(actualUri.Host, expectedUri.Host, StringComparison.OrdinalIgnoreCase)
                    || EffectivePort(actualUri) != EffectivePort(expectedUri)
                    || !string.Equals(actualUri.AbsolutePath, expectedUri.AbsolutePath, StringComparison.Ordinal))
                {
                    return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调地址不匹配");
                }

                var rawExpectedQuery = ExtractRawQuery(expectedUri.OriginalString);
                if (!string.IsNullOrEmpty(rawExpectedQuery))
                {
                    var expectedPairs = ParseQueryPairsStrict(rawExpectedQuery);
                    if (expectedPairs is null)
                        return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调配置无效");
                    expectedFixedQuery.AddRange(expectedPairs);
                }
                break;
            }
            default:
                return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "不支持的回调类型");
        }

        if (string.IsNullOrEmpty(rawQuery))
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调参数为空");

        var allPairs = ParseQueryPairsStrict(rawQuery);
        if (allPairs is null)
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调参数格式无效");

        var parameters = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (key, value) in allPairs)
        {
            if (ReservedCallbackKeys.Contains(key) && parameters.ContainsKey(key))
                return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调参数存在重复键");

            parameters.TryAdd(key, value);
        }

        foreach (var (fixedKey, fixedValue) in expectedFixedQuery)
        {
            var matchingValues = allPairs.Where(pair => pair.Key == fixedKey).Select(pair => pair.Value).ToList();
            if (matchingValues.Count != 1 || !string.Equals(matchingValues[0], fixedValue, StringComparison.Ordinal))
                return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调固定参数不匹配");
        }

        parameters.TryGetValue("code", out var codeValue);
        parameters.TryGetValue("error", out var errorValue);
        parameters.TryGetValue("state", out var rawState);

        var rawCode = codeValue?.Trim() ?? "";
        var rawError = errorValue?.Trim() ?? "";
        var state = string.IsNullOrEmpty(rawState) ? null : rawState;

        if (!string.IsNullOrEmpty(rawCode) && !string.IsNullOrEmpty(rawError))
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调参数同时包含授权码与错误", state);

        if (string.IsNullOrEmpty(rawCode) && string.IsNullOrEmpty(rawError))
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "回调参数缺少授权码或错误信息", state);

        if (parameters.TryGetValue("iss", out var rawIss))
        {
            if (!string.Equals(rawIss, expectedIssuer, StringComparison.Ordinal))
                return new CallbackParseResult.Failure(YunleAuthErrorCode.IssuerMismatch, "授权签发方不匹配", state);
        }
        else if (requireIss)
        {
            return new CallbackParseResult.Failure(YunleAuthErrorCode.MissingIssuer, "回调缺少 iss 签发方参数", state);
        }

        if (!string.IsNullOrEmpty(rawError))
        {
            parameters.TryGetValue("error_description", out var rawDesc);
            var desc = rawDesc?.Trim();
            return new CallbackParseResult.Failure(
                YunleAuthErrorCode.ProviderError,
                string.IsNullOrEmpty(desc) ? rawError : desc,
                state,
                rawError);
        }

        if (state is null)
            return new CallbackParseResult.Failure(YunleAuthErrorCode.InvalidCallback, "missing_state", null, "missing_state");

        return new CallbackParseResult.Success(rawCode, state, rawIss);
    }

    public static string? SanitizeAvatarUrl(string? raw, bool allowLocalhostHttp = false)
    {
        var trimmed = raw?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > 512 || !IsSecureAuthUrl(trimmed, allowLocalhostHttp))
            return null;

        return Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) ? uri.AbsoluteUri : null;
    }

    public static AuthUserInfo ParseUserInfo(JsonElement payload, bool allowLocalhostHttp = false)
    {
        if (payload.ValueKind != JsonValueKind.Object)
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.TokenRequestFailed,
                "认证服务返回了无效的用户资料",
                httpStatus: 502,
                oauthError: "missing_sub");
        }

        var sub = GetTrimmedString(payload, "sub");
        if (string.IsNullOrEmpty(sub))
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.TokenRequestFailed,
                "认证服务返回了无效的用户资料",
                httpStatus: 502,
                oauthError: "missing_sub");
        }

        var isAnonymous = GetBool(payload, "isAnonymous") || GetBool(payload, "is_anonymous");
        var status = GetTrimmedString(payload, "status") ?? "";
        var isInactive = isAnonymous
            || GetBool(payload, "banned")
            || GetBool(payload, "disabled")
            || GetBool(payload, "suspended")
            || GetBool(payload, "deleted")
            || (!string.IsNullOrEmpty(status) && InactiveAccountStatuses.Contains(status));

        if (isInactive)
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.InactiveAccount,
                "当前账号不可用或已被停用",
                oauthError: "inactive_account");
        }

        var hasProfileClaims = payload.TryGetProperty("name", out _)
            || payload.TryGetProperty("nickname", out _)
            || payload.TryGetProperty("preferred_username", out _)
            || payload.TryGetProperty("picture", out _);

        var displayName = new[]
        {
            GetTrimmedString(payload, "name"),
            GetTrimmedString(payload, "nickname"),
            GetTrimmedString(payload, "preferred_username"),
        }.FirstOrDefault(v => !string.IsNullOrEmpty(v));

        var rawPicture = GetTrimmedString(payload, "picture");
        var avatarUrl = SanitizeAvatarUrl(rawPicture, allowLocalhostHttp);
        var pictureRejected = !string.IsNullOrEmpty(rawPicture) && avatarUrl is null;

        var email = GetTrimmedString(payload, "email");
        var phone = GetTrimmedString(payload, "phone_number") ?? GetTrimmedString(payload, "phoneNumber");

        return new AuthUserInfo(
            Sub: sub,
            DisplayName: displayName,
            AvatarUrl: avatarUrl,
            HasProfileClaims: hasProfileClaims,
            PictureRejected: pictureRejected,
            Email: string.IsNullOrEmpty(email) ? null : email,
            PhoneNumber: string.IsNullOrEmpty(phone) ? null : phone);
    }

    public static string? DecodeJwtSubject(string? token)
    {
        if (string.IsNullOrEmpty(token))
            return null;

        var segments = token.Split('.');
        if (segments.Length != 3)
            return null;

        var bytes = PkceUtils.Base64UrlDecode(segments[1]);
        if (bytes is null)
            return null;

        try
        {
            using var doc = JsonDocument.Parse(bytes);
            var sub = GetTrimmedString(doc.RootElement, "sub");
            return string.IsNullOrEmpty(sub) ? null : sub;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static (int MaxAge, string? Scope)? ParseWwwAuthenticateStepUp(string? header)
    {
        var trimmed = header?.Trim();
        if (string.IsNullOrEmpty(trimmed) || !StepUpErrorRegex().IsMatch(trimmed))
            return null;

        var maxAge = 300;
        var maxAgeMatch = StepUpMaxAgeRegex().Match(trimmed);
        if (maxAgeMatch.Success && int.TryParse(maxAgeMatch.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var parsed))
            maxAge = parsed;

        string? scope = null;
        var scopeMatch = StepUpScopeRegex().Match(trimmed);
        if (scopeMatch.Success)
        {
            var extracted = scopeMatch.Groups[1].Value.Trim();
            if (!string.IsNullOrEmpty(extracted))
                scope = extracted;
        }

        return (maxAge, scope);
    }

    public static string EncodeFormPairs(IEnumerable<(string Key, string Value)> pairs)
    {
        return string.Join('&', pairs.Select(pair => $"{EncodeUnreserved(pair.Key)}={EncodeUnreserved(pair.Value)}"));
    }

    private static string EncodeUnreserved(string value)
    {
        var bytes = Encoding.UTF8.GetBytes(value);
        var sb = new StringBuilder(bytes.Length);
        foreach (var b in bytes)
        {
            var isUnreserved = (b >= 'A' && b <= 'Z')
                || (b >= 'a' && b <= 'z')
                || (b >= '0' && b <= '9')
                || b is (byte)'-' or (byte)'.' or (byte)'_' or (byte)'~';
            if (isUnreserved)
                sb.Append((char)b);
            else
                sb.Append('%').Append(b.ToString("X2", CultureInfo.InvariantCulture));
        }
        return sb.ToString();
    }

    private static List<(string Key, string Value)>? ParseQueryPairsStrict(string rawQuery)
    {
        var result = new List<(string Key, string Value)>();
        foreach (var pair in rawQuery.Split('&'))
        {
            if (pair.Length == 0)
                continue;

            var eq = pair.IndexOf('=');
            var rawKey = eq >= 0 ? pair[..eq] : pair;
            var rawValue = eq >= 0 ? pair[(eq + 1)..] : "";

            var decodedKey = DecodeFormComponentStrict(rawKey);
            var decodedValue = DecodeFormComponentStrict(rawValue);
            if (decodedKey is null || decodedValue is null)
                return null;

            result.Add((decodedKey, decodedValue));
        }
        return result;
    }

    private static string? DecodeFormComponentStrict(string raw)
    {
        var sb = new StringBuilder(raw.Length);
        using var byteBuffer = new MemoryStream();

        void FlushBytes()
        {
            if (byteBuffer.Length == 0)
                return;
            var segment = byteBuffer.ToArray();
            byteBuffer.SetLength(0);
            sb.Append(StrictUtf8.GetString(segment));
        }

        try
        {
            for (var i = 0; i < raw.Length; i++)
            {
                var ch = raw[i];
                if (ch == '%')
                {
                    if (i + 2 >= raw.Length
                        || !TryParseHexByte(raw[i + 1], raw[i + 2], out var b))
                    {
                        return null;
                    }
                    byteBuffer.WriteByte(b);
                    i += 2;
                }
                else
                {
                    FlushBytes();
                    sb.Append(ch == '+' ? ' ' : ch);
                }
            }
            FlushBytes();
            return sb.ToString();
        }
        catch (DecoderFallbackException)
        {
            return null;
        }
    }

    private static bool TryParseHexByte(char hi, char lo, out byte value)
    {
        var h = HexVal(hi);
        var l = HexVal(lo);
        if (h < 0 || l < 0)
        {
            value = 0;
            return false;
        }
        value = (byte)((h << 4) | l);
        return true;
    }

    private static int HexVal(char c) => c switch
    {
        >= '0' and <= '9' => c - '0',
        >= 'a' and <= 'f' => c - 'a' + 10,
        >= 'A' and <= 'F' => c - 'A' + 10,
        _ => -1,
    };

    private static int EffectivePort(Uri uri)
    {
        if (!uri.IsDefaultPort)
            return uri.Port;
        return uri.Scheme.ToLowerInvariant() switch
        {
            "https" => 443,
            "http" => 80,
            _ => uri.Port,
        };
    }

    private static string ExtractRawQuery(string rawUri)
    {
        var q = rawUri.IndexOf('?');
        if (q < 0)
            return "";
        var f = rawUri.IndexOf('#', q + 1);
        return f >= 0 ? rawUri[(q + 1)..f] : rawUri[(q + 1)..];
    }

    private static string StripQueryAndFragment(string rawUri)
    {
        var q = rawUri.IndexOf('?');
        var f = rawUri.IndexOf('#');
        var cut = q >= 0 && f >= 0 ? Math.Min(q, f) : Math.Max(q, f);
        return cut >= 0 ? rawUri[..cut] : rawUri;
    }

    private static string ToWirePrompt(AuthPromptToken token) => token switch
    {
        AuthPromptToken.Login => "login",
        AuthPromptToken.Consent => "consent",
        AuthPromptToken.SelectAccount => "select_account",
        AuthPromptToken.None => "none",
        _ => throw new ArgumentOutOfRangeException(nameof(token)),
    };

    private static string? GetTrimmedString(JsonElement obj, string property)
    {
        if (!obj.TryGetProperty(property, out var value) || value.ValueKind != JsonValueKind.String)
            return null;
        return value.GetString()?.Trim();
    }

    private static bool GetBool(JsonElement obj, string property)
    {
        return obj.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.True;
    }
}
