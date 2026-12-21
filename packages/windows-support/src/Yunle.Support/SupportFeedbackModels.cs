using System.Net;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Yunle.Support;

public sealed record SupportFeedbackSession(string Kind, string CsrfToken, CookieContainer Cookies);

public sealed record SupportFeedbackContact(
    [property: JsonPropertyName("channel")] string Channel,
    [property: JsonPropertyName("value")] string Value)
{
    public static readonly IReadOnlySet<string> AllowedChannels = new HashSet<string>(StringComparer.Ordinal)
    {
        "email",
        "wechat",
        "phone",
        "other",
    };

    public void Validate()
    {
        string normalizedChannel = Channel?.Trim() ?? string.Empty;
        string normalizedValue = Value?.Trim() ?? string.Empty;
        if (!AllowedChannels.Contains(normalizedChannel) || normalizedValue.Length is 0 or > 200)
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "请检查联系方式渠道与内容（不超过 200 个字符）。");
        }
    }
}

public sealed record SupportFeedbackContext(
    [property: JsonPropertyName("source")] string Source,
    [property: JsonPropertyName("version")] string Version);

public sealed partial record SupportFeedbackSubmission(
    [property: JsonPropertyName("productId")] string ProductId,
    [property: JsonPropertyName("category")] string Category,
    [property: JsonPropertyName("description")] string Description,
    [property: JsonPropertyName("contact")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    SupportFeedbackContact? Contact = null,
    [property: JsonPropertyName("context")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    SupportFeedbackContext? Context = null)
{
    private static readonly IReadOnlySet<string> AllowedCategories = new HashSet<string>(StringComparer.Ordinal)
    {
        "problem",
        "suggestion",
        "other",
    };

    [GeneratedRegex(@"^[a-z][a-z0-9_-]{0,63}$", RegexOptions.CultureInvariant)]
    private static partial Regex ProductIdPattern();

    public void Validate()
    {
        string trimmedDescription = Description?.Trim() ?? string.Empty;
        if (string.IsNullOrEmpty(ProductId)
            || !ProductIdPattern().IsMatch(ProductId)
            || !AllowedCategories.Contains(Category ?? string.Empty)
            || trimmedDescription.Length is < 5 or > 4000)
        {
            throw new SupportFeedbackException(
                SupportFeedbackErrorKind.InvalidInput,
                "请填写 5 至 4000 个字符的问题描述。");
        }
        Contact?.Validate();
    }
}

public sealed record SupportFeedbackReceipt(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("productId")] string ProductId,
    [property: JsonPropertyName("status")] string? Status = null,
    [property: JsonPropertyName("createdAt")] string? CreatedAt = null,
    [property: JsonPropertyName("ticketId")] string? TicketId = null,
    [property: JsonPropertyName("ticketUrl")] string? TicketUrl = null);

public enum SupportFeedbackErrorKind
{
    InvalidInput,
    Unauthorized,
    Forbidden,
    Throttled,
    InvalidResponse,
    Unavailable,
}

public sealed class SupportFeedbackException(
    SupportFeedbackErrorKind kind,
    string message,
    int statusCode = 0,
    string? code = null) : Exception(message)
{
    public SupportFeedbackErrorKind Kind { get; } = kind;
    public int StatusCode { get; } = statusCode;
    public string? Code { get; } = code;
}

[JsonSourceGenerationOptions(DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(SupportFeedbackSubmission))]
[JsonSerializable(typeof(SupportFeedbackReceipt))]
internal sealed partial class SupportJsonContext : JsonSerializerContext;
