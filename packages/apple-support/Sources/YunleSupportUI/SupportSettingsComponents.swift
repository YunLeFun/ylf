import SwiftUI

/// Top-level Settings entry badge using a continuous rounded colored background and a symbol or image.
public struct SettingsIconBadge: View {
    public enum Metrics {
        public static let containerSize: CGFloat = 29
        public static let glyphBoxSize: CGFloat = 20
        public static let cornerRadius: CGFloat = 7.5
        public static let shortcutSize: CGFloat = 48
    }

    public enum Style {
        case row, shortcut
    }

    private let image: Image
    private let color: Color
    @ScaledMetric private var size: CGFloat
    @Environment(\.isEnabled) private var isEnabled

    public init(systemName: String, color: Color) {
        self.init(systemImage: systemName, color: color)
    }

    public init(systemImage: String, color: Color) {
        self.init(systemImage: systemImage, color: color, style: .row)
    }

    public init(systemImage: String, color: Color, style: Style) {
        self.init(image: Image(systemName: systemImage), color: color, style: style)
    }

    public init(image: Image, color: Color) {
        self.init(image: image, color: color, style: .row)
    }

    public init(image: Image, color: Color, style: Style) {
        self.image = image
        self.color = color
        let side = style == .row ? Metrics.containerSize : Metrics.shortcutSize
        _size = ScaledMetric(wrappedValue: side, relativeTo: .body)
    }

    public var body: some View {
        let tile = RoundedRectangle(cornerRadius: size * Metrics.cornerRadius / Metrics.containerSize, style: .continuous)
        let glyphSize = size * Metrics.glyphBoxSize / Metrics.containerSize
        tile.fill(color)
            .overlay {
                tile.fill(LinearGradient(
                    stops: [.init(color: .white.opacity(0.28), location: 0),
                            .init(color: .clear, location: 0.7)],
                    startPoint: .top, endPoint: .bottom
                ))
            }
            .overlay {
                tile.strokeBorder(
                    LinearGradient(colors: [.white.opacity(0.35), .clear, .white.opacity(0.14)],
                                   startPoint: .topLeading, endPoint: .bottomTrailing),
                    lineWidth: 0.5 * size / Metrics.containerSize
                )
            }
            .overlay {
                image
                    .resizable()
                    .scaledToFit()
                    .symbolRenderingMode(.monochrome)
                    .fontWeight(.medium)
                    .foregroundStyle(.white)
                    .frame(width: glyphSize, height: glyphSize)
            }
            .frame(width: size, height: size)
            .opacity(isEnabled ? 1 : 0.4)
            .accessibilityHidden(true)
    }
}

/// Top-level Settings row combining a `SettingsIconBadge`, title, and optional subtitle with Dynamic Type support.
public struct SettingsRowLabel: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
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
            if !dynamicTypeSize.isAccessibilitySize {
                SettingsIconBadge(image: image, color: color)
            }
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
