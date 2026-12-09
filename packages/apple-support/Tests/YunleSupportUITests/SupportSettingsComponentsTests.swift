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

    func testCatalogExcludesCurrentProductIDAndPreservesOrder() {
        let all = YunleAppCatalogItem.defaultCatalog
        XCTAssertEqual(all.map(\.id), ["yunlefun", "cook", "life", "todo"])

        let forLife = YunleAppCatalogItem.catalog(excludingProductID: " LIFE ")
        XCTAssertEqual(forLife.map(\.id), ["yunlefun", "cook", "todo"])

        let forCook = YunleAppCatalogItem.catalog(excludingProductID: "cook")
        XCTAssertEqual(forCook.map(\.id), ["yunlefun", "life", "todo"])
        XCTAssertEqual(YunleAppCatalogItem.catalog(excludingProductID: nil), all)
    }
}
