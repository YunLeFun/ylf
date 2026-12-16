import XCTest
@testable import YunleSupportUI

final class SupportSettingsComponentsTests: XCTestCase {
    func testSettingsIconBadgeMetricsFollowSharedSpec() {
        XCTAssertEqual(SettingsIconBadge.Metrics.containerSize, 29)
        XCTAssertEqual(SettingsIconBadge.Metrics.glyphBoxSize, 20)
        XCTAssertEqual(SettingsIconBadge.Metrics.cornerRadius, 7.5)
        XCTAssertEqual(SettingsIconBadge.Metrics.shortcutSize, 48)
    }

    func testAppFilingDefaultQueryURLPointsToMIIT() {
        XCTAssertEqual(AppFilingSection.defaultQueryURL.absoluteString, "https://beian.miit.gov.cn/")
    }

    func testCatalogExcludesCurrentProductIDAndPreservesOrder() {
        let all = YunleAppCatalogItem.defaultCatalog
        for item in all {
            let visible = YunleAppCatalogItem.catalog(excludingProductID: " \(item.id.uppercased()) ")
            XCTAssertEqual(visible, all.filter { $0.id != item.id })
        }
        XCTAssertEqual(YunleAppCatalogItem.catalog(excludingProductID: nil), all)
    }
}
