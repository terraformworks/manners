import Cocoa
import XCTest

@testable import ComputerUse

final class InputSourceTests: XCTestCase {
  let sources = InputSources()
  let at: UInt64 = 9_000_000

  func testSingleHIDMatchAndAmbiguousOrStaleReports() {
    let event = InputSample(time: at, pid: 0, state: 1, keyboard: true)
    sources.record(
      time: at, keyboard: false, device: InputDevice(service: 1, name: "Fixture Mouse"))
    sources.record(
      time: at - 2_000_001, keyboard: true, device: InputDevice(service: 3, name: "Old Keyboard"))
    XCTAssertTrue(sources.describe(event, process: nil).contains("source unknown"))
    sources.record(
      time: at, keyboard: true, device: InputDevice(service: 2, name: "Fixture Keyboard"))
    XCTAssertEqual(
      sources.describe(event, process: "WindowServer"), "HID Fixture Keyboard (time-correlated)")
    sources.record(
      time: at, keyboard: true, device: InputDevice(service: 3, name: "Other Keyboard"))
    XCTAssertTrue(sources.describe(event, process: nil).contains("multiple matching HID services"))
  }

  func testRemoteAndSyntheticSenders() {
    XCTAssertEqual(remoteHIDLabel(transport: "UniversalControl", creator: nil), "Universal Control")
    XCTAssertEqual(
      remoteHIDLabel(transport: "Virtual", creator: "pid 42, screensharingd"), "Screen Sharing/VNC")
    XCTAssertNil(remoteHIDLabel(transport: "USB", creator: nil))
    let e = InputSample(time: at, pid: 42, state: 0, keyboard: false)
    sources.record(
      time: at, keyboard: false, device: InputDevice(service: 2, name: "Fixture Mouse"))
    XCTAssertTrue(sources.describe(e, process: "UniversalControl").hasPrefix("Universal Control"))
    XCTAssertTrue(sources.describe(e, process: "screensharingd").hasPrefix("Screen Sharing/VNC"))
    XCTAssertEqual(sources.describe(e, process: "fixture"), "synthetic event from fixture")
    XCTAssertTrue(
      sources.describe(InputSample(time: at, pid: 0, state: -1, keyboard: true), process: nil)
        .contains("synthetic"))
  }

  func testArmingRemainsFencedAndStopHasItsOwnReason() throws {
    let input = InputMonitor(ready: true) { _ in XCTFail("unexpected desktop event") }
    let time = DispatchTime.now().uptimeNanoseconds
    let prior = input.epoch
    input.disarm(
      "human input", detected: time,
      sample: InputSample(time: time, pid: 0, state: -1, keyboard: false))
    for generation in [prior, input.epoch] {
      XCTAssertThrowsError(try input.arm(expected: generation)) { e in
        XCTAssertTrue(e.localizedDescription.contains("human input while arming · synthetic event"))
      }
    }
    let beforeStop = input.epoch
    input.disarm("remote stop")
    XCTAssertThrowsError(try input.arm(expected: beforeStop)) { e in
      XCTAssertEqual(e.localizedDescription, "remote stop while arming")
    }
  }

  func testOnlyFreshWindowServerTicklesCarryADeviceHint() {
    let now = Date()
    var row: [String: Any] = [
      "AssertType": "UserIsActive", "AssertStartWhen": now,
      "AssertName":
        "com.apple.iohideventsystem.queue.tickle service:AppleUserHIDEventService product:Fixture Keyboard eventType:3",
    ]
    XCTAssertEqual(
      InputSources.tickle(row, near: now), "AppleUserHIDEventService / Fixture Keyboard")
    row["AssertStartWhen"] = now.addingTimeInterval(-180)
    row["AssertTimeoutUpdateTime"] = now
    XCTAssertNil(InputSources.tickle(row, near: now))
    row["AssertStartWhen"] = now
    row["AssertType"] = "PreventUserIdleDisplaySleep"
    XCTAssertNil(InputSources.tickle(row, near: now))
  }
}
