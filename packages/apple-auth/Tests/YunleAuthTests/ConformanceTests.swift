import Foundation
import XCTest
@testable import YunleAuth

private struct FixturesRoot: Decodable {
    let version: Int
    let pkce: [PkceCase]
    let urlSecurity: [UrlSecurityCase]
    let nativeCallbacks: [NativeCallbackCase]
    let userinfo: [UserInfoCase]
}

private struct PkceCase: Decodable {
    let id: String
    let appliesTo: [String]
    let verifier: String
    let expectedValid: Bool
    let expectedChallenge: String?
}

private struct UrlSecurityCase: Decodable {
    let id: String
    let appliesTo: [String]
    let url: String
    let allowLocalhostHttp: Bool
    let expectedSecure: Bool
    let expectedNormalizedIssuer: String?
}

private struct NativeCallbackCase: Decodable {
    struct RedirectSpec: Decodable {
        let type: String
        let scheme: String?
        let path: String?
        let url: String?
    }

    struct ExpectedSpec: Decodable {
        let ok: Bool
        let reason: String?
        let code: String?
        let state: String?
        let iss: String?
        let error: String?
        let errorDescription: String?
    }

    let id: String
    let appliesTo: [String]
    let redirect: RedirectSpec
    let expectedIssuer: String
    let requireIss: Bool
    let callbackUrl: String
    let expected: ExpectedSpec
}

private struct UserInfoCase: Decodable {
    struct ExpectedSpec: Decodable {
        let ok: Bool
        let reason: String?
        let sub: String?
        let displayName: String?
        let avatarUrl: String?
        let hasProfileClaims: Bool?
        let pictureRejected: Bool?
    }

    let id: String
    let appliesTo: [String]
    let allowLocalhostHttp: Bool
    let payload: Data
    let expected: ExpectedSpec

    enum CodingKeys: String, CodingKey {
        case id, appliesTo, allowLocalhostHttp, payload, expected
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        appliesTo = try container.decode([String].self, forKey: .appliesTo)
        allowLocalhostHttp = try container.decode(Bool.self, forKey: .allowLocalhostHttp)
        expected = try container.decode(ExpectedSpec.self, forKey: .expected)
        let rawAny = try container.decode(JSONValue.self, forKey: .payload)
        payload = try JSONSerialization.data(withJSONObject: rawAny.anyValue)
    }
}

