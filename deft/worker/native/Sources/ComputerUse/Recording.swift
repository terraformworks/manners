import AVFoundation
import AppKit
import CoreVideo

// One silent screen frame per sample. Close a segment on window size changes,
// at one minute, or on pause. Incomplete crash fragments never count as evidence.
final class Recorder {
  private var completions: [Task<Void, Error>] = []
  private var writer: AVAssetWriter?, track: AVAssetWriterInput?,
    adaptor: AVAssetWriterInputPixelBufferAdaptor?
  private var started: TimeInterval = 0
  private var width = 0, height = 0
  func close() {
    if let writer {
      if writer.status == .writing { track?.markAsFinished() }
      completions.append(
        Task {
          if writer.status == .writing { await writer.finishWriting() }
          if writer.status != .completed { throw Failure("screen recording failed to finalize") }
          try FileManager.default.moveItem(
            at: writer.outputURL,
            to: writer.outputURL.deletingPathExtension().appendingPathExtension("mp4"))
        })
    }
    writer = nil
    track = nil
    adaptor = nil
  }
  func flush() async throws {
    let pending = completions
    completions = []
    for task in pending { try await task.value }
  }
  func append(_ image: CGImage, folder: URL) throws {
    let w = (image.width / 2) * 2
    let h = (image.height / 2) * 2
    guard w >= 2, h >= 2 else { throw Failure("empty window") }
    let now = ProcessInfo.processInfo.systemUptime
    if w != width || h != height || now - started > 60 { close() }
    if writer == nil {
      let url = folder.appendingPathComponent(UUID().uuidString + ".partial")
      let out = try AVAssetWriter(outputURL: url, fileType: .mp4)
      let input = AVAssetWriterInput(
        mediaType: .video,
        outputSettings: [
          AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h,
          AVVideoCompressionPropertiesKey: [
            AVVideoAverageBitRateKey: 400_000, AVVideoExpectedSourceFrameRateKey: 1,
          ],
        ])
      input.expectsMediaDataInRealTime = true
      let adapter = AVAssetWriterInputPixelBufferAdaptor(
        assetWriterInput: input,
        sourcePixelBufferAttributes: [
          kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB,
          kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
        ])
      guard out.canAdd(input) else { throw Failure("recording codec unavailable") }
      out.add(input)
      guard out.startWriting() else { throw Failure("cannot start recording") }
      out.startSession(atSourceTime: .zero)
      writer = out
      track = input
      adaptor = adapter
      width = w
      height = h
      started = now
    }
    guard writer?.status == .writing else { throw Failure("recording failed") }
    guard track?.isReadyForMoreMediaData == true else { return }
    var pixel: CVPixelBuffer?
    guard let pool = adaptor?.pixelBufferPool,
      CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixel) == kCVReturnSuccess, let pixel
    else {
      throw Failure("recording buffer unavailable")
    }
    CVPixelBufferLockBaseAddress(pixel, [])
    do {
      defer { CVPixelBufferUnlockBaseAddress(pixel, []) }
      guard
        let context = CGContext(
          data: CVPixelBufferGetBaseAddress(pixel), width: w, height: h, bitsPerComponent: 8,
          bytesPerRow: CVPixelBufferGetBytesPerRow(pixel), space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)
      else { throw Failure("recording buffer unavailable") }
      context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    }
    guard
      adaptor?.append(
        pixel, withPresentationTime: CMTime(seconds: now - started, preferredTimescale: 1000))
        == true
    else { throw Failure("recording write failed") }
  }
}
