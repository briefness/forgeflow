// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "ForgeFlowDesktop",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "ForgeFlowDesktop", targets: ["ForgeFlowDesktop"])
    ],
    targets: [
        .executableTarget(
            name: "ForgeFlowDesktop",
            path: "Sources/ForgeFlowDesktop",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("WebKit"),
                .linkedFramework("Carbon"),
                .linkedFramework("UserNotifications"),
                .linkedFramework("Security"),
            ]
        ),
        .testTarget(
            name: "ForgeFlowDesktopTests",
            dependencies: ["ForgeFlowDesktop"],
            path: "Tests/ForgeFlowDesktopTests"
        )
    ]
)
