import SwiftUI
#if os(iOS) && canImport(StoreKit) && canImport(UIKit)
import StoreKit
import UIKit
#endif

public enum YunleAppAccentStyle: String, Equatable, Sendable {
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

public struct YunleAppCatalogItem: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let subtitle: String
    public let systemImage: String
    public let accentStyle: YunleAppAccentStyle
    public let appStoreID: String?
    public let websiteURL: URL

    public init(
        id: String,
        name: String,
        subtitle: String,
        systemImage: String,
        accentStyle: YunleAppAccentStyle,
        appStoreID: String? = nil,
        websiteURL: URL
    ) {
        self.id = id
        self.name = name
        self.subtitle = subtitle
        self.systemImage = systemImage
        self.accentStyle = accentStyle
        self.appStoreID = appStoreID
        self.websiteURL = websiteURL
    }

    public static let defaultCatalog: [YunleAppCatalogItem] = [
        YunleAppCatalogItem(
            id: "yunlefun",
            name: "云乐坊",
            subtitle: "云乐坊应用入口与统一账号中心",
            systemImage: "sparkles.square.filled.on.square",
            accentStyle: .indigo,
            appStoreID: "6759859441",
            websiteURL: URL(string: "https://apps.yunle.fun")!
        ),
        YunleAppCatalogItem(
            id: "cook",
            name: "云食册",
            subtitle: "有什么食材，就做什么菜",
            systemImage: "fork.knife",
            accentStyle: .orange,
            appStoreID: "6824589542",
            websiteURL: URL(string: "https://cook.yunle.fun")!
        ),
        YunleAppCatalogItem(
            id: "life",
            name: "云生",
            subtitle: "把值得记住的生活瞬间做成纪念章",
            systemImage: "star.circle.fill",
            accentStyle: .blue,
            appStoreID: "6824286526",
            websiteURL: URL(string: "https://life.yunle.fun")!
        ),
        YunleAppCatalogItem(
            id: "todo",
            name: "云待办",
            subtitle: "简洁、离线优先的跨端待办工作台",
            systemImage: "checkmark.circle.fill",
            accentStyle: .cyan,
            appStoreID: nil,
            websiteURL: URL(string: "https://todo.yunle.fun")!
        ),
    ]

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
    private let items: [YunleAppCatalogItem]
    private let sectionTitle: String
    private let openWebsite: (URL) -> Void

    @State private var loadingItemID: String?
    #if os(iOS) && canImport(StoreKit) && canImport(UIKit)
    @State private var storePresenter = StoreProductPresenter()
    #endif

    public init(
        currentProductID: String? = nil,
        items: [YunleAppCatalogItem] = YunleAppCatalogItem.defaultCatalog,
        sectionTitle: String = "云乐坊作品",
        openWebsite: @escaping (URL) -> Void
    ) {
        self.items = YunleAppCatalogItem.catalog(excludingProductID: currentProductID, items: items)
        self.sectionTitle = sectionTitle
        self.openWebsite = openWebsite
    }

    public var body: some View {
        if !items.isEmpty {
            Section(sectionTitle) {
                ForEach(items) { item in
                    Button {
                        openItem(item)
                    } label: {
                        HStack(spacing: 12) {
                            SettingsRowLabel(
                                item.name,
                                systemImage: item.systemImage,
                                color: item.accentStyle.color,
                                subtitle: item.subtitle
                            )
                            if loadingItemID == item.id {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                SettingsExternalLinkTrailing()
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .disabled(loadingItemID == item.id)
                }
            }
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
