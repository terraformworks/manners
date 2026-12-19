import XCTest

@testable import ComputerUse

final class GeometryTests: XCTestCase {
  func testRetinaWithNegativeOrigin() throws {
    let map = DisplayMap(
      bounds: CGRect(x: -1000, y: -50, width: 800, height: 500),
      pixels: CGSize(width: 1600, height: 1000))
    XCTAssertEqual(try map.point(x: 200, y: 100), CGPoint(x: -900, y: 0))
    XCTAssertThrowsError(try map.point(x: 1600, y: 10))
    XCTAssertThrowsError(try map.point(x: -1, y: 0))
  }
}
