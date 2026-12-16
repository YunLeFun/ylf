// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "YunleApple",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "YunleDiagnostics", targets: ["YunleDiagnostics"]),
        .library(name: "YunleFeedback", targets: ["YunleFeedback"]),
        .library(name: "YunleSupportUI", targets: ["YunleSupportUI"]),
        .library(name: "YunleAuth", targets: ["YunleAuth"]),
        .library(name: "YunleAuthBrowser", targets: ["YunleAuthBrowser"]),
        .library(name: "YunleAccountUI", targets: ["YunleAccountUI"]),
    ],
    targets: [
        .target(name: "YunleDiagnostics", path: "packages/apple-support/Sources/YunleDiagnostics"),
        .target(name: "YunleFeedback", dependencies: ["YunleDiagnostics"],
                path: "packages/apple-support/Sources/YunleFeedback"),
        .testTarget(name: "YunleDiagnosticsTests", dependencies: ["YunleDiagnostics"],
                    path: "packages/apple-support/Tests/YunleDiagnosticsTests"),
        .testTarget(name: "YunleFeedbackTests", dependencies: ["YunleFeedback"],
                    path: "packages/apple-support/Tests/YunleFeedbackTests"),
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
        .target(
            name: "YunleAccountUI",
            dependencies: ["YunleAuth", "YunleAuthBrowser"],
            path: "packages/apple-auth/Sources/YunleAccountUI"
        ),
        .testTarget(
            name: "YunleAuthTests",
            dependencies: ["YunleAuth", "YunleAuthBrowser", "YunleAccountUI"],
            path: "packages/apple-auth/Tests/YunleAuthTests",
            resources: [.copy("Fixtures")]
        ),
    ]
)
