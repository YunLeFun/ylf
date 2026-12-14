using System.Security.Cryptography;
using System.Text;

namespace Yunle.Auth;

public static class PkceUtils
{
    public static string GenerateRandomToken(int byteCount = 32)
    {
        if (byteCount <= 0)
            throw new ArgumentOutOfRangeException(nameof(byteCount));

        Span<byte> bytes = byteCount <= 256 ? stackalloc byte[byteCount] : new byte[byteCount];
        RandomNumberGenerator.Fill(bytes);
        return Base64UrlEncode(bytes);
    }

    public static bool IsValidCodeVerifier(string? verifier)
    {
        if (string.IsNullOrEmpty(verifier) || verifier.Length < 43 || verifier.Length > 128)
            return false;

        foreach (var ch in verifier)
        {
            var isUnreserved = (ch >= 'A' && ch <= 'Z')
                || (ch >= 'a' && ch <= 'z')
                || (ch >= '0' && ch <= '9')
                || ch is '-' or '.' or '_' or '~';
            if (!isUnreserved)
                return false;
        }

        return true;
    }

    public static string ComputeCodeChallenge(string verifier)
    {
        if (!IsValidCodeVerifier(verifier))
        {
            throw new YunleAuthException(
                YunleAuthErrorCode.InvalidConfiguration,
                "Invalid PKCE code_verifier: must be 43-128 unreserved RFC 7636 characters.");
        }

        var asciiBytes = Encoding.ASCII.GetBytes(verifier);
        Span<byte> hash = stackalloc byte[32];
        SHA256.HashData(asciiBytes, hash);
        return Base64UrlEncode(hash);
    }

    public static string Base64UrlEncode(ReadOnlySpan<byte> bytes)
    {
        var base64 = Convert.ToBase64String(bytes);
        return base64.TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    public static byte[]? Base64UrlDecode(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
            return null;

        var padded = input.Replace('-', '+').Replace('_', '/');
        var mod = padded.Length % 4;
        if (mod == 2)
            padded += "==";
        else if (mod == 3)
            padded += "=";
        else if (mod == 1)
            return null;

        try
        {
            return Convert.FromBase64String(padded);
        }
        catch (FormatException)
        {
            return null;
        }
    }
}
