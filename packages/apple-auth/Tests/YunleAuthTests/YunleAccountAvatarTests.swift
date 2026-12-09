import XCTest
@testable import YunleAccountUI

final class YunleAccountAvatarTests: XCTestCase {
    func testValidatedAvatarURLAllowsHTTPSAndRejectsInsecureOrCredentialedURLs() {
        XCTAssertEqual(
            YunleAccountAvatar.validatedAvatarURL(" https://cdn.yunle.fun/avatar.png ")?.absoluteString,
            "https://cdn.yunle.fun/avatar.png"
        )
        XCTAssertNil(YunleAccountAvatar.validatedAvatarURL(nil))
        XCTAssertNil(YunleAccountAvatar.validatedAvatarURL("   "))
        XCTAssertNil(YunleAccountAvatar.validatedAvatarURL("http://cdn.yunle.fun/avatar.png"))
        XCTAssertNil(YunleAccountAvatar.validatedAvatarURL("https://user:pass@cdn.yunle.fun/avatar.png"))
        let longURL = "https://cdn.yunle.fun/" + String(repeating: "a", count: 500)
        XCTAssertNil(YunleAccountAvatar.validatedAvatarURL(longURL))
    }

    func testValidatedAvatarURLRespectsLoopbackHTTPOption() {
        XCTAssertNil(YunleAccountAvatar.validatedAvatarURL("http://127.0.0.1:8787/a.png"))
        XCTAssertEqual(
            YunleAccountAvatar.validatedAvatarURL("http://127.0.0.1:8787/a.png", allowLoopbackHTTP: true)?.absoluteString,
            "http://127.0.0.1:8787/a.png"
        )
        XCTAssertNil(
            YunleAccountAvatar.validatedAvatarURL("http://evil.example/a.png", allowLoopbackHTTP: true)
        )
    }
}
