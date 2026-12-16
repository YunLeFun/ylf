import XCTest
@testable import YunleFeedback

final class OnboardingTests: XCTestCase {
    func testFeedbackOnly() throws {
        let app = try XCTUnwrap(YunleSupport.configure(product: "example-app", appName: "云生"))
        XCTAssertFalse(app.supportsIncidentReporting)
        let draft = app.draft("无法打开设置页面", category: "problem")
        XCTAssertEqual(draft.productId, "example-app")
        XCTAssertTrue(draft.context?.source.hasPrefix("example-app-") == true)
        try draft.validate()
    }

    func testRegisteredAndInvalidProducts() {
        for id in ["www", "todo", "life", "cook"] {
            XCTAssertEqual(YunleSupport.configure(product: id, appName: id)?.supportsIncidentReporting, true)
        }
        for id in ["", "A", "abc_", "../todo", "www\n", String(repeating: "a", count: 49)] {
            XCTAssertNil(YunleSupport.configure(product: id, appName: "Demo"))
        }
        XCTAssertNil(YunleSupport.configure(product: "new-app", appName: " "))
    }
}
