// swift-tools-version:5.9
// Compiles the app's non-UI core (API client, models, formatting, stream parser) and runs its
// contract tests on any machine with a Swift toolchain, including Linux. The sources are the same
// files the Xcode project builds; this package only links to them.
import PackageDescription

let package = Package(
    name: "RelayCoreCheck",
    // The app itself needs iOS 18; on a Mac the shared files use text formatting from macOS 12 on.
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "Relay", path: "Sources/Relay"),
        .testTarget(name: "RelayTests", dependencies: ["Relay"], path: "Tests/RelayTests"),
    ]
)
