import XCTest
@testable import YunleSupportUI

final class SupportSettingsComponentsTests: XCTestCase {
    func testSettingsIconBadgeMetricsFollowSharedSpec() {
        XCTAssertEqual(SettingsIconBadge.Metrics.containerSize, 29)
        XCTAssertEqual(SettingsIconBadge.Metrics.glyphBoxSize, 17)
        XCTAssertEqual(SettingsIconBadge.Metrics.cornerRadius, 7)
    }

    func testAppFilingDefaultQueryURLPointsToMIIT() {
        XCTAssertEqual(AppFilingSection.defaultQueryURL.absoluteString, "https://beian.miit.gov.cn/")
    }
}
