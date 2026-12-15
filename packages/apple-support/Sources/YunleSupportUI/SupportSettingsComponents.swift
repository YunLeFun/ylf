import SwiftUI

/// Top-level Settings entry badge using a continuous rounded colored background and a symbol or image.
public struct SettingsIconBadge: View {
    public enum Metrics {
        public static let containerSize: CGFloat = 29
        public static let glyphBoxSize: CGFloat = 17
        public static let cornerRadius: CGFloat = 7
    }

    private let image: Image
    private let color: Color

    public init(systemName: String, color: Color) {
        self.init(image: Image(systemName: systemName), color: color)
    }

    public init(systemImage: String, color: Color) {
        self.init(image: Image(systemName: systemImage), color: color)
    }

    public init(image: Image, color: Color) {
        self.image = image
        self.color = color
    }

    public var body: some View {
        image
            .resizable()
            .scaledToFit()
            .fontWeight(.semibold)
            .foregroundStyle(.white)
            .frame(width: Metrics.glyphBoxSize, height: Metrics.glyphBoxSize)
            .frame(width: Metrics.containerSize, height: Metrics.containerSize)
            .background(color.gradient, in: RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// Top-level Settings row combining a `SettingsIconBadge`, title, and optional subtitle with Dynamic Type support.
public struct SettingsRowLabel: View {
    private let title: String
    private let image: Image
    private let color: Color
    private let subtitle: String?

    public init(_ title: String, systemImage: String, color: Color, subtitle: String? = nil) {
        self.init(title, image: Image(systemName: systemImage), color: color, subtitle: subtitle)
    }

    public init(_ title: String, symbol: String, color: Color, subtitle: String? = nil) {
        self.init(title, image: Image(systemName: symbol), color: color, subtitle: subtitle)
    }

    public init(_ title: String, image: Image, color: Color, subtitle: String? = nil) {
        self.title = title
        self.image = image
        self.color = color
        self.subtitle = subtitle
    }

    public var body: some View {
        SettingsRowContent(title: title, subtitle: subtitle) {
            SettingsIconBadge(image: image, color: color)
        }
    }
}

struct SettingsRowContent<Icon: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    let subtitle: String?
    @ViewBuilder let icon: () -> Icon

    var body: some View {
        HStack(alignment: dynamicTypeSize.isAccessibilitySize ? .top : .center, spacing: 12) {
            icon()
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.body)
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// Trailing indicator for rows that open an external destination or webpage.
public struct SettingsExternalLinkTrailing: View {
    public init() {}

    public var body: some View {
        Image(systemName: "arrow.up.right")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.tertiary)
            .accessibilityHidden(true)
    }
}

/// Inline status or notice banner inside a Form/List settings section.
public struct SettingsSectionNoticeRow: View {
    private let systemImage: String
    private let text: String
    private let color: Color

    public init(systemImage: String, text: String, color: Color) {
        self.systemImage = systemImage
        self.text = text
        self.color = color
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: systemImage)
                .font(.caption.weight(.semibold))
                .foregroundStyle(color)
                .padding(.top, 1)
                .accessibilityHidden(true)

            Text(text)
                .font(.caption)
                .foregroundStyle(color)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Shared MIIT App ICP filing section with copy support and official query link.
public struct AppFilingSection: View {
    public static let defaultQueryURL = URL(string: "https://beian.miit.gov.cn/")!

    private let filingNumber: String
    private let queryURL: URL
    private let onCopy: ((String) -> Void)?

    public init(
        filingNumber: String,
        queryURL: URL = AppFilingSection.defaultQueryURL,
        onCopy: ((String) -> Void)? = nil
    ) {
        self.filingNumber = filingNumber
        self.queryURL = queryURL
        self.onCopy = onCopy
    }

    public var body: some View {
        Section("App 备案") {
            LabeledContent("ICP 备案号", value: filingNumber)
                .contextMenu {
                    if let onCopy {
                        Button("复制备案号", systemImage: "doc.on.doc") {
                            onCopy(filingNumber)
                        }
                    }
                }

            Link(destination: queryURL) {
                SupportMenuLabel("工信部备案查询", icon: .system("checkmark.seal"), external: true)
            }
            .supportMenuRow()
            .accessibilityIdentifier("support.icp.query")
        }
    }
}
