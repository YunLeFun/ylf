import Foundation
import SwiftUI

/// Both native clients bundle this file. Clipboard content and social links never come from the network.
struct SupportSocialItem: Identifiable, Decodable, Sendable {
    let id: String
    let title: String
    let value: String?
    let url: URL?

    static let bundled: [Self] = {
        struct Document: Decodable {
            let schemaVersion: Int
            let items: [SupportSocialItem]
        }
        guard let file = Bundle.module.url(forResource: "social", withExtension: "json"),
              let data = try? Data(contentsOf: file),
              let document = try? JSONDecoder().decode(Document.self, from: data),
              document.schemaVersion == 1 else { return [] }
        return document.items
    }()

    var icon: SupportMenuIcon {
        if let brand = SupportBrand(rawValue: id) { return .brand(brand) }
        return .system("globe")
    }
}

/// Shared public social destinations; the host owns navigation and clipboard effects.
public struct SupportSocialSection: View {
    private let openWebsite: (URL) -> Void
    private let copyOfficialAccount: (String) -> Void

    public init(openWebsite: @escaping (URL) -> Void, copyOfficialAccount: @escaping (String) -> Void) {
        self.openWebsite = openWebsite
        self.copyOfficialAccount = copyOfficialAccount
    }

    public var body: some View {
        Section("社交媒体") {
            ForEach(SupportSocialItem.bundled) { item in
                if item.id == "wechat", let account = item.value {
                    Button { copyOfficialAccount(account) } label: {
                        #if os(macOS)
                        SupportAboutLabel(item.title, subtitle: account, icon: item.icon, copiesValue: true)
                        #else
                        SupportMenuLabel(item.title, icon: item.icon, detail: .value(account))
                        #endif
                    }
                    .socialRow()
                    .accessibilityHint("复制公众号名称，在微信中搜索")
                    .accessibilityIdentifier("support.wechat-official.copy")
                } else if let url = item.url, url.scheme == "https" {
                    Button { openWebsite(url) } label: {
                        #if os(macOS)
                        SupportAboutLabel(item.title, subtitle: item.value ?? url.host ?? url.absoluteString, icon: item.icon)
                        #else
                        SupportMenuLabel(item.title, icon: item.icon, detail: item.value.map(SupportMenuDetail.value), external: true)
                        #endif
                    }
                    .socialRow()
                    .accessibilityIdentifier("support.social." + item.id)
                }
            }
        }
    }
}

private extension View {
    @ViewBuilder func socialRow() -> some View {
        #if os(macOS)
        buttonStyle(.plain)
        #else
        supportMenuRow()
        #endif
    }
}

/// A two-line link or copy action sharing the product catalog's icon and text columns.
public struct SupportAboutLabel: View {
    private let title: String
    private let subtitle: String
    private let icon: SupportMenuIcon
    private let copiesValue: Bool

    public init(_ title: String, subtitle: String, icon: SupportMenuIcon, copiesValue: Bool = false) {
        self.title = title
        self.subtitle = subtitle
        self.icon = icon
        self.copiesValue = copiesValue
    }

    public var body: some View {
        HStack(spacing: 12) {
            SettingsRowContent(title: title, subtitle: subtitle) {
                icon.leadingIcon
                    .frame(width: 24, height: 24)
                    .frame(width: SettingsIconBadge.Metrics.containerSize)
                    .accessibilityHidden(true)
            }
            if copiesValue {
                Image(systemName: "doc.on.doc")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            } else {
                SettingsExternalLinkTrailing()
            }
        }
        .contentShape(Rectangle())
    }
}
