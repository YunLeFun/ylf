import XCTest
@testable import YunleAuth

final class YunleSharedAccountHintTests: XCTestCase {
    func testCodableRoundTripAndWhitespaceNormalization() throws {
        let hint = YunleSharedAccountHint(
            uid: "  user_123  ",
            displayName: "  云游君  ",
            avatarURL: "   ",
            sourceApp: " life ",
            updatedAtMs: 1_760_000_000_000
        )

        XCTAssertEqual(hint.uid, "user_123")
        XCTAssertEqual(hint.displayName, "云游君")
        XCTAssertNil(hint.avatarURL)
        XCTAssertEqual(hint.sourceApp, "life")
        XCTAssertEqual(hint.updatedAtMs, 1_760_000_000_000)

        let data = try JSONEncoder().encode(hint)
        let decoded = try JSONDecoder().decode(YunleSharedAccountHint.self, from: data)
        XCTAssertEqual(decoded, hint)
    }

    func testBuildHintFromUserInfoAndSnapshotFallbacks() {
        let userInfo = AuthUserInfo(
            sub: "u_001",
            displayName: "  ",
            avatarURL: "https://cdn.yunle.fun/avatar.png",
            email: "me@yunyoujun.cn"
        )
        let hint = YunleSharedAccountHint(userInfo: userInfo, sourceApp: "cook", updatedAtMs: 42)
        XCTAssertEqual(hint?.uid, "u_001")
        XCTAssertEqual(hint?.displayName, "me@yunyoujun.cn")
        XCTAssertEqual(hint?.avatarURL, "https://cdn.yunle.fun/avatar.png")
        XCTAssertEqual(hint?.sourceApp, "cook")

        let fallbackUser = AuthUserInfo(sub: "u_002")
        let fallbackHint = YunleSharedAccountHint(userInfo: fallbackUser, sourceApp: "todo", updatedAtMs: 43)
        XCTAssertEqual(fallbackHint?.displayName, "云乐坊用户")

        let invalidUser = AuthUserInfo(sub: "   ")
        XCTAssertNil(YunleSharedAccountHint(userInfo: invalidUser, sourceApp: "life"))
    }

    func testInMemorySharedAccountHintStorageAndTeamPrefixExtraction() {
        let store = InMemorySharedAccountHintStorage()
        XCTAssertNil(store.readHint())

        let hint = YunleSharedAccountHint(
            uid: "u_99",
            displayName: "云生用户",
            avatarURL: "https://cdn.yunle.fun/a.png",
            sourceApp: "life",
            updatedAtMs: 99
        )
        store.writeHint(hint)
        XCTAssertEqual(store.readHint(), hint)

        store.writeHint(nil)
        XCTAssertNil(store.readHint())

        XCTAssertEqual(
            KeychainSharedAccountHintStore.extractTeamPrefix(
                fromDefaultAccessGroup: "QT792GAY4C.cn.yunyoujun.life",
                bundleIdentifier: "cn.yunyoujun.life"
            ),
            "QT792GAY4C."
        )
        XCTAssertEqual(
            KeychainSharedAccountHintStore.extractTeamPrefix(
                fromDefaultAccessGroup: "fun.yunle.cook",
                bundleIdentifier: "fun.yunle.cook"
            ),
            ""
        )
        XCTAssertEqual(
            KeychainSharedAccountHintStore.extractTeamPrefix(
                fromDefaultAccessGroup: "QT792GAY4C.fun.yunle.todo",
                bundleIdentifier: nil
            ),
            "QT792GAY4C."
        )
    }

    func testKeychainSharedAccountHintStoreHandlesUnentitledEnvironmentGracefully() {
        let store = KeychainSharedAccountHintStore()
        let hint = YunleSharedAccountHint(
            uid: "u_test",
            displayName: "测试用户",
            sourceApp: "life",
            updatedAtMs: 1
        )
        store.writeHint(hint)
        _ = store.readHint()
        store.writeHint(nil)
    }
}
