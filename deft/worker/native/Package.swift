// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "ComputerUse",
  platforms: [.macOS(.v15)],
  products: [
    .executable(name: "ComputerUse", targets: ["ComputerUse"]),
    .executable(name: "CUCredentials", targets: ["CUCredentials"]),
  ],
  targets: [
    .executableTarget(name: "ComputerUse"), .executableTarget(name: "CUCredentials"),
    .testTarget(name: "ComputerUseTests", dependencies: ["ComputerUse"]),
  ],
  swiftLanguageModes: [.v5]
)
