using System.Net;
using System.Text;
using System.Text.Json;
using Xunit;
using Yunle.Support;

namespace Yunle.Support.Tests;

public sealed class SupportFeedbackClientTests
{
    [Fact]
    public void BuildWebSupportUrlIncludesSanitizedParameters()
    {
        string url = SupportFeedbackClient.BuildWebSupportUrl(
            "saier",
            source: "saier-windows",
            appVersion: "v0.4.0",
            errorCode: "desktop_crash");

        Assert.Equal(
            "https://support.yunle.fun/contact?v=1&product=saier&type=ticket&source=saier-windows&appVersion=0.4.0&errorCode=desktop_crash",
            url);
    }

    [Fact]
    public void IsSafeTicketUrlValidatesOriginPathAndGuestFragment()
    {
        const string valid = "https://support.yunle.fun/tickets/fb_123#access=token_abc-1.2";
        Assert.True(SupportFeedbackClient.IsSafeTicketUrl(valid, expectedTicketId: "fb_123", requiringGuestAccess: true));
        Assert.False(SupportFeedbackClient.IsSafeTicketUrl(valid, expectedTicketId: "fb_other"));
        Assert.False(SupportFeedbackClient.IsSafeTicketUrl("https://evil.example/tickets/fb_123#access=tok"));
        Assert.False(SupportFeedbackClient.IsSafeTicketUrl("https://support.yunle.fun/tickets/fb_123?secret=1"));
        Assert.False(SupportFeedbackClient.IsSafeTicketUrl("https://user@support.yunle.fun/tickets/fb_123"));
        Assert.False(SupportFeedbackClient.IsSafeTicketUrl("https://support.yunle.fun/tickets/fb_123", requiringGuestAccess: true));
    }

    [Fact]
    public void SubmissionValidationEnforcesBoundsAndContactChannels()
    {
        var valid = new SupportFeedbackSubmission(
            "saier",
            "problem",
            "  笔刷压感偶尔丢失  ",
            new SupportFeedbackContact("email", " user@example.invalid "),
            new SupportFeedbackContext("saier-windows", "0.4.0"));
        valid.Validate();

        Assert.Throws<SupportFeedbackException>(() =>
            new SupportFeedbackSubmission("saier", "problem", "abc").Validate());
        Assert.Throws<SupportFeedbackException>(() =>
            new SupportFeedbackSubmission("SAIER", "problem", "有效的问题描述").Validate());
        Assert.Throws<SupportFeedbackException>(() =>
            new SupportFeedbackSubmission("saier", "problem", "有效的问题描述",
                new SupportFeedbackContact("sms", "12345")).Validate());
    }

    [Fact]
    public async Task EndToEndGuestSubmitAndSchemaV2DiagnosticsFlow()
    {
        var calls = new List<(string Path, string? Csrf, string? Idem, string Body)>();
        var client = new SupportFeedbackClient(handlerFactory: cookies => new StubHandler(async req =>
        {
            string path = req.RequestUri!.AbsolutePath;
            string body = req.Content is null ? string.Empty : await req.Content.ReadAsStringAsync();
            string? csrf = req.Headers.TryGetValues("x-csrf-token", out var cv) ? cv.FirstOrDefault() : null;
            string? idem = req.Headers.TryGetValues("idempotency-key", out var iv) ? iv.FirstOrDefault() : null;
            calls.Add((path, csrf, idem, body));

            Assert.Equal("https://support.yunle.fun", req.Headers.GetValues("Origin").Single());

            if (path == "/api/v1/feedback/guest")
            {
                cookies.Add(new Uri("https://support.yunle.fun"),
                    new Cookie(SupportFeedbackClient.GuestCookieName, "synthetic", "/", "support.yunle.fun")
                    {
                        Secure = true,
                        HttpOnly = true,
                    });
                return JsonResponse(HttpStatusCode.OK, """{"kind":"guest","csrfToken":"csrf-123"}""");
            }
            if (path == "/api/v1/private-feedback")
            {
                return JsonResponse(HttpStatusCode.OK,
                    """{"receipt":{"id":"fb_1","productId":"saier","status":"received","createdAt":"2026-12-22T00:00:00Z","ticketId":"fb_1","ticketUrl":"https://support.yunle.fun/tickets/fb_1#access=tok"}}""");
            }
            if (path == "/api/v1/tickets/fb_1/diagnostics")
            {
                return JsonResponse(HttpStatusCode.OK, """{"ok":true}""");
            }
            return JsonResponse(HttpStatusCode.NotFound, """{"code":"NOT_FOUND"}""");
        }));

        var session = await client.ConnectGuestAsync();
        Assert.Equal("guest", session.Kind);

        var receipt = await client.SubmitPrivateFeedbackAsync(
            session,
            new SupportFeedbackSubmission(
                "saier",
                "problem",
                "打开工程失败，附带脱敏日志。",
                new SupportFeedbackContact("wechat", "  wx_demo  "),
                new SupportFeedbackContext("saier-windows", "0.4.0")),
            "idem-key-12345678");
        Assert.Equal("fb_1", receipt.TicketId);

        const string diag = """{"schema":2,"version":"0.4.0","platform":"windows-x86_64","logs":[{"time":1,"level":"error","message":"boom"}]}""";
        await client.AttachDiagnosticsJsonAsync(session, "fb_1", diag);

        Assert.Equal(3, calls.Count);
        Assert.Equal("/api/v1/feedback/guest", calls[0].Path);
        Assert.Equal("/api/v1/private-feedback", calls[1].Path);
        Assert.Equal("csrf-123", calls[1].Csrf);
        Assert.Equal("idem-key-12345678", calls[1].Idem);
        using var submitDoc = JsonDocument.Parse(calls[1].Body);
        Assert.Equal("wx_demo", submitDoc.RootElement.GetProperty("contact").GetProperty("value").GetString());
        Assert.Equal("/api/v1/tickets/fb_1/diagnostics", calls[2].Path);
        Assert.Equal("csrf-123", calls[2].Csrf);
    }

    [Fact]
    public async Task AttachDiagnosticsRejectsInvalidOrOversizedPayloads()
    {
        int networkCalls = 0;
        var client = new SupportFeedbackClient(handlerFactory: _ => new StubHandler(_ =>
        {
            networkCalls++;
            return Task.FromResult(JsonResponse(HttpStatusCode.OK, """{"ok":true}"""));
        }));
        var session = new SupportFeedbackSession("guest", "csrf", new CookieContainer());
        string oversized = "{\"schema\":2,\"pad\":\"" + new string('a', SupportFeedbackClient.MaxDiagnosticsBytes) + "\"}";

        await Assert.ThrowsAsync<SupportFeedbackException>(() =>
            client.AttachDiagnosticsJsonAsync(session, "../bad", """{"schema":2}"""));
        await Assert.ThrowsAsync<SupportFeedbackException>(() =>
            client.AttachDiagnosticsJsonAsync(session, "fb_1", string.Empty));
        await Assert.ThrowsAsync<SupportFeedbackException>(() =>
            client.AttachDiagnosticsJsonAsync(session, "fb_1", """{"schema":3}"""));
        await Assert.ThrowsAsync<SupportFeedbackException>(() =>
            client.AttachDiagnosticsJsonAsync(session, "fb_1", oversized));
        Assert.Equal(0, networkCalls);
    }

    private static HttpResponseMessage JsonResponse(HttpStatusCode status, string json)
        => new(status)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };

    private sealed class StubHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> handler) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => handler(request);
    }
}
