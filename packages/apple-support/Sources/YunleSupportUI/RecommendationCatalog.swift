import CryptoKit
import Foundation
import ImageIO
import SwiftUI

actor RecommendationCatalog {
    static let shared = RecommendationCatalog()
    static let endpoint = URL(string: "https://raw.githubusercontent.com/YunLeFun/ylf/main/packages/apple-support/Sources/YunleSupportUI/Resources/recommendations.json")!

    private struct Document: Decodable {
        let schemaVersion: Int
        let items: [YunleAppCatalogItem]
    }

    static func decode(_ data: Data) throws -> [YunleAppCatalogItem] {
        let document = try JSONDecoder().decode(Document.self, from: data)
        guard document.schemaVersion == 1, document.items.count <= 32 else { throw URLError(.cannotParseResponse) }
        var seen = Set<String>()
        for item in document.items {
            guard item.id.range(of: "^[a-z0-9][a-z0-9-]{0,63}$", options: .regularExpression) != nil,
                  seen.insert(item.id).inserted, (1...48).contains(item.name.count), item.subtitle.count <= 160,
                  item.appStoreID.map({ $0.range(of: "^[0-9]{1,18}$", options: .regularExpression) != nil }) ?? true,
                  isOfficial(item.websiteURL), item.iconURL.map(isOfficial) ?? true
            else { throw URLError(.cannotParseResponse) }
        }
        return document.items
    }

    private static func isOfficial(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased(), url.scheme == "https",
              url.user == nil, url.password == nil, url.port == nil else { return false }
        return host == "yunle.fun" || host.hasSuffix(".yunle.fun")
    }

    private let directory: URL
    private let load: @Sendable (URL, Int) async throws -> Data
    private var catalogFile: URL { directory.appendingPathComponent("catalog.json") }

    init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("YunleSupportUI/recommendations-v1"),
         load: @escaping @Sendable (URL, Int) async throws -> Data = { try await download($0, limit: $1) }) {
        self.directory = directory
        self.load = load
    }

    func cachedItems() -> [YunleAppCatalogItem]? {
        try? Self.decode(Data(contentsOf: catalogFile))
    }

    func refresh() async -> [YunleAppCatalogItem]? {
        if fresh(catalogFile, for: 3600), let items = cachedItems() { return items }
        guard let data = try? await load(Self.endpoint, 64 * 1024),
              let items = try? Self.decode(data), !Task.isCancelled else { return nil }
        save(data, to: catalogFile)
        return items
    }

    func artwork(_ url: URL) async -> CGImage? {
        guard Self.isOfficial(url) else { return nil }
        let key = SHA256.hash(data: Data(url.absoluteString.utf8)).map { String(format: "%02x", $0) }.joined()
        let file = directory.appendingPathComponent(key + ".png")
        let previous = (try? Data(contentsOf: file)).flatMap(Self.image)
        if let previous, fresh(file, for: 86400) { return previous }
        guard let data = try? await load(url, 1024 * 1024),
              let image = Self.image(data), !Task.isCancelled else { return previous }
        save(data, to: file)
        return image
    }

    static func bundledIcon(_ id: String) -> CGImage? {
        guard let url = Bundle.module.url(forResource: "product-" + id, withExtension: "png"),
              let data = try? Data(contentsOf: url) else { return nil }
        return image(data)
    }

    private static func image(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetType(source) as String? == "public.png",
              CGImageSourceGetStatus(source) == .statusComplete else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: 96
        ] as CFDictionary)
    }

    private func fresh(_ file: URL, for seconds: TimeInterval) -> Bool {
        guard let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate else { return false }
        return (0..<seconds).contains(-date.timeIntervalSinceNow)
    }

    private func save(_ data: Data, to file: URL) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 10
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    private static func download(_ url: URL, limit: Int) async throws -> Data {
        let (bytes, response) = try await session.bytes(from: url)
        defer { bytes.task.cancel() }
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.expectedContentLength <= limit
        else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        return data
    }
}

struct ProductArtwork: View {
    let item: YunleAppCatalogItem
    @State private var image: CGImage?

    var body: some View {
        let size = SettingsIconBadge.Metrics.containerSize
        Group {
            if let image {
                Image(decorative: image, scale: 1)
                    .resizable().scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: SettingsIconBadge.Metrics.cornerRadius, style: .continuous))
            } else {
                SettingsIconBadge(systemImage: item.systemImage, color: item.accentStyle.color)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .task(id: item.iconURL) {
            image = RecommendationCatalog.bundledIcon(item.id)
            if let url = item.iconURL, let updated = await RecommendationCatalog.shared.artwork(url),
               !Task.isCancelled { image = updated }
        }
    }
}
