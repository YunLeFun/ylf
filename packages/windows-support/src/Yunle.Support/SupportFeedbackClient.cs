using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Yunle.Support;

/// <summary>
/// Direct HTTPS client for YunLeFun Support private feedback tickets and redacted diagnostics (schema v1/v2).
/// Uses an ephemeral cookie container, rejects redirects, and never logs ticket URLs or contents.
/// </summary>
public sealed partial class SupportFeedbackClient
{
    public const string DefaultOrigin = "https://support.yunle.fun";
    public const string GuestCookieName = "__Host-ylf-support-guest";
    public const int MaxDiagnosticsBytes = 65_536;

    private readonly Uri _origin;
    private readonly Func<CookieContainer, HttpMessageHandler>? _handlerFactory;

    public SupportFeedbackClient(
        Uri? origin = null,
        Func<CookieContainer, HttpMessageHandler>? handlerFactory = null)
    {
        _origin = SanitizeOrigin(origin ?? new Uri(DefaultOrigin));
        _handlerFactory = handlerFactory;
    }

    public Uri Origin => _origin;

    [GeneratedRegex(@"^[A-Za-z0-9_-]{1,128}$", RegexOptions.CultureInvariant)]
    private static partial Regex IdentifierPattern();

    [GeneratedRegex(@"^[A-Za-z0-9_-]{8,128}$", RegexOptions.CultureInvariant)]
    private static partial Regex IdempotencyKeyPattern();

    [GeneratedRegex(@"^[A-Za-z0-9._-]{1,8192}$", RegexOptions.CultureInvariant)]
    private static partial Regex GuestAccessTokenPattern();

    public static bool IsValidIdentifier(string? value)
        => !string.IsNullOrEmpty(value) && IdentifierPattern().IsMatch(value);

    public static string BuildWebSupportUrl(
        string productId,
        string? source = null,
        string? appVersion = null,
        string? errorCode = null,
        string intent = "ticket",
        Uri? origin = null)
    {
        Uri baseOrigin = SanitizeOrigin(origin ?? new Uri(DefaultOrigin));
        var sb = new StringBuilder(baseOrigin.GetLeftPart(UriPartial.Authority))
            .Append("/contact?v=1&product=")
            .Append(Uri.EscapeDataString(productId.Trim()))
            .Append("&type=")
            .Append(Uri.EscapeDataString(intent.Trim()));

        if (!string.IsNullOrWhiteSpace(source))
        {
            sb.Append("&source=").Append(Uri.EscapeDataString(source.Trim()));
        }
        if (!string.IsNullOrWhiteSpace(appVersion))
        {
            sb.Append("&appVersion=").Append(Uri.EscapeDataString(appVersion.Trim().TrimStart('v')));
        }
        if (!string.IsNullOrWhiteSpace(errorCode))
        {
            sb.Append("&errorCode=").Append(Uri.EscapeDataString(errorCode.Trim()));
        }
        return sb.ToString();
    }

