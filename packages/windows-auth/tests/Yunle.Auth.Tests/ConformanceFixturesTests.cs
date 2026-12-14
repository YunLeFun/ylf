using System.Text.Json;
using Xunit;

namespace Yunle.Auth.Tests;

public sealed class ConformanceFixturesTests
{
    private static JsonDocument LoadFixtures()
    {
        var direct = Path.Combine(AppContext.BaseDirectory, "fixtures.json");
        if (File.Exists(direct))
            return JsonDocument.Parse(File.ReadAllText(direct));

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidateA = Path.Combine(dir.FullName, "auth-conformance", "fixtures.json");
            if (File.Exists(candidateA))
                return JsonDocument.Parse(File.ReadAllText(candidateA));

            var candidateB = Path.Combine(dir.FullName, "packages", "auth-conformance", "fixtures.json");
            if (File.Exists(candidateB))
                return JsonDocument.Parse(File.ReadAllText(candidateB));

            dir = dir.Parent;
        }

        throw new FileNotFoundException($"Could not locate auth-conformance/fixtures.json from {AppContext.BaseDirectory}");
    }

    private static bool AppliesToWindows(JsonElement item)
    {
        if (!item.TryGetProperty("appliesTo", out var arr) || arr.ValueKind != JsonValueKind.Array)
            return false;
        return arr.EnumerateArray().Any(e => string.Equals(e.GetString(), "windows", StringComparison.Ordinal));
    }

    [Fact]
    public void PkceFixturesMatch()
    {
        using var doc = LoadFixtures();
        var count = 0;

        foreach (var tc in doc.RootElement.GetProperty("pkce").EnumerateArray())
        {
            if (!AppliesToWindows(tc))
                continue;

            count++;
            var verifier = tc.GetProperty("verifier").GetString()!;
            var expectedValid = tc.GetProperty("expectedValid").GetBoolean();

            Assert.Equal(expectedValid, PkceUtils.IsValidCodeVerifier(verifier));
            if (expectedValid && tc.TryGetProperty("expectedChallenge", out var expectedChallenge))
            {
                Assert.Equal(expectedChallenge.GetString(), PkceUtils.ComputeCodeChallenge(verifier));
            }
            else if (!expectedValid)
            {
                Assert.Throws<YunleAuthException>(() => PkceUtils.ComputeCodeChallenge(verifier));
            }
        }

        Assert.True(count > 0);
    }

    [Fact]
    public void UrlSecurityFixturesMatch()
    {
        using var doc = LoadFixtures();
        var count = 0;

        foreach (var tc in doc.RootElement.GetProperty("urlSecurity").EnumerateArray())
        {
            if (!AppliesToWindows(tc))
                continue;

            count++;
            var url = tc.GetProperty("url").GetString()!;
            var allowLocalhost = tc.GetProperty("allowLocalhostHttp").GetBoolean();
            var expectedSecure = tc.GetProperty("expectedSecure").GetBoolean();
            var expectedIssuerEl = tc.GetProperty("expectedNormalizedIssuer");

            Assert.Equal(expectedSecure, OAuthProtocol.IsSecureAuthUrl(url, allowLocalhost));

            if (expectedIssuerEl.ValueKind == JsonValueKind.Null)
            {
                Assert.Throws<YunleAuthException>(() => OAuthProtocol.NormalizeIssuerUrl(url, allowLocalhost));
            }
            else
            {
                Assert.Equal(expectedIssuerEl.GetString(), OAuthProtocol.NormalizeIssuerUrl(url, allowLocalhost));
            }
        }

        Assert.True(count > 0);
    }

    [Fact]
    public void NativeCallbackFixturesMatch()
    {
        using var doc = LoadFixtures();
        var count = 0;

        foreach (var tc in doc.RootElement.GetProperty("nativeCallbacks").EnumerateArray())
        {
            if (!AppliesToWindows(tc))
                continue;

            count++;
            var redirectEl = tc.GetProperty("redirect");
            var redirectType = redirectEl.GetProperty("type").GetString();
            AuthRedirect redirect = redirectType switch
            {
                "customScheme" => AuthRedirect.CustomScheme(
                    redirectEl.GetProperty("scheme").GetString()!,
                    redirectEl.GetProperty("path").GetString()!),
                "https" => AuthRedirect.Https(redirectEl.GetProperty("url").GetString()!),
                _ => throw new InvalidOperationException($"Unknown redirect type {redirectType}"),
            };

            var expectedIssuer = tc.GetProperty("expectedIssuer").GetString()!;
            var requireIss = tc.GetProperty("requireIss").GetBoolean();
            var callbackUrl = tc.GetProperty("callbackUrl").GetString()!;
            var expected = tc.GetProperty("expected");
            var expectedOk = expected.GetProperty("ok").GetBoolean();

            var result = OAuthProtocol.ParseNativeCallbackUri(callbackUrl, redirect, expectedIssuer, requireIss);

            if (expectedOk)
            {
                var success = Assert.IsType<CallbackParseResult.Success>(result);
                Assert.Equal(expected.GetProperty("code").GetString(), success.Code);
                Assert.Equal(expected.GetProperty("state").GetString(), success.State);
                if (expected.TryGetProperty("iss", out var issEl) && issEl.ValueKind == JsonValueKind.String)
                    Assert.Equal(issEl.GetString(), success.Iss);
            }
            else
            {
                var failure = Assert.IsType<CallbackParseResult.Failure>(result);
                var expectedReason = expected.GetProperty("reason").GetString()!;
                switch (expectedReason)
                {
                    case "invalid_callback":
                        Assert.Equal(YunleAuthErrorCode.InvalidCallback, failure.Code);
                        break;
                    case "issuer_mismatch":
                        Assert.Equal(YunleAuthErrorCode.IssuerMismatch, failure.Code);
                        break;
                    case "missing_issuer":
                        Assert.Equal(YunleAuthErrorCode.MissingIssuer, failure.Code);
                        break;
                    case "provider_error":
                        Assert.Equal(YunleAuthErrorCode.ProviderError, failure.Code);
                        Assert.Equal(expected.GetProperty("error").GetString(), failure.OAuthError);
                        Assert.Equal(expected.GetProperty("errorDescription").GetString(), failure.Message);
                        break;
                    default:
                        throw new InvalidOperationException($"Unknown failure reason {expectedReason}");
                }

                if (expected.TryGetProperty("state", out var stateEl) && stateEl.ValueKind == JsonValueKind.String)
                    Assert.Equal(stateEl.GetString(), failure.State);
            }
        }

        Assert.True(count > 0);
    }

    [Fact]
    public void UserInfoFixturesMatch()
    {
        using var doc = LoadFixtures();
        var count = 0;

        foreach (var tc in doc.RootElement.GetProperty("userinfo").EnumerateArray())
        {
            if (!AppliesToWindows(tc))
                continue;

            count++;
            var allowLocalhost = tc.GetProperty("allowLocalhostHttp").GetBoolean();
            var payload = tc.GetProperty("payload");
            var expected = tc.GetProperty("expected");
            var expectedOk = expected.GetProperty("ok").GetBoolean();

            if (expectedOk)
            {
                var info = OAuthProtocol.ParseUserInfo(payload, allowLocalhost);
                Assert.Equal(expected.GetProperty("sub").GetString(), info.Sub);

                var expectedName = expected.GetProperty("displayName");
                Assert.Equal(expectedName.ValueKind == JsonValueKind.Null ? null : expectedName.GetString(), info.DisplayName);

                var expectedAvatar = expected.GetProperty("avatarUrl");
                Assert.Equal(expectedAvatar.ValueKind == JsonValueKind.Null ? null : expectedAvatar.GetString(), info.AvatarUrl);

                Assert.Equal(expected.GetProperty("hasProfileClaims").GetBoolean(), info.HasProfileClaims);
                Assert.Equal(expected.GetProperty("pictureRejected").GetBoolean(), info.PictureRejected);
            }
            else
            {
                var ex = Assert.Throws<YunleAuthException>(() => OAuthProtocol.ParseUserInfo(payload, allowLocalhost));
                var expectedReason = expected.GetProperty("reason").GetString();
                if (expectedReason == "inactive_account")
                    Assert.Equal(YunleAuthErrorCode.InactiveAccount, ex.Code);
                else if (expectedReason == "missing_sub")
                    Assert.Equal("missing_sub", ex.OAuthError);
            }
        }

        Assert.True(count > 0);
    }
}
