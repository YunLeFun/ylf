import XCTest
@testable import YunleSupportUI

final class RecommendationCatalogTests: XCTestCase {
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func document(_ ids: [String]) -> Data {
        let rows = ids.map { id in
            """
            {"id":"\(id)","name":"Example","subtitle":"Test","systemImage":"star","accentStyle":"blue",
             "websiteURL":"https://example.yunle.fun","iconURL":"https://example.yunle.fun/icon.png"}
            """
        }
        return Data("{\"schemaVersion\":1,\"items\":[\(rows.joined(separator: ","))]}".utf8)
    }

    func testPublishedDocumentIsValid() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "recommendations", withExtension: "json"))
        XCTAssertEqual(try RecommendationCatalog.decode(Data(contentsOf: url)), YunleAppCatalogItem.defaultCatalog)
    }

    func testBundledStandaloneArtwork() {
        for id in ["yunlefun", "cook", "life", "todo"] {
            XCTAssertNotNil(RecommendationCatalog.bundledIcon(id), id)
        }
    }

    func testRemoteOrderAdditionsAndRemoval() throws {
        let items = try RecommendationCatalog.decode(document(["life", "new-app", "todo", "cook"]))
        let visible = YunleAppCatalogItem.catalog(excludingProductID: " TODO ", items: items)
        XCTAssertEqual(visible.map(\.id), ["life", "new-app", "cook"])
        XCTAssertTrue(try RecommendationCatalog.decode(document([])).isEmpty)
    }

    func testRejectsInvalidUpdatesAsAWhole() {
        XCTAssertThrowsError(try RecommendationCatalog.decode(document(["life", "life"])))
        XCTAssertThrowsError(try RecommendationCatalog.decode(document(["../life"])))
        let valid = String(decoding: document(["cook"]), as: UTF8.self)
        for (from, to) in [("https:", "http:"), ("example.yunle.fun", "notyunle.fun"),
                           ("example.yunle.fun/icon", "example.org/icon"), ("Version\":1", "Version\":2")] {
            XCTAssertThrowsError(try RecommendationCatalog.decode(Data(valid.replacingOccurrences(of: from, with: to).utf8)))
        }
    }

    func testFreshCacheSkipsNetworkAndInvalidRefreshPreservesLastGoodCopy() async throws {
        let data = document(["cook"])
        let initial = RecommendationCatalog(directory: directory) { _, _ in data }
        let result = await initial.refresh()
        XCTAssertEqual(result?.first?.id, "cook")
        let next = RecommendationCatalog(directory: directory) { _, _ in Data() }
        let fresh = await next.refresh()
        XCTAssertEqual(fresh, result)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 0)],
                                              ofItemAtPath: directory.appendingPathComponent("catalog.json").path)
        let invalid = await next.refresh()
        XCTAssertNil(invalid)
        let fallback = await next.cachedItems()
        XCTAssertEqual(fallback, result)
    }

    func testArtworkSurvivesOfflineAndDoesNotLeakToNewURL() async throws {
        let data = try XCTUnwrap(RecommendationCatalog.bundledIcon("life"))
        XCTAssertLessThanOrEqual(data.width, 96)
        let url = try XCTUnwrap(URL(string: "https://life.yunle.fun/apple-touch-icon.png"))
        let png = try Data(contentsOf: XCTUnwrap(Bundle.module.url(forResource: "product-life", withExtension: "png")))
        let first = RecommendationCatalog(directory: directory) { _, _ in png }
        let image = await first.artwork(url)
        XCTAssertNotNil(image)
        let offline = RecommendationCatalog(directory: directory) { _, _ in throw URLError(.notConnectedToInternet) }
        let cached = await offline.artwork(url)
        XCTAssertNotNil(cached)
        let changed = await offline.artwork(url.appendingPathComponent("changed"))
        XCTAssertNil(changed)
    }
}
