import AVFoundation
import XCTest

@testable import ComputerUse

final class InterruptionTests: XCTestCase {
  func testDragReleaseAndEpochFenceWithoutPostingToDesktop() throws {
    var observed: [CGEventType] = []
    let input = InputMonitor(ready: true) { observed.append($0.type) }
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
    input.disarm("human input")
    XCTAssertThrowsError(try input.post(down, epoch: epoch))
    XCTAssertEqual(observed, [.leftMouseDown, .leftMouseUp])
    _ = try input.arm()
    XCTAssertThrowsError(try input.post(down, epoch: epoch))
  }
  func testUnavailableMonitorRefusesToArm() {
    XCTAssertThrowsError(try InputMonitor().arm())
  }
  func testRecordSyntheticFramesAndFinalizeMovie() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let ctx = try XCTUnwrap(
      CGContext(
        data: nil, width: 128, height: 64, bitsPerComponent: 8, bytesPerRow: 512,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    let recorder = Recorder()
    for value in [0.2, 0.8] {
      ctx.setFillColor(gray: value, alpha: 1)
      ctx.fill(CGRect(x: 0, y: 0, width: 128, height: 64))
      try recorder.append(try XCTUnwrap(ctx.makeImage()), folder: folder)
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    recorder.close()
    try await recorder.flush()
    let files = try FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    XCTAssertEqual(files.count, 1)
    let tracks = try await AVURLAsset(url: files[0]).loadTracks(withMediaType: .video)
    XCTAssertEqual(tracks.count, 1)
  }
}
