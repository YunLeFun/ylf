import CryptoKit
import Foundation
import Security

public enum PkceUtils {
    /// Generates cryptographically secure random bytes encoded as unpadded base64url.
    public static func generateRandomToken(byteCount: Int) throws -> String {
        guard (16...256).contains(byteCount) else {
            throw YunleAuthError.invalidConfiguration("byteCount must be between 16 and 256")
        }
        var bytes = [UInt8](repeating: 0, count: byteCount)
        let status = SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes)
        guard status == errSecSuccess else {
            throw YunleAuthError.storageUnavailable("系统随机数生成失败（OSStatus \(status)）")
        }
        return base64URL(Data(bytes))
    }

    /// Validates an RFC 7636 PKCE code_verifier (43-128 unreserved characters).
    public static func isValidVerifier(_ value: String) -> Bool {
        let count = value.utf8.count
        guard (43...128).contains(count) else {
            return false
        }
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x30...0x39, // 0-9
                 0x41...0x5A, // A-Z
                 0x61...0x7A, // a-z
                 0x2D,        // -
                 0x2E,        // .
                 0x5F,        // _
                 0x7E:        // ~
                continue
            default:
                return false
            }
        }
        return true
    }

    /// Computes an RFC 7636 S256 code_challenge from a validated code_verifier.
    public static func computeCodeChallenge(_ verifier: String) throws -> String {
        guard isValidVerifier(verifier) else {
            throw YunleAuthError.invalidConfiguration("Invalid PKCE code_verifier: must be 43-128 unreserved characters")
        }
        return sha256Base64URL(Data(verifier.utf8))
    }

    /// Computes SHA-256 of arbitrary data encoded as unpadded base64url.
    public static func sha256Base64URL(_ data: Data) -> String {
        base64URL(Data(SHA256.hash(data: data)))
    }

    public static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Strictly decodes an unpadded RFC 4648 §5 base64url string.
    public static func decodeBase64URL(_ value: String) -> Data? {
        guard !value.isEmpty,
              value.count % 4 != 1,
              value.unicodeScalars.allSatisfy({
                  ($0.value >= 0x30 && $0.value <= 0x39)
                      || ($0.value >= 0x41 && $0.value <= 0x5A)
                      || ($0.value >= 0x61 && $0.value <= 0x7A)
                      || $0.value == 0x2D
                      || $0.value == 0x5F
              })
        else {
            return nil
        }
        let standard = value
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padded = standard + String(repeating: "=", count: (4 - standard.count % 4) % 4)
        return Data(base64Encoded: padded)
    }
}
