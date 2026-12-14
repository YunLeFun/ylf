using System.Text.Json.Serialization;

namespace Yunle.Auth;

public enum AuthSignInMode
{
    Standard,
    SwitchAccount,
}

public enum AuthPromptToken
{
    Login,
    Consent,
    SelectAccount,
    None,
}

public enum AuthSessionStatus
{
    Guest,
    Authenticated,
    ReauthRequired,
}

public enum YunleAuthErrorCode
{
    InvalidConfiguration,
    InvalidCallback,
    IssuerMismatch,
    MissingIssuer,
    StateMismatch,
    FlowExpired,
    FlowNotFound,
    ProviderError,
    TokenRequestFailed,
    InvalidGrant,
    InactiveAccount,
    SubjectMismatch,
    StorageError,
    NetworkError,
    Canceled,
}

public sealed class YunleAuthException : Exception
{
    public YunleAuthErrorCode Code { get; }
    public int? HttpStatus { get; }
    public string? OAuthError { get; }

    public YunleAuthException(
        YunleAuthErrorCode code,
        string message,
        int? httpStatus = null,
        string? oauthError = null,
        Exception? innerException = null)
        : base(message, innerException)
    {
        Code = code;
        HttpStatus = httpStatus;
        OAuthError = oauthError;
    }
}

public abstract record AuthRedirect
{
    private AuthRedirect() { }

    public abstract string UriString { get; }

    public sealed record HttpsRedirect(Uri Url) : AuthRedirect
    {
        public override string UriString => Url.AbsoluteUri;
    }

    public sealed record CustomSchemeRedirect(string Scheme, string Path) : AuthRedirect
    {
        public string NormalizedPath => Path.StartsWith('/') ? Path : $"/{Path}";
        public override string UriString => $"{Scheme.ToLowerInvariant()}:{NormalizedPath}";
    }

    public static AuthRedirect Https(Uri url) => new HttpsRedirect(url);
    public static AuthRedirect Https(string url) => new HttpsRedirect(new Uri(url, UriKind.Absolute));
    public static AuthRedirect CustomScheme(string scheme, string path) => new CustomSchemeRedirect(scheme, path);
}

public sealed record AuthEndpointOverrides
{
    public Uri? AuthorizationEndpoint { get; init; }
    public Uri? TokenEndpoint { get; init; }
    public Uri? UserInfoEndpoint { get; init; }
    public Uri? RevocationEndpoint { get; init; }
}

public sealed record YunleAuthConfig
{
    public const string DefaultIssuerUrl = "https://auth.yunle.fun/api/auth";

    public required string ClientId { get; init; }
    public required AuthRedirect Redirect { get; init; }
    public required string Resource { get; init; }
    public required IReadOnlyList<string> Scopes { get; init; }
    public required string StorageNamespace { get; init; }
    public string IssuerUrl { get; init; } = DefaultIssuerUrl;
    public bool AllowLocalhostHttp { get; init; }
    public bool RequireIss { get; init; } = true;
    public AuthEndpointOverrides EndpointOverrides { get; init; } = new();
    public long PendingFlowTtlMs { get; init; } = 10 * 60 * 1000;
}

public sealed record ResolvedAuthEndpoints(
    string Issuer,
    Uri AuthorizationEndpoint,
    Uri TokenEndpoint,
    Uri UserInfoEndpoint,
    Uri? RevocationEndpoint
);

public sealed record AuthProfile(
    string Subject,
    string? DisplayName,
    string? AvatarUrl,
    long UpdatedAtMs
);

public sealed record AuthSnapshot(
    AuthSessionStatus Status,
    string? Subject = null,
    AuthProfile? Profile = null,
    string? ErrorMessage = null
)
{
    public static AuthSnapshot Guest { get; } = new(AuthSessionStatus.Guest);
}

public sealed record PersistedAuthSession(
    string Namespace,
    string Issuer,
    string ClientId,
    string Resource,
    string SessionId,
    string Subject,
    string RefreshToken,
    AuthProfile Profile,
    long UpdatedAtMs,
    bool RequiresReauth = false
);

public sealed record PendingSignInRequest(
    Guid AttemptId,
    Uri AuthorizationUri,
    AuthRedirect Redirect,
    string RedirectUri,
    string State,
    string Nonce,
    string CodeVerifier,
    long CreatedAtMs,
    long ExpiresAtMs,
    AuthSignInMode Mode
);

public sealed record PersistedPendingFlow(
    string Namespace,
    Guid AttemptId,
    string RedirectUri,
    string State,
    string Nonce,
    string CodeVerifier,
    long CreatedAtMs,
    long ExpiresAtMs,
    AuthSignInMode Mode
);

public sealed record AuthUserInfo(
    string Sub,
    string? DisplayName,
    string? AvatarUrl,
    bool HasProfileClaims,
    bool PictureRejected,
    string? Email = null,
    string? PhoneNumber = null
);

public sealed record TokenExchangeResponse
{
    [JsonPropertyName("access_token")]
    public string AccessToken { get; init; } = "";

    [JsonPropertyName("refresh_token")]
    public string? RefreshToken { get; init; }

    [JsonPropertyName("expires_in")]
    public long ExpiresIn { get; init; }

    [JsonPropertyName("token_type")]
    public string? TokenType { get; init; }

    [JsonPropertyName("scope")]
    public string? Scope { get; init; }

    [JsonPropertyName("id_token")]
    public string? IdToken { get; init; }
}

public abstract record CallbackParseResult
{
    private CallbackParseResult() { }

    public sealed record Success(string Code, string State, string? Iss) : CallbackParseResult;
    public sealed record Failure(YunleAuthErrorCode Code, string Message, string? State = null, string? OAuthError = null) : CallbackParseResult;
}
