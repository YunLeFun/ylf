import XCTest
@testable import YunleSupportUI

final class SupportSocialCatalogTests: XCTestCase {
    func testBundledBrandActionsAndOrder() throws {
        let items = SupportSocialItem.bundled
        XCTAssertEqual(items.map(\.id), ["wechat", "github", "x", "bilibili", "website"])
        let copy = try XCTUnwrap(items.first)
        XCTAssertEqual(copy.value, "云乐坊工作室")
        XCTAssertNil(copy.url)
        for item in items {
            XCTAssertFalse(item.title.isEmpty)
            if item.id != "website" { XCTAssertNotNil(SupportBrand(rawValue: item.id)) }
        }
        let links = try items.dropFirst().map { try XCTUnwrap($0.url) }
        XCTAssertTrue(links.allSatisfy { $0.scheme == "https" })
        XCTAssertEqual(links.compactMap(\.host), ["github.com", "x.com", "space.bilibili.com", "www.yunle.fun"])
    }
}
