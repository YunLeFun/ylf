#if os(iOS)
import SwiftUI
import XCTest
import YunleSupportUI

@MainActor
final class SettingsIconTests: XCTestCase {
    func testSymbolBounds() throws {
        for scheme in [ColorScheme.light, .dark] {
            for category in [DynamicTypeSize.large, .xxxLarge] {
                for symbol in SettingsIconBadge.samples {
                    try checkBounds(symbol, .row, scheme, category)
                }
                for symbol in SettingsIconBadge.shortcuts {
                    try checkBounds(symbol, .shortcut, scheme, category)
                }
            }
        }
    }

    private func checkBounds(_ symbol: String, _ style: SettingsIconBadge.Style,
                             _ scheme: ColorScheme, _ category: DynamicTypeSize) throws {
        // 黑色底板使白色字形与边缘高光可区分，避免依赖具体系统配色。
        let renderer = ImageRenderer(content: SettingsIconBadge(systemImage: symbol, color: .black, style: style)
            .environment(\.colorScheme, scheme)
            .dynamicTypeSize(category))
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.cgImage)
        let side = image.width
        let label = "\(symbol) \(style) \(scheme) \(category)"
        XCTAssertEqual(side, image.height, label)
        if category == .large {
            XCTAssertEqual(side, style == .row ? 87 : 144, label)
        }
        let context = try XCTUnwrap(CGContext(data: nil, width: side, height: side, bitsPerComponent: 8,
                                              bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(),
                                              bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.setFillColor(gray: 0, alpha: 1)
        let rect = CGRect(x: 0, y: 0, width: side, height: side)
        context.fill(rect)
        context.draw(image, in: rect)
        let pixels = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        var bounds = CGRect.null
        for i in 0..<(side * side) where pixels[i] > 200 {
            bounds = bounds.union(CGRect(x: i % side, y: i / side, width: 1, height: 1))
        }
        XCTAssertFalse(bounds.isNull, label)
        let inset = floor(CGFloat(side) * 4 / 29)
        XCTAssertTrue(rect.insetBy(dx: inset, dy: inset).contains(bounds), "\(label) \(bounds)")
        XCTAssertGreaterThan(max(bounds.width, bounds.height), CGFloat(side) * 0.52, label)
    }
}

private extension SettingsIconBadge {
    static let shortcuts = ["tray.fill", "wallet.pass.fill", "square.and.pencil", "hammer.fill"]
    static let samples = shortcuts + [
        "person.2.fill", "qrcode", "clock.arrow.circlepath", "lock.shield", "person.crop.circle",
        "questionmark.circle", "bubble.left.and.bubble.right.fill", "flag.fill", "info.circle",
        "moon.stars.fill", "circle.lefthalf.filled", "clock.fill", "dock.rectangle", "icloud.fill",
        "trash.fill", "gamecontroller.fill", "internaldrive.fill", "square.and.arrow.down.fill",
        "camera.viewfinder", "arrow.triangle.2.circlepath", "wifi", "phone", "envelope", "lock",
        "person.badge.key", "link", "desktopcomputer", "square.grid.2x2", "person.crop.circle.badge.minus",
        "square.stack", "person.2.crop.square.stack", "gamecontroller", "sparkles", "square.and.arrow.down",
        "gearshape", "plus", "list.bullet.rectangle", "crown.fill", "bubble.left.and.bubble.right",
        "archivebox.fill", "arrow.clockwise.icloud.fill", "arrow.down.doc.fill", "arrow.left.arrow.right",
        "bell.badge.fill", "book.closed.fill", "carrot.fill", "checkmark.icloud.fill", "doc.badge.arrow.up.fill",
        "doc.text.fill", "externaldrive.fill", "folder.fill", "globe", "hand.raised.fill", "heart.fill", "info",
        "info.circle.fill", "iphone.radiowaves.left.and.right", "medal.fill", "person.badge.plus",
        "person.crop.circle.badge.checkmark", "person.crop.circle.badge.plus", "person.crop.circle.badge.xmark",
        "questionmark", "questionmark.circle.fill", "rectangle.inset.filled", "slider.horizontal.3",
        "speaker.wave.2.fill", "square.and.arrow.up.fill", "star.circle.fill", "tray.and.arrow.down.fill"
    ]
}

#Preview("设置图标") {
    ScrollView {
        HStack(spacing: 16) {
            ForEach(SettingsIconBadge.shortcuts, id: \.self) { name in
                SettingsIconBadge(systemImage: name, color: .blue, style: .shortcut)
            }
        }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 48))], spacing: 16) {
            ForEach(SettingsIconBadge.samples, id: \.self) { name in
                SettingsIconBadge(systemImage: name, color: .blue)
            }
        }
    }
    .padding()
}
#endif