private enum JSONValue: Decodable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null
    case array([JSONValue])
    case object([String: JSONValue])

    var anyValue: Any {
        switch self {
        case .string(let v): return v
        case .number(let v): return v
        case .bool(let v): return v
        case .null: return NSNull()
        case .array(let arr): return arr.map(\.anyValue)
        case .object(let dict): return dict.mapValues(\.anyValue)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let a = try? container.decode([JSONValue].self) {
            self = .array(a)
        } else if let o = try? container.decode([String: JSONValue].self) {
            self = .object(o)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }
}

final class ConformanceTests: XCTestCase {
    private func loadFixtures() throws -> FixturesRoot {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "conformance-fixtures", withExtension: "json", subdirectory: "Fixtures")
        )
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(FixturesRoot.self, from: data)
    }

    func testPkceConformance() throws {
        let fixtures = try loadFixtures()
        for tc in fixtures.pkce where tc.appliesTo.contains("apple") {
            XCTAssertEqual(PkceUtils.isValidVerifier(tc.verifier), tc.expectedValid, tc.id)
            if tc.expectedValid, let expectedChallenge = tc.expectedChallenge {
                XCTAssertEqual(try PkceUtils.computeCodeChallenge(tc.verifier), expectedChallenge, tc.id)
            } else if !tc.expectedValid {
                XCTAssertThrowsError(try PkceUtils.computeCodeChallenge(tc.verifier), tc.id)
            }
        }
    }

    func testUrlSecurityConformance() throws {
        let fixtures = try loadFixtures()
        for tc in fixtures.urlSecurity where tc.appliesTo.contains("apple") {
            XCTAssertEqual(
                OAuthProtocol.isSecureAuthURL(tc.url, allowLocalhostHttp: tc.allowLocalhostHttp),
                tc.expectedSecure,
                tc.id
            )
            if let expectedIssuer = tc.expectedNormalizedIssuer {
                XCTAssertEqual(
                    try OAuthProtocol.normalizeIssuerURL(tc.url, allowLocalhostHttp: tc.allowLocalhostHttp),
                    expectedIssuer,
                    tc.id
                )
            } else {
                XCTAssertThrowsError(
                    try OAuthProtocol.normalizeIssuerURL(tc.url, allowLocalhostHttp: tc.allowLocalhostHttp),
                    tc.id
                )
            }
        }
    }

    func testNativeCallbackConformance() throws {
        let fixtures = try loadFixtures()
        for tc in fixtures.nativeCallbacks where tc.appliesTo.contains("apple") {
            let redirect: AuthRedirect
            if tc.redirect.type == "https" {
                redirect = .https(try XCTUnwrap(URL(string: try XCTUnwrap(tc.redirect.url))))
            } else {
                redirect = .customScheme(
                    scheme: try XCTUnwrap(tc.redirect.scheme),
                    path: try XCTUnwrap(tc.redirect.path)
                )
            }

            let callbackURL = try XCTUnwrap(URL(string: tc.callbackUrl), tc.id)
            let actual = OAuthProtocol.parseCallbackURL(
                callbackURL,
                redirect: redirect,
                expectedIssuer: tc.expectedIssuer,
                requireIss: tc.requireIss
            )

            if tc.expected.ok {
                switch actual {
                case .success(let code, let state, let iss):
                    XCTAssertEqual(code, tc.expected.code, tc.id)
                    XCTAssertEqual(state, tc.expected.state, tc.id)
                    if let expectedIss = tc.expected.iss {
                        XCTAssertEqual(iss, expectedIss, tc.id)
                    }
                case .failure(let err, _):
                    XCTFail("Expected success for \(tc.id), got failure: \(err)")
                }
            } else {
                switch actual {
                case .success:
                    XCTFail("Expected failure for \(tc.id), got success")
                case .failure(let error, let state):
                    if let expectedState = tc.expected.state {
                        XCTAssertEqual(state, expectedState, tc.id)
                    }
                    switch (tc.expected.reason, error) {
                    case ("invalid_callback", .invalidCallback):
                        break
                    case ("issuer_mismatch", .issuerMismatch):
                        break
                    case ("missing_issuer", .missingIssuer):
                        break
                    case ("provider_error", .providerError(let code, let description)):
                        XCTAssertEqual(code, tc.expected.error, tc.id)
                        if let expectedDesc = tc.expected.errorDescription {
                            XCTAssertEqual(description, expectedDesc, tc.id)
                        }
                    default:
                        XCTFail("Mismatched failure reason for \(tc.id): expected \(tc.expected.reason ?? "nil"), got \(error)")
                    }
                }
            }
        }
    }

    func testUserInfoConformance() throws {
        let fixtures = try loadFixtures()
        for tc in fixtures.userinfo where tc.appliesTo.contains("apple") {
            if tc.expected.ok {
                let info = try OAuthProtocol.parseUserInfo(data: tc.payload, allowLocalhostHttp: tc.allowLocalhostHttp)
                XCTAssertEqual(info.sub, tc.expected.sub, tc.id)
                XCTAssertEqual(info.displayName, tc.expected.displayName, tc.id)
                XCTAssertEqual(info.avatarURL, tc.expected.avatarUrl, tc.id)
                if let expectedClaims = tc.expected.hasProfileClaims {
                    XCTAssertEqual(info.hasProfileClaims, expectedClaims, tc.id)
                }
                if let expectedRejected = tc.expected.pictureRejected {
                    XCTAssertEqual(info.pictureRejected, expectedRejected, tc.id)
                }
            } else {
                XCTAssertThrowsError(
                    try OAuthProtocol.parseUserInfo(data: tc.payload, allowLocalhostHttp: tc.allowLocalhostHttp),
                    tc.id
                ) { error in
                    if tc.expected.reason == "inactive_account" {
                        XCTAssertEqual(error as? YunleAuthError, .inactiveAccount, tc.id)
                    }
                }
            }
        }
    }
}