    public static bool IsSafeTicketUrl(
        string? url,
        string? expectedTicketId = null,
        bool requiringGuestAccess = false,
        Uri? origin = null)
    {
        if (string.IsNullOrWhiteSpace(url) || url.Length > 8192)
            return false;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri))
            return false;

        Uri baseOrigin = SanitizeOrigin(origin ?? new Uri(DefaultOrigin));
        if (!string.Equals(uri.Scheme, baseOrigin.Scheme, StringComparison.OrdinalIgnoreCase)
            || !string.Equals(uri.Host, baseOrigin.Host, StringComparison.OrdinalIgnoreCase)
            || uri.Port != baseOrigin.Port
            || !string.IsNullOrEmpty(uri.UserInfo)
            || !string.IsNullOrEmpty(uri.Query))
        {
            return false;
        }

        if (expectedTicketId is not null)
        {
            if (!IsValidIdentifier(expectedTicketId)
                || !string.Equals(uri.AbsolutePath, $"/tickets/{expectedTicketId}", StringComparison.Ordinal))
            {
                return false;
            }
        }
        else if (!uri.AbsolutePath.StartsWith("/tickets/", StringComparison.Ordinal))
        {
            return false;
        }

        if (requiringGuestAccess)
        {
            string fragment = uri.Fragment.TrimStart('#');
            if (!fragment.StartsWith("access=", StringComparison.Ordinal) || fragment.Contains('&'))
                return false;
            string token = fragment["access=".Length..];
            if (!GuestAccessTokenPattern().IsMatch(token))
                return false;
        }
        return true;
    }

    public async Task<SupportFeedbackSession> ConnectGuestAsync(CancellationToken ct = default)
    {
        var cookies = new CookieContainer();
        using var client = CreateClient(cookies);
        using var req = CreateJsonPost("/api/v1/feedback/guest", "{}", csrfToken: null, idempotencyKey: null);
        using var res = await client.SendAsync(req, ct).ConfigureAwait(false);
        string body = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            throw CreateHttpError(res.StatusCode, body, "无法连接云乐坊支持中心，请稍后重试。");
        }

        using var doc = ParseJsonObject(body);
        string kind = doc.RootElement.TryGetProperty("kind", out var k) && k.ValueKind == JsonValueKind.String
            ? k.GetString() ?? string.Empty
            : string.Empty;
        string csrf = doc.RootElement.TryGetProperty("csrfToken", out var c) && c.ValueKind == JsonValueKind.String
            ? c.GetString() ?? string.Empty
            : string.Empty;

        var cookieList = cookies.GetCookies(_origin);
        if (kind != "guest" || string.IsNullOrWhiteSpace(csrf) || csrf.Length > 1024 || cookieList[GuestCookieName] is null)
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidResponse,
                "支持中心会话初始化异常，请稍后重试或改用网页提交。",
                (int)res.StatusCode);
        }
        return new SupportFeedbackSession(kind, csrf, cookies);
    }

    public async Task<SupportFeedbackReceipt> SubmitPrivateFeedbackAsync(
        SupportFeedbackSession session,
        SupportFeedbackSubmission payload,
        string idempotencyKey,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(session);
        ArgumentNullException.ThrowIfNull(payload);
        payload.Validate();
        if (string.IsNullOrEmpty(idempotencyKey) || !IdempotencyKeyPattern().IsMatch(idempotencyKey))
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "提交幂等键格式无效。");
        }

        var normalized = payload with
        {
            Description = payload.Description.Trim(),
            Contact = payload.Contact is null
                ? null
                : new SupportFeedbackContact(payload.Contact.Channel.Trim(), payload.Contact.Value.Trim()),
        };
        string json = JsonSerializer.Serialize(normalized, SupportJsonContext.Default.SupportFeedbackSubmission);
        using var client = CreateClient(session.Cookies);
        using var req = CreateJsonPost("/api/v1/private-feedback", json, session.CsrfToken, idempotencyKey);
        using var res = await client.SendAsync(req, ct).ConfigureAwait(false);
        string body = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            throw CreateHttpError(res.StatusCode, body, "反馈提交失败，请重试或改用网页提交。");
        }

        using var doc = ParseJsonObject(body);
        if (!doc.RootElement.TryGetProperty("receipt", out var receiptEl))
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidResponse,
                "提交结果未确认，请保留当前内容后重试。",
                (int)res.StatusCode);
        }
        var receipt = receiptEl.Deserialize(SupportJsonContext.Default.SupportFeedbackReceipt);
        if (receipt is null
            || !IsValidIdentifier(receipt.Id)
            || !string.Equals(receipt.ProductId, normalized.ProductId, StringComparison.Ordinal)
            || (receipt.TicketId is not null && !IsValidIdentifier(receipt.TicketId)))
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidResponse,
                "提交回执格式异常，请稍后重试。",
                (int)res.StatusCode);
        }
        return receipt;
    }

    public async Task AttachDiagnosticsJsonAsync(
        SupportFeedbackSession session,
        string ticketId,
        string diagnosticsJson,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(session);
        if (!IsValidIdentifier(ticketId))
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "工单编号无效，无法上传诊断日志。");
        }
        ValidateDiagnosticsJson(diagnosticsJson);

        using var client = CreateClient(session.Cookies);
        string path = $"/api/v1/tickets/{Uri.EscapeDataString(ticketId)}/diagnostics";
        using var req = CreateJsonPost(path, diagnosticsJson, session.CsrfToken, idempotencyKey: null);
        using var res = await client.SendAsync(req, ct).ConfigureAwait(false);
        string body = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            throw CreateHttpError(res.StatusCode, body, "诊断日志上传失败，工单已创建，可重试上传。");
        }

        using var doc = ParseJsonObject(body);
        bool ok = doc.RootElement.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
        if (!ok)
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidResponse,
                "诊断日志上传结果未确认，可重试上传。",
                (int)res.StatusCode);
        }
    }

    private static void ValidateDiagnosticsJson(string diagnosticsJson)
    {
        if (string.IsNullOrWhiteSpace(diagnosticsJson))
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "诊断日志为空，无法上传。");
        }
        int bytes = Encoding.UTF8.GetByteCount(diagnosticsJson);
        if (bytes is 0 or > MaxDiagnosticsBytes)
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "诊断日志大小超过 64 KiB 上限。");
        }
        try
        {
            using var doc = JsonDocument.Parse(diagnosticsJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !doc.RootElement.TryGetProperty("schema", out var schemaEl)
                || schemaEl.ValueKind != JsonValueKind.Number
                || !schemaEl.TryGetInt32(out int schema)
                || schema is not (1 or 2))
            {
                throw new SupportFeedbackException(
                    SupportFeedbackErrorKind.InvalidInput,
                    "诊断日志格式无效（仅支持 schema 1 或 2）。");
            }
        }
        catch (JsonException)
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "诊断日志不是有效的 JSON 对象。");
        }
    }

    private static JsonDocument ParseJsonObject(string body)
    {
        try
        {
            var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                doc.Dispose();
                throw new SupportFeedbackException(
                    SupportFeedbackErrorKind.InvalidResponse,
                    "支持中心返回了非预期的响应格式。");
            }
            return doc;
        }
        catch (JsonException)
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidResponse,
                "支持中心返回了无法解析的响应。");
        }
    }

    private static Uri SanitizeOrigin(Uri origin)
    {
        bool isLoopback = origin.IsLoopback;
        bool allowedScheme = origin.Scheme == Uri.UriSchemeHttps
            || (origin.Scheme == Uri.UriSchemeHttp && isLoopback);
        if (!allowedScheme || !string.IsNullOrEmpty(origin.UserInfo))
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "支持中心地址必须使用 HTTPS 且不包含凭据。");
        }
        return new Uri(origin.GetLeftPart(UriPartial.Authority));
    }

    private HttpClient CreateClient(CookieContainer cookies)
    {
        HttpMessageHandler handler = _handlerFactory is not null
            ? _handlerFactory(cookies)
            : new HttpClientHandler
            {
                AllowAutoRedirect = false,
                UseCookies = true,
                CookieContainer = cookies,
            };
        return new HttpClient(handler)
        {
            BaseAddress = _origin,
            Timeout = TimeSpan.FromSeconds(20),
        };
    }

    private HttpRequestMessage CreateJsonPost(string relativePath, string json, string? csrfToken, string? idempotencyKey)
    {
        var req = new HttpRequestMessage(HttpMethod.Post, relativePath)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        req.Headers.TryAddWithoutValidation("Origin", _origin.GetLeftPart(UriPartial.Authority));
        if (!string.IsNullOrWhiteSpace(csrfToken))
        {
            req.Headers.TryAddWithoutValidation("x-csrf-token", csrfToken);
        }
        if (!string.IsNullOrWhiteSpace(idempotencyKey))
        {
            req.Headers.TryAddWithoutValidation("idempotency-key", idempotencyKey);
        }
        return req;
    }

    private static SupportFeedbackException CreateHttpError(HttpStatusCode status, string body, string fallback)
    {
        string? code = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind == JsonValueKind.Object
                && doc.RootElement.TryGetProperty("code", out var c)
                && c.ValueKind == JsonValueKind.String)
            {
                code = c.GetString();
            }
        }
        catch
        {
            // Ignore non-JSON error responses.
        }

        var (kind, msg) = status switch
        {
            HttpStatusCode.TooManyRequests => (SupportFeedbackErrorKind.Throttled, "操作过于频繁，请稍后再试。"),
            HttpStatusCode.Unauthorized => (SupportFeedbackErrorKind.Unauthorized, "支持中心会话校验失败，请重新打开反馈窗口。"),
            HttpStatusCode.Forbidden => (SupportFeedbackErrorKind.Forbidden, "支持中心会话校验失败，请重新打开反馈窗口。"),
            HttpStatusCode.BadRequest => (SupportFeedbackErrorKind.InvalidInput, "请检查描述内容（5–4000 字）和联系方式格式。"),
            _ => (SupportFeedbackErrorKind.Unavailable, fallback),
        };
        return new SupportFeedbackException(kind, msg, (int)status, code);
    }
}
