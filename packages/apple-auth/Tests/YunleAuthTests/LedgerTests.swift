import XCTest
import YunleAuth

final class LedgerTests: XCTestCase {
    func testCoinOwnerAndOffset() async throws {
        let json = #"{"items":[{"_id":"c","userId":"u","type":"consume","amount":-2,"balanceAfter":0,"createdAt":1}],"nextSkip":3}"#
        let value = try JSONDecoder().decode(YunleCoinPage.self, from: Data(json.utf8))
        let page = try await YunleLedger.listCoinTransactions(expectedUID: "u", skip: 2, limit: 1) { path, query in
            XCTAssertEqual(path, "v1/billing/transactions")
            XCTAssertEqual(query.map(\.value), ["2", "1"])
            return value
        }
        XCTAssertEqual(page.nextSkip, 3)
        for (uid, skip) in [("other", 2), ("u", 1)] {
            do {
                _ = try await YunleLedger.listCoinTransactions(expectedUID: uid, skip: skip, limit: 1) { _, _ in value }
                XCTFail("Expected malformed or foreign page to be rejected")
            } catch YunleLedger.Failure.invalidResponse {}
        }
    }

    func testPointCursor() async throws {
        let json = #"{"schemaVersion":2,"items":[{"id":"p","type":"charge","appId":"todo","scope":"ai","taskId":null,"availableDelta":-1,"reservedDelta":0,"chargedMicroPoints":1,"availableAfter":0,"reservedAfter":0,"createdAt":2}],"nextCursor":"opaque_2"}"#
        let value = try JSONDecoder().decode(YunleAiPointPage.self, from: Data(json.utf8))
        let page = try await YunleLedger.listAiPointTransactions(cursor: "opaque_1", limit: 1) { path, query in
            XCTAssertEqual(path, "v1/billing/ai-points/transactions")
            XCTAssertEqual(query.last?.value, "opaque_1")
            return value
        }
        XCTAssertEqual(page.items.first?.availableDelta, -1)
        do {
            _ = try await YunleLedger.listAiPointTransactions(cursor: page.nextCursor, limit: 1) { _, _ in value }
            XCTFail("Repeated cursor")
        } catch YunleLedger.Failure.invalidResponse {}
    }
}
