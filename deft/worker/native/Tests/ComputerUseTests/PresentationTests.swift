import XCTest

@testable import ComputerUse

final class PresentationTests: XCTestCase {
  func testOffscreenFrameIsFittedToNegativeOriginDisplay() {
    let screen = CGRect(x: -1280, y: -20, width: 1280, height: 800)
    let old = CGRect(x: 1800, y: 2000, width: 1920, height: 1080)
    XCTAssertFalse(visibleContent(old, on: screen))
    let restored = restoredFrame(old, on: screen)
    XCTAssertTrue(screen.contains(restored))
    XCTAssertTrue(visibleContent(restored, on: screen))
  }
  @MainActor func testFailedWindowCaptureRevalidatesBeforeDisplayFallback() async throws {
    var log = [String]()
    let result: Int = try await captureWithDisplayFallback(
      window: {
        log.append("window")
        throw Failure("capture failed")
      }, validate: { log.append("check") },
      display: { _ in
        log.append("display")
        return 7
      })
    XCTAssertEqual(result, 7)
    XCTAssertEqual(log, ["window", "check", "display"])
    do {
      let _: Int = try await captureWithDisplayFallback(
        window: { throw Failure("capture failed") }, validate: { throw Failure("input takeover") },
        display: { _ in
          XCTFail("fallback after takeover")
          return 0
        })
      XCTFail()
    } catch {}
  }
}
