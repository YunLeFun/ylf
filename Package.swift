// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "YunleApple",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "YunleSupportUI", targets: ["YunleSupportUI"]),
        .library(name: "YunleAuth", targets: ["YunleAuth"]),
        .library(name: "YunleAuthBrowser", targets: ["YunleAuthBrowser"]),
    ],
    targets: [
        .target(
            name: "YunleSupportUI",
            path: "packages/apple-support/Sources/YunleSupportUI",
            resources: [.process("Resources")]
        ),
        .testTarget(
            name: "YunleSupportUITests",
            dependencies: ["YunleSupportUI"],
            path: "packages/apple-support/Tests/YunleSupportUITests"
        ),
        .target(
            name: "YunleAuth",
            path: "packages/apple-auth/Sources/YunleAuth"
        ),
        .target(
            name: "YunleAuthBrowser",
            dependencies: ["YunleAuth"],
            path: "packages/apple-auth/Sources/YunleAuthBrowser"
        ),
        .testTarget(
            name: "YunleAuthTests",
            dependencies: ["YunleAuth", "YunleAuthBrowser"],
            path: "packages/apple-auth/Tests/YunleAuthTests",
            resources: [.copy("Fixtures")]
        ),
    ]
)
