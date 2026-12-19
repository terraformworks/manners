import CoreGraphics
import XCTest

@testable import ComputerUse

final class EvidenceTests: XCTestCase {
  @MainActor func testFilteredFinalFrameIsValidatedAgainBeforeBeingSaved() async throws {
    let ctx = try XCTUnwrap(
      CGContext(
        data: nil, width: 80, height: 64, bitsPerComponent: 8, bytesPerRow: 320,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    let img = try XCTUnwrap(ctx.makeImage())
    for moved in [false, true] {
      var trace = [String]()
      var taken = false
      let capture = FinalEvidence(
        take: {
          trace.append("still")
          taken = true
          return img
        },
        validate: {
          trace.append("validate")
          if taken && moved { throw Failure("focus changed") }
        },
        save: { _ in
          trace.append("save")
          return [:]
        })
      do {
        _ = try await capture.collect()
        XCTAssertFalse(moved)
      } catch { XCTAssertTrue(moved) }
      XCTAssertEqual(
        trace,
        moved ? ["validate", "still", "validate"] : ["validate", "still", "validate", "save"])
    }
  }
  func testToolbarStripCannotBeChosenInsteadOfContentWindow() {
    func row(_ id: Int, _ width: Int, _ height: Int) -> Object {
      [
        kCGWindowNumber as String: id, kCGWindowOwnerPID as String: Int32(99),
        kCGWindowLayer as String: 0,
        kCGWindowBounds as String: CGRect(x: 0, y: 0, width: width, height: height)
          .dictionaryRepresentation,
      ]
    }
    XCTAssertEqual(
      eligibleWindows([row(530, 1920, 32), row(528, 1920, 1080)], pid: 99).compactMap {
        $0[kCGWindowNumber as String] as? Int
      }, [528])
  }
}
