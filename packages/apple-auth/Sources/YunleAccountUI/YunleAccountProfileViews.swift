import Foundation
import SwiftUI

/// Renders a circular YunLeFun account avatar with safe URL validation and symbol/initial fallbacks.
public struct YunleAccountAvatar: View {
    private let url: URL?
    private let size: CGFloat
    private let isAuthenticated: Bool
    private let fallbackSymbol: String
    private let fallbackText: String?
    private let fallbackColor: Color?

    public init(
        url: URL?,
        size: CGFloat = 44,
        isAuthenticated: Bool = true,
        fallbackSymbol: String = "person.fill",
        fallbackText: String? = nil,
        fallbackColor: Color? = nil
    ) {
        self.url = url
        self.size = size
        self.isAuthenticated = isAuthenticated
        self.fallbackSymbol = fallbackSymbol
        self.fallbackText = fallbackText
        self.fallbackColor = fallbackColor
    }

    public init(
        urlString: String?,
        allowLoopbackHTTP: Bool = false,
        size: CGFloat = 44,
        isAuthenticated: Bool = true,
        fallbackSymbol: String = "person.fill",
        fallbackText: String? = nil,
        fallbackColor: Color? = nil
    ) {
        self.init(
            url: Self.validatedAvatarURL(urlString, allowLoopbackHTTP: allowLoopbackHTTP),
            size: size,
            isAuthenticated: isAuthenticated,
            fallbackSymbol: fallbackSymbol,
            fallbackText: fallbackText,
            fallbackColor: fallbackColor
        )
    }

