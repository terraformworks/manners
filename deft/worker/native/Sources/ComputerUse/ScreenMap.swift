import Cocoa
import CoreImage
import ScreenCaptureKit
import Vision

func milliseconds() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }

struct Frame {
  let image: CGImage
  let changed: CGRect
  let time: Double
}
/// Retains only the most recent pixel buffer. Damage accumulates until the
/// observer consumes it; coalescing frames must never lose an earlier edit.
final class WindowStream: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  let lock = NSLock(), queue = DispatchQueue(label: "works.terraform.cu.frames")
  private var serial = 0
  var revision: Int { lock.withLock { serial } }
  let admitted: () -> Bool
  init(admitted: @escaping () -> Bool) { self.admitted = admitted }
  private var buffer: CVPixelBuffer?, damage: CGRect = .null, time = 0.0, stopped = false
  private var stream: SCStream?
  private let context = CIContext(options: [.cacheIntermediates: false])
  func start(_ filter: SCContentFilter, _ size: CGSize) async throws {
    let cfg = SCStreamConfiguration()
    cfg.width = max(2, Int(size.width))
    cfg.height = max(2, Int(size.height))
    cfg.queueDepth = 3
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 12)
    cfg.pixelFormat = kCVPixelFormatType_32BGRA
    cfg.showsCursor = false
    cfg.ignoreShadowsSingleWindow = true
    let s = SCStream(filter: filter, configuration: cfg, delegate: self)
    stream = s
    try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    try await s.startCapture()
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    lock.withLock {
      stopped = true
      buffer = nil
    }
  }
  func stream(
    _ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType
  ) {
    guard type == .screen, let buf = sample.imageBuffer,
      let info =
        (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]])?.first,
      let status = info[.status] as? Int, status == SCFrameStatus.complete.rawValue
    else { return }
    let full = CGRect(
      x: 0, y: 0, width: CVPixelBufferGetWidth(buf), height: CVPixelBufferGetHeight(buf))
    let rects = (info[.dirtyRects] as? [Any])?.map { raw -> CGRect in
      if let v = raw as? NSValue { return v.rectValue }
      if let d = raw as? NSDictionary { return CGRect(dictionaryRepresentation: d) ?? full }
      return full
    }
    lock.withLock {
      guard !stopped, admitted() else {
        buffer = nil
        damage = .null
        return
      }
      serial += 1
      if buffer == nil || rects == nil {
        damage = full
      } else {
        for raw in rects ?? [] { damage = damage.union(raw.intersection(full)) }
      }
      buffer = buf
      time = milliseconds()
    }
  }
  func frame(consume: Bool) async throws -> Frame {
    for _ in 0..<20 {
      let (b, rect, t, end) = lock.withLock {
        let state = (buffer, damage, time, stopped)
        if consume && buffer != nil { damage = .null }
        return state
      }
      if end { throw Failure("capture stream stopped") }
      if let b {
        let ci = CIImage(cvPixelBuffer: b)
        guard let image = context.createCGImage(ci, from: ci.extent) else {
          throw Failure("cannot materialize frame")
        }
        return Frame(image: image, changed: rect, time: t)
      }
      try await Task.sleep(nanoseconds: 15_000_000)
    }
    throw Failure("capture stream produced no frame")
  }
  func close() {
    lock.withLock {
      stopped = true
      buffer = nil
      damage = .null
    }
    if let s = stream { Task { try? await s.stopCapture() } }
    stream = nil
  }
}

struct TextBox {
  let text: String, rect: CGRect, confidence: Float
  var json: Object {
    [
      "text": text, "source": "ocr", "confidence": confidence,
      "bounds": [rect.minX, rect.minY, rect.width, rect.height],
    ]
  }
}
struct RegionText {
  private(set) var boxes: [TextBox] = []
  mutating func update(image: CGImage, damage: CGRect) throws {
    guard !damage.isNull, !damage.isEmpty else { return }
    let full = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    var region = damage.insetBy(dx: -16, dy: -12).intersection(full)
    for box in boxes where region.intersects(box.rect) { region = region.union(box.rect) }
    region = region.integral.intersection(full)
    guard !region.isEmpty, let crop = image.cropping(to: region) else { return }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: crop).perform([request])
    boxes.removeAll { region.intersects($0.rect) }
    for match in request.results ?? [] {
      guard let c = match.topCandidates(1).first else { continue }
      let r = match.boundingBox
      boxes.append(
        TextBox(
          text: c.string,
          rect: CGRect(
            x: region.minX + r.minX * region.width,
            y: region.minY + (1 - r.maxY) * region.height, width: r.width * region.width,
            height: r.height * region.height), confidence: c.confidence))
    }
  }
}
@MainActor final class MapInvalidation {
  var revision = 0, scene = 0
  private var window: AXUIElement?
  private var observer: AXObserver?, root: AXUIElement?, pid: pid_t = 0
  private var tokens: [NSObjectProtocol] = []
  init() {
    tokens.append(
      NotificationCenter.default.addObserver(
        forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
      ) { [weak self] _ in
        Task { @MainActor in
          self?.revision += 1
          self?.scene += 1
        }
      })
    for n in [
      NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification,
    ] {
      tokens.append(
        NSWorkspace.shared.notificationCenter.addObserver(forName: n, object: nil, queue: .main) {
          [weak self] _ in
          Task { @MainActor in
            self?.revision += 1
            self?.scene += 1
          }
        })
    }
  }
  func bind(_ id: pid_t, app: AXUIElement) {
    guard pid != id else { return }
    clear()
    pid = id
    root = app
    revision += 1
    var o: AXObserver?
    guard
      AXObserverCreate(
        id,
        { _, _, _, ref in
          guard let ref else { return }
          let owner = Unmanaged<MapInvalidation>.fromOpaque(ref).takeUnretainedValue()
          MainActor.assumeIsolated { owner.revision += 1 }
        }, &o) == .success, let o
    else { return }
    observer = o
    for n in [
      kAXFocusedWindowChangedNotification, kAXFocusedUIElementChangedNotification,
      kAXWindowCreatedNotification, kAXWindowMovedNotification, kAXWindowResizedNotification,
    ] {
      AXObserverAddNotification(o, app, n as CFString, Unmanaged.passUnretained(self).toOpaque())
    }
    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .commonModes)
  }
  func bindWindow(_ next: AXUIElement) {
    if let window, CFEqual(window, next) { return }
    let events = [
      kAXMovedNotification, kAXResizedNotification, kAXTitleChangedNotification,
      kAXUIElementDestroyedNotification,
    ]
    if let o = observer {
      if let window {
        for event in events { AXObserverRemoveNotification(o, window, event as CFString) }
      }
      for event in events {
        AXObserverAddNotification(
          o, next, event as CFString, Unmanaged.passUnretained(self).toOpaque())
      }
    }
    window = next
    revision += 1
  }
  func clear() {
    if let o = observer {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .commonModes)
    }
    observer = nil
    window = nil
    root = nil
    pid = 0
    revision += 1
  }
}
