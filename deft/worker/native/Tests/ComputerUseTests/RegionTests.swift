import Cocoa
import XCTest

@testable import ComputerUse

final class RegionTests: XCTestCase {
  func image(_ left: String) throws -> CGImage {
    let img = NSImage(size: NSSize(width: 800, height: 160))
    img.lockFocus()
    NSColor.white.setFill()
    NSBezierPath(rect: CGRect(x: 0, y: 0, width: 800, height: 160)).fill()
    let attrs: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 34), .foregroundColor: NSColor.black,
    ]
    (left as NSString).draw(at: CGPoint(x: 25, y: 65), withAttributes: attrs)
    ("Stable panel" as NSString).draw(at: CGPoint(x: 480, y: 65), withAttributes: attrs)
    img.unlockFocus()
    return try XCTUnwrap(img.cgImage(forProposedRect: nil, context: nil, hints: nil))
  }
  func testAccurateOCRRetainsUnchangedRegion() throws {
    var map = RegionText()
    let first = try image("Alpha field")
    try map.update(
      image: first, damage: CGRect(x: 0, y: 0, width: first.width, height: first.height))
    XCTAssertTrue(map.boxes.contains { $0.text.contains("Alpha") })
    let second = try image("Bravo field")
    let start = milliseconds()
    try map.update(
      image: second, damage: CGRect(x: 0, y: 0, width: second.width / 2, height: second.height))
    print("Synthetic regional accurate OCR ms", milliseconds() - start)
    XCTAssertTrue(map.boxes.contains { $0.text.contains("Bravo") })
    XCTAssertTrue(map.boxes.contains { $0.text.contains("Stable") })
    XCTAssertFalse(map.boxes.contains { $0.text.contains("Alpha") })
  }
}
