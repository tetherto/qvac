// swift-tools-version: 6.1
import PackageDescription

let package = Package(
  name: "QvacSDK",
  platforms: [.iOS(.v15), .macOS(.v13)],
  products: [
    .library(name: "QvacSDK", targets: ["QvacSDK"]),
    .library(name: "QvacBareKit", targets: ["QvacBareKit"]),
  ],
  dependencies: [
    // At least the Bare Kit that bare-stow names for the worker bundles, on the
    // JavaScriptCore the bundles are converted for.
    .package(url: "https://github.com/holepunchto/bare-kit-swift", from: "2.5.0", traits: ["JavaScriptCore"]),
    .package(url: "https://github.com/holepunchto/bare-rpc-swift", .upToNextMajor(from: "3.0.0")),
    .package(url: "https://github.com/holepunchto/bare-stow-host-swift", .upToNextMinor(from: "0.2.1")),
    .package(url: "https://github.com/holepunchto/compact-encoding-swift", .upToNextMajor(from: "1.0.1")),
  ],
  targets: [
    .target(
      name: "QvacSDK",
      dependencies: [
        .product(name: "BareRPC", package: "bare-rpc-swift"),
        .product(name: "BareStowHost", package: "bare-stow-host-swift"),
        .product(name: "CompactEncoding", package: "compact-encoding-swift"),
      ],
      path: "Sources/QvacSDK"
    ),
    .target(
      name: "QvacBareKit",
      dependencies: [
        "QvacSDK",
        .product(name: "BareKit", package: "bare-kit-swift"),
        .product(name: "BareStowHost", package: "bare-stow-host-swift"),
      ],
      path: "Sources/QvacBareKit"
    ),
    .testTarget(
      name: "QvacSDKTests",
      dependencies: ["QvacSDK"],
      path: "Tests/QvacSDKTests"
    ),
  ]
)
