import Cocoa
import XCTest

@testable import ComputerUse

final class BluetoothSetupTests: XCTestCase {
  func testAssistantOwnershipDoesNotNeedWindowTitleOrFocus() {
    let pid: Int32 = 321
    var row: Object = [kCGWindowOwnerPID as String: NSNumber(value: pid)]
    let owner = [pid: BluetoothSetup.assistant]
    XCTAssertEqual(BluetoothSetup.blocker(owners: owner, onScreen: [row]), BluetoothSetup.reason)
    XCTAssertNil(BluetoothSetup.blocker(owners: owner, onScreen: []))
    XCTAssertNotNil(BluetoothSetup.blocker(owners: owner, onScreen: nil))
    XCTAssertNil(BluetoothSetup.blocker(owners: [pid: BluetoothSetup.hosts[0]], onScreen: [row]))
    row[kCGWindowName as String] = "Bluetooth Setup Assistant"
    XCTAssertNil(BluetoothSetup.blocker(owners: [pid: "com.example.editor"], onScreen: [row]))
    XCTAssertEqual(
      BluetoothSetup.blocker(owners: [pid: BluetoothSetup.hosts[0]], onScreen: [row]),
      BluetoothSetup.reason)
    row[kCGWindowAlpha as String] = 0.0
    XCTAssertNil(BluetoothSetup.blocker(owners: owner, onScreen: [row]))
  }

  func testSetupWindowBlocksArmingPostingAndStructuredDispatch() throws {
    var visible = true
    var delivered: [CGEventType] = []
    let input = InputMonitor(ready: true, setupBlocker: { visible ? BluetoothSetup.reason : nil }) {
      delivered.append($0.type)
    }
    XCTAssertThrowsError(try input.arm()) {
      XCTAssertEqual($0.localizedDescription, BluetoothSetup.reason)
    }
    visible = false
    let epoch = try input.arm()
    let down = try XCTUnwrap(
      CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: .zero,
        mouseButton: .left))
    let up = try XCTUnwrap(
      CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: .zero,
        mouseButton: .left))
    try input.post(down, epoch: epoch, release: up)
    visible = true
    XCTAssertThrowsError(try input.post(down, epoch: epoch))
    XCTAssertEqual(delivered, [.leftMouseDown, .leftMouseUp])
    XCTAssertThrowsError(
      try input.dispatch(epoch, snapshot: "") { XCTFail("clicked the setup assistant") })
    visible = false
    XCTAssertThrowsError(try input.check(epoch))
    let waiting = try input.arm()
    visible = true
    input.pollSetupAssistant()
    visible = false
    XCTAssertThrowsError(try input.check(waiting))
  }
}
