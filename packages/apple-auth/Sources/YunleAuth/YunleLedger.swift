import Foundation

public struct YunleCoinTransaction: Decodable, Identifiable, Equatable, Sendable {
    public let id, userId, type: String
    public let amount, balanceAfter, createdAt: Int64
    public let appId: String?
    enum CodingKeys: String, CodingKey {
        case id = "_id"
        case userId, type, amount, balanceAfter, createdAt, appId
    }
}

public struct YunleCoinPage: Decodable, Sendable {
    public let items: [YunleCoinTransaction]
    public let nextSkip: Int?

    public init(items: [YunleCoinTransaction], nextSkip: Int?) {
        self.items = items
        self.nextSkip = nextSkip
    }
}

public struct YunleAiPointTransaction: Decodable, Identifiable, Equatable, Sendable {
    public let id, type, appId, scope: String
    public let taskId: String?
    public let availableDelta, reservedDelta, chargedMicroPoints: Int64
    public let availableAfter, reservedAfter, createdAt: Int64
}

public struct YunleAiPointPage: Decodable, Sendable {
    public let schemaVersion: Int
    public let items: [YunleAiPointTransaction]
    public let nextCursor: String?
}

/// Supply the host's authenticated GET transport. The host retains session and sandbox selection.
public enum YunleLedger {
    public enum Failure: Error { case invalidInput, invalidResponse }
    private static let safe: Int64 = 9_007_199_254_740_991
    private static let timestamps: ClosedRange<Int64> = 0...253_402_300_799_000

    public static func listCoinTransactions(
        expectedUID: String, skip: Int = 0, limit: Int = 20,
        get: (String, [URLQueryItem]) async throws -> YunleCoinPage
    ) async throws -> YunleCoinPage {
        guard !expectedUID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              (0...1_000_000).contains(skip), (1...100).contains(limit) else { throw Failure.invalidInput }
        let page = try await get("v1/billing/transactions", [
            URLQueryItem(name: "skip", value: String(skip)), URLQueryItem(name: "limit", value: String(limit))
        ])
        guard page.items.count <= limit, Set(page.items.map(\.id)).count == page.items.count,
              page.nextSkip == nil || (page.items.count == limit && page.nextSkip == skip + limit)
        else { throw Failure.invalidResponse }
        for item in page.items {
            guard !item.id.isEmpty, item.id.utf16.count <= 200, item.userId == expectedUID, !item.type.isEmpty,
                  (-safe...safe).contains(item.amount), (0...safe).contains(item.balanceAfter),
                  timestamps.contains(item.createdAt) else { throw Failure.invalidResponse }
        }
        return page
    }

    public static func listAiPointTransactions(
        cursor: String? = nil, limit: Int = 20,
        get: (String, [URLQueryItem]) async throws -> YunleAiPointPage
    ) async throws -> YunleAiPointPage {
        guard (1...50).contains(limit) else { throw Failure.invalidInput }
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let cursor {
            guard validCursor(cursor) else { throw Failure.invalidInput }
            query.append(URLQueryItem(name: "cursor", value: cursor))
        }
        let page = try await get("v1/billing/ai-points/transactions", query)
        guard page.schemaVersion == 2, page.items.count <= limit,
              Set(page.items.map(\.id)).count == page.items.count else { throw Failure.invalidResponse }
        if let next = page.nextCursor {
            guard validCursor(next), next != cursor, page.items.count == limit else { throw Failure.invalidResponse }
        }
        for item in page.items {
            guard !item.id.isEmpty, !item.type.isEmpty, !item.appId.isEmpty, !item.scope.isEmpty,
                  [item.availableDelta, item.reservedDelta, item.chargedMicroPoints].allSatisfy((-safe...safe).contains),
                  (0...safe).contains(item.availableAfter), (0...safe).contains(item.reservedAfter),
                  timestamps.contains(item.createdAt) else { throw Failure.invalidResponse }
        }
        return page
    }

    private static func validCursor(_ value: String) -> Bool {
        (1...256).contains(value.utf8.count) && value.utf8.allSatisfy {
            (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
        }
    }
}
