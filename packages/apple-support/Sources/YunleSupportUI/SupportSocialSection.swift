import Foundation
import SwiftUI

/// Shared public social destinations; the host owns navigation and clipboard effects.
public struct SupportSocialSection: View {
    private let openWebsite: (URL) -> Void
    private let copyOfficialAccount: (String) -> Void
    private let officialAccount = "云乐坊工作室"

    public init(openWebsite: @escaping (URL) -> Void, copyOfficialAccount: @escaping (String) -> Void) {
        self.openWebsite = openWebsite
        self.copyOfficialAccount = copyOfficialAccount
    }

    public var body: some View {
        Section("社交媒体") {
            Button { copyOfficialAccount(officialAccount) } label: {
                #if os(macOS)
                SupportAboutLabel("微信公众号", subtitle: officialAccount, icon: .brand(.wechat), copiesValue: true)
                #else
                SupportMenuLabel("微信公众号", icon: .brand(.wechat), detail: .value(officialAccount))
                #endif
            }
            .socialRow()
            .accessibilityHint("复制公众号名称，在微信中搜索")
            .accessibilityIdentifier("support.wechat-official.copy")
            website("GitHub", value: "YunLeFun", icon: .brand(.github), url: "https://github.com/yunlefun", id: "github")
            website("X", value: "@yunlefun", icon: .brand(.x), url: "https://x.com/yunlefun", id: "x")
            website("哔哩哔哩", value: officialAccount, icon: .brand(.bilibili), url: "https://space.bilibili.com/yunlefun", id: "bilibili")
            website("云乐坊官网", icon: .system("globe"), url: "https://www.yunle.fun", id: "website")
        }
    }

    private func website(_ title: String, value: String? = nil, icon: SupportMenuIcon, url: String, id: String) -> some View {
        Button { openWebsite(URL(string: url)!) } label: {
            #if os(macOS)
            SupportAboutLabel(title, subtitle: value ?? URL(string: url)?.host ?? url, icon: icon)
            #else
            SupportMenuLabel(title, icon: icon, detail: value.map { .value($0) }, external: true)
            #endif
        }
        .socialRow()
        .accessibilityIdentifier("support.social." + id)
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
