import SwiftUI
#if os(iOS) && canImport(StoreKit) && canImport(UIKit)
import StoreKit
import UIKit
#endif

public enum YunleAppAccentStyle: String, Equatable, Sendable, Codable {
    case indigo
    case orange
    case blue
    case cyan

    var color: Color {
        switch self {
        case .indigo:
            return .indigo
        case .orange:
            return .orange
        case .blue:
            return .blue
        case .cyan:
            return .cyan
        }
    }
}

public struct YunleAppCatalogItem: Identifiable, Equatable, Sendable, Codable {
    public let id: String
    public let name: String
    public let subtitle: String
    public let systemImage: String
    public let accentStyle: YunleAppAccentStyle
    public let appStoreID: String?
    public let websiteURL: URL
    public let iconURL: URL?

    public init(
        id: String,
        name: String,
        subtitle: String,
        systemImage: String,
        accentStyle: YunleAppAccentStyle,
        appStoreID: String? = nil,
        websiteURL: URL,
        iconURL: URL? = nil
    ) {
        self.id = id
        self.name = name
        self.subtitle = subtitle
        self.systemImage = systemImage
        self.accentStyle = accentStyle
        self.appStoreID = appStoreID
        self.websiteURL = websiteURL
        self.iconURL = iconURL
    }

    public static let defaultCatalog: [YunleAppCatalogItem] = {
        guard let url = Bundle.module.url(forResource: "recommendations", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let items = try? RecommendationCatalog.decode(data) else { return [] }
        return items
    }()

    public static func catalog(
        excludingProductID productID: String?,
        items: [YunleAppCatalogItem] = defaultCatalog
    ) -> [YunleAppCatalogItem] {
        guard let normalizedID = productID?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased(),
            !normalizedID.isEmpty
        else {
            return items
        }

        return items.filter { $0.id.lowercased() != normalizedID }
    }
}

public struct SupportAppsSection: View {
    private let currentProductID: String?
    private let customItems: [YunleAppCatalogItem]?
    @State private var recommendations = YunleAppCatalogItem.defaultCatalog

    private var items: [YunleAppCatalogItem] {
        YunleAppCatalogItem.catalog(excludingProductID: currentProductID, items: customItems ?? recommendations)
    }

    private let sectionTitle: String
    private let openWebsite: (URL) -> Void

    @State private var loadingItemID: String?
    #if os(iOS) && canImport(StoreKit) && canImport(UIKit)
    @State private var storePresenter = StoreProductPresenter()
    #endif

    public init(
        currentProductID: String? = nil,
        items: [YunleAppCatalogItem]? = nil,
        sectionTitle: String = "云乐坊作品",
        openWebsite: @escaping (URL) -> Void
    ) {
        self.currentProductID = currentProductID
        self.customItems = items
        self.sectionTitle = sectionTitle
        self.openWebsite = openWebsite
    }

    public var body: some View {
        Section {
            ForEach(items) { item in
                Button {
                    openItem(item)
                } label: {
                    HStack(spacing: 12) {
                        SettingsRowContent(title: item.name, subtitle: item.subtitle) {
                            ProductArtwork(item: item)
                        }
                        if loadingItemID == item.id {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            SettingsExternalLinkTrailing()
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(loadingItemID == item.id)
            }
        } header: {
            if !items.isEmpty { Text(sectionTitle) }
        }
        .task(id: customItems == nil) {
            guard customItems == nil else { return }
            let catalog = RecommendationCatalog.shared
            if let cached = await catalog.cachedItems() { recommendations = cached }
            if let fresh = await catalog.refresh(), !Task.isCancelled { recommendations = fresh }
        }
    }

    private func openItem(_ item: YunleAppCatalogItem) {
        #if os(iOS) && canImport(StoreKit) && canImport(UIKit)
        if let appStoreID = item.appStoreID, !appStoreID.isEmpty {
            loadingItemID = item.id
            storePresenter.present(appStoreID: appStoreID) { success in
                loadingItemID = nil
                if !success {
                    openWebsite(item.websiteURL)
                }
            }
            return
        }
        #endif
        openWebsite(item.websiteURL)
    }
}

#if os(iOS) && canImport(StoreKit) && canImport(UIKit)
@MainActor
private final class StoreProductPresenter: NSObject, SKStoreProductViewControllerDelegate {
    private var activeController: SKStoreProductViewController?

    func present(appStoreID: String, onLoaded: @escaping @MainActor (Bool) -> Void) {
        let productVC = SKStoreProductViewController()
        productVC.delegate = self
        activeController = productVC
        productVC.loadProduct(
            withParameters: [SKStoreProductParameterITunesItemIdentifier: appStoreID]
        ) { [weak self, weak productVC] success, error in
            Task { @MainActor in
                guard let self, let productVC else {
                    onLoaded(false)
                    return
                }
                if success, error == nil, let presenter = Self.topViewController() {
                    presenter.present(productVC, animated: true)
                    onLoaded(true)
                } else {
                    self.activeController = nil
                    onLoaded(false)
                }
            }
        }
    }

    nonisolated func productViewControllerDidFinish(_ viewController: SKStoreProductViewController) {
        Task { @MainActor in
            viewController.dismiss(animated: true)
            if self.activeController === viewController {
                self.activeController = nil
            }
        }
    }

    private static func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive }
        let root = scenes
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)?
            .rootViewController
        var current = root
        while let presented = current?.presentedViewController {
            current = presented
        }
        return current
    }
}
#endif
