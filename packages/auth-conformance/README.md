# auth-conformance

Shared OAuth 2.0 Authorization Code + PKCE + RFC 8707 / RFC 9207 / UserInfo conformance test vectors for all YunLeFun Auth SDK runtimes:

- Web / Server (`@yunlefun/auth` in `packages/auth`)
- Apple (`YunleAuth` in `packages/apple-auth`)
- Android (`fun.yunle:auth` in `packages/android-auth`)
- Windows (`Yunle.Auth` in `packages/windows-auth`)

## Schema

`fixtures.json` (`version: 1`) groups deterministic vectors into:

- `pkce`: RFC 7636 Appendix B S256 challenge derivation and verifier syntax boundaries (43-128 unreserved chars).
- `urlSecurity`: `isSecureAuthUrl` and `normalizeIssuerUrl` rules (HTTPS required, opt-in loopback HTTP only, no embedded userinfo/fragments, no query params in issuer).
- `webCallbacks`: Query-string parsing (`parseAuthorizationCallback`) for `@yunlefun/auth`, including percent-encoded duplicate reserved key rejection.
- `nativeCallbacks`: Full-URI callback validation (`https` and `customScheme`), authority/port/path/fragment checks, mixed `code`+`error` rejection, duplicate reserved keys, and exact decoded `iss` verification on both success and error responses.
- `userinfo`: Subject validation, inactive/anonymous account rejection (`is_anonymous`, `banned`, `disabled`, `suspended`, `deleted`, inactive `status`), display name precedence, and avatar URL sanitization.

Every fixture specifies `appliesTo` (`"web"`, `"apple"`, `"android"`, `"windows"`) so platform-specific differences (such as web query-string parsing vs native full-URI parsing, or native's 512-char avatar cap) are explicit.

## Synced Fixture Copy for SwiftPM

Swift Package Manager requires test resources to reside inside the test target directory, so a verbatim copy lives at:

`packages/apple-auth/Tests/YunleAuthTests/Fixtures/conformance-fixtures.json`

CI verifies byte-for-byte equality with `diff -u`.