    /// Validates that a remote avatar URL uses HTTPS (or optional loopback HTTP) without embedded credentials.
    public static func validatedAvatarURL(_ raw: String?, allowLoopbackHTTP: Bool = false) -> URL? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty,
              trimmed.count <= 512,
              let components = URLComponents(string: trimmed),
              components.user == nil,
              components.password == nil,
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(),
              !host.isEmpty
        else {
            return nil
        }
        if scheme == "https" {
            return components.url
        }
        if scheme == "http", allowLoopbackHTTP, isLoopbackHost(host) {
            return components.url
        }
        return nil
    }

    private static func isLoopbackHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        return lower == "localhost"
            || lower == "127.0.0.1"
            || lower == "::1"
            || lower == "[::1]"
            || lower.hasSuffix(".localhost")
    }

    public var body: some View {
        AsyncImage(url: url) { phase in
            if let image = phase.image {
                image
                    .resizable()
                    .scaledToFill()
            } else {
                fallbackAvatar
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }

    private var normalizedFallbackText: String? {
        guard let trimmed = fallbackText?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    @ViewBuilder
    private var fallbackAvatar: some View {
        if let initial = normalizedFallbackText {
            let tint = fallbackColor ?? Color.accentColor
            ZStack {
                Circle().fill(tint.opacity(0.14))
                Text(initial)
                    .font(.system(size: size * 0.42, weight: .semibold, design: .rounded))
                    .foregroundStyle(tint)
            }
        } else if let fallbackColor {
            ZStack {
                Circle().fill(fallbackColor.opacity(0.14))
                Image(systemName: fallbackSymbol)
                    .font(.system(size: size * 0.44, weight: .semibold))
                    .foregroundStyle(fallbackColor)
            }
        } else {
            ZStack {
                if isAuthenticated {
                    Circle().fill(Color.accentColor.gradient)
                    Image(systemName: fallbackSymbol)
                        .font(.system(size: size * 0.44, weight: .semibold))
                        .foregroundStyle(.white)
                } else {
                    Circle().fill(Color.secondary.opacity(0.16))
                    Image(systemName: fallbackSymbol)
                        .font(.system(size: size * 0.44, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}

/// Top-level Settings / Me account summary row modeled after iOS system settings.
public struct YunleAccountSummaryRow: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private let title: String
    private let subtitle: String
    private let avatarURL: URL?
    private let isAuthenticated: Bool
    private let isBusy: Bool
    private let fallbackSymbol: String
    private let fallbackColor: Color?

    public init(
        title: String,
        subtitle: String,
        avatarURL: URL? = nil,
        isAuthenticated: Bool,
        isBusy: Bool = false,
        fallbackSymbol: String = "person.fill",
        fallbackColor: Color? = nil
    ) {
        self.title = title
        self.subtitle = subtitle
        self.avatarURL = avatarURL
        self.isAuthenticated = isAuthenticated
        self.isBusy = isBusy
        self.fallbackSymbol = fallbackSymbol
        self.fallbackColor = fallbackColor
    }

    public var body: some View {
        HStack(alignment: dynamicTypeSize.isAccessibilitySize ? .top : .center, spacing: 14) {
            YunleAccountAvatar(
                url: avatarURL,
                size: 48,
                isAuthenticated: isAuthenticated,
                fallbackSymbol: fallbackSymbol,
                fallbackColor: fallbackColor
            )
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Color.clear
                .frame(width: 20, height: 20)
                .overlay {
                    if isBusy {
                        ProgressView()
                            .controlSize(.small)
                            .tint(.secondary)
                    }
                }
                .accessibilityHidden(true)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(isBusy ? "正在更新账号" : "")
    }
}

/// Centered Apple ID style header for secondary account management pages with an optional accessory slot.
public struct YunleAccountHeaderView<Accessory: View>: View {
    private let displayName: String
    private let subtitle: String?
    private let subtitleColor: Color
    private let avatarURL: URL?
    private let avatarSize: CGFloat
    private let isBusy: Bool
    private let fallbackSymbol: String
    private let fallbackText: String?
    private let fallbackColor: Color?
    private let accessory: Accessory

    public init(
        displayName: String,
        subtitle: String? = "云乐坊账号",
        subtitleColor: Color = .secondary,
        avatarURL: URL? = nil,
        avatarSize: CGFloat = 72,
        isBusy: Bool = false,
        fallbackSymbol: String = "person.fill",
        fallbackText: String? = nil,
        fallbackColor: Color? = nil,
        @ViewBuilder accessory: () -> Accessory
    ) {
        self.displayName = displayName
        self.subtitle = subtitle
        self.subtitleColor = subtitleColor
        self.avatarURL = avatarURL
        self.avatarSize = avatarSize
        self.isBusy = isBusy
        self.fallbackSymbol = fallbackSymbol
        self.fallbackText = fallbackText
        self.fallbackColor = fallbackColor
        self.accessory = accessory()
    }

    public init(
        displayName: String,
        subtitle: String? = "云乐坊账号",
        subtitleColor: Color = .secondary,
        avatarURL: URL? = nil,
        avatarSize: CGFloat = 72,
        isBusy: Bool = false,
        fallbackSymbol: String = "person.fill",
        fallbackText: String? = nil,
        fallbackColor: Color? = nil
    ) where Accessory == EmptyView {
        self.init(
            displayName: displayName,
            subtitle: subtitle,
            subtitleColor: subtitleColor,
            avatarURL: avatarURL,
            avatarSize: avatarSize,
            isBusy: isBusy,
            fallbackSymbol: fallbackSymbol,
            fallbackText: fallbackText,
            fallbackColor: fallbackColor,
            accessory: { EmptyView() }
        )
    }

    public var body: some View {
        VStack(spacing: 10) {
            YunleAccountAvatar(
                url: avatarURL,
                size: avatarSize,
                isAuthenticated: true,
                fallbackSymbol: fallbackSymbol,
                fallbackText: fallbackText,
                fallbackColor: fallbackColor
            )
            VStack(spacing: 4) {
                Text(displayName)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(.primary)
                    .multilineTextAlignment(.center)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.subheadline)
                        .foregroundStyle(subtitleColor)
                        .multilineTextAlignment(.center)
                }
            }
            accessory
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .overlay(alignment: .topTrailing) {
            if isBusy {
                ProgressView()
                    .controlSize(.small)
                    .tint(.secondary)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityValue(isBusy ? "正在更新账号" : "")
    }
}

/// Canonical display tiers for YunLeFun account entitlements across Apple apps.
public enum YunleMembershipTierDisplay: Equatable, Sendable {
    case member
    case free
    case selfHosted
    case unavailable

    public var label: String {
        switch self {
        case .member:
            return "云乐坊会员"
        case .free:
            return "免费基础版"
        case .selfHosted:
            return "自建模式"
        case .unavailable:
            return "会员状态待确认"
        }
    }

    public var tintColor: Color {
        switch self {
        case .member, .unavailable:
            return .orange
        case .free:
            return .accentColor
        case .selfHosted:
            return .secondary
        }
    }
}

/// Capsule badge rendering a unified YunLeFun membership tier label.
public struct YunleMembershipBadgeView: View {
    private let tier: YunleMembershipTierDisplay
    private let accentColor: Color?

    public init(tier: YunleMembershipTierDisplay, accentColor: Color? = nil) {
        self.tier = tier
        self.accentColor = accentColor
    }

    private var foreground: Color {
        accentColor ?? tier.tintColor
    }

    private var background: Color {
        switch tier {
        case .selfHosted:
            return Color.secondary.opacity(0.14)
        case .member, .free, .unavailable:
            return foreground.opacity(0.14)
        }
    }

    public var body: some View {
        Text(tier.label)
            .font(.caption.weight(.medium))
            .foregroundStyle(foreground)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(background, in: Capsule())
    }
}

/// Compact icon-only refresh button paired with an inline loading spinner.
public struct YunleCompactRefreshButton: View {
    private let isLoading: Bool
    private let accessibilityLabel: String
    private let action: () -> Void

    public init(
        isLoading: Bool,
        accessibilityLabel: String = "刷新账号资料与会员状态",
        action: @escaping () -> Void
    ) {
        self.isLoading = isLoading
        self.accessibilityLabel = accessibilityLabel
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            Group {
                if isLoading {
                    ProgressView()
                        .controlSize(.mini)
                } else {
                    Image(systemName: "arrow.clockwise")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                }
            }
            .frame(width: 28, height: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .disabled(isLoading)
        .accessibilityLabel(accessibilityLabel)
    }
}
