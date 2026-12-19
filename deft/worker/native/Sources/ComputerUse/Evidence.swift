import AppKit
import ScreenCaptureKit

// Final evidence needs a filtered screenshot, not a new observation for a
// model turn. Keep stream startup, OCR and accessibility-tree traversal out.
@MainActor
struct FinalEvidence {
  let take: () async throws -> CGImage
  let validate: () throws -> Void
  let save: (CGImage) throws -> Object
  func collect() async throws -> Object {
    try validate()
    let image = try await take()
    try validate()
    return try save(image)
  }
}

// WindowServer also reports level-zero full-screen toolbar strips. The mini
// reported a 1920 x 32 strip in front of the app's 1920 x 1080 content window.
func eligibleWindows(_ list: [Object], pid: pid_t) -> [Object] {
  list.filter { item in
    guard item[kCGWindowOwnerPID as String] as? Int32 == pid,
      item[kCGWindowLayer as String] as? Int == 0,
      let raw = item[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: raw),
      rect.width >= 80, rect.height >= 64
    else { return false }
    return (item[kCGWindowAlpha as String] as? Double ?? 1) > 0
  }
}

@MainActor
func captureWithDisplayFallback<T>(
  window: () async throws -> T, validate: () throws -> Void,
  display: (Error) async throws -> T
) async throws -> T {
  do { return try await window() } catch {
    try validate()
    return try await display(error)
  }
}

extension Desktop {
  func finalEvidence(_ p: Object) async throws -> Object {
    try check()
    guard let folder, let expected = p["app"] as? String, apps.contains(expected),
      let app = NSRunningApplication.runningApplications(withBundleIdentifier: expected).first(
        where: { !$0.isTerminated })
    else { throw Failure("final evidence application unavailable") }
    sample?.cancel()
    sample = nil
    evidenceOnly = true
    let pid = app.processIdentifier
    let generation = epoch
    let ax = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(ax, 0.15)
    let all =
      CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID)
      as? [Object] ?? []
    let candidates = eligibleWindows(all, pid: pid)
    let windows = (attribute(ax, kAXWindowsAttribute) as? [AXUIElement]) ?? []
    let main =
      nodeAttribute(ax, kAXFocusedWindowAttribute) ?? nodeAttribute(ax, kAXMainWindowAttribute)
    func bounds(_ row: Object) -> CGRect? {
      (row[kCGWindowBounds as String] as? NSDictionary).flatMap {
        CGRect(dictionaryRepresentation: $0)
      }
    }
    let matching = main.flatMap { item in
      elementBounds(item).flatMap { rect in candidates.first(where: { bounds($0) == rect }) }
    }
    guard let target = matching ?? (candidates.count == 1 ? candidates.first : nil),
      let wid = target[kCGWindowNumber as String] as? UInt32, let rect = bounds(target)
    else { throw Failure("final evidence window ambiguous or unavailable") }
    let original = windows.first { elementBounds($0) == rect } ?? main
    func validate() throws {
      try input.check(generation)
      try check()
      guard !app.isTerminated, apps.contains(expected),
        let current = (CGWindowListCopyWindowInfo(.optionIncludingWindow, wid) as? [Object])?.first,
        current[kCGWindowOwnerPID as String] as? Int32 == pid, bounds(current) == rect
      else { throw Failure("final evidence target changed") }
      if let focus = nodeAttribute(ax, kAXFocusedUIElementAttribute), secure(focus) {
        throw Failure("password handoff")
      }
      if let original {
        guard try state(application: app, selectedWindow: original) != nil else {
          throw Failure("final window no longer accessible")
        }
      }
    }
    var route = "final-window"
    var fallbackError: String?
    var displayID: CGDirectDisplayID?
    func config(_ size: CGSize, _ scale: CGFloat) -> SCStreamConfiguration {
      let cfg = SCStreamConfiguration()
      let s = min(scale, 1440 / max(size.width, size.height, 1))
      cfg.width = max(2, Int(size.width * s))
      cfg.height = max(2, Int(size.height * s))
      cfg.capturesAudio = false
      cfg.captureMicrophone = false
      cfg.showsCursor = false
      cfg.ignoreShadowsSingleWindow = true
      return cfg
    }
    let evidence = FinalEvidence(
      take: {
        let content = try await SCShareableContent.excludingDesktopWindows(
          true, onScreenWindowsOnly: false)
        guard
          let window = content.windows.first(where: {
            $0.windowID == wid && $0.owningApplication?.processID == pid
          })
        else { throw Failure("evidence window disappeared") }
        try validate()
        let filter = SCContentFilter(desktopIndependentWindow: window)
        return try await captureWithDisplayFallback(
          window: {
            try await SCScreenshotManager.captureImage(
              contentFilter: filter,
              configuration: config(window.frame.size, CGFloat(filter.pointPixelScale)))
          }, validate: validate,
          display: { error in
            let fresh = try await SCShareableContent.excludingDesktopWindows(
              true, onScreenWindowsOnly: true)
            guard
              let live = fresh.windows.first(where: {
                $0.windowID == wid && $0.owningApplication?.processID == pid && $0.frame == rect
              }),
              let display = fresh.displays.max(by: { lhs, rhs in
                let a = lhs.frame.intersection(rect)
                let b = rhs.frame.intersection(rect)
                return a.width * a.height < b.width * b.height
              })
            else { throw Failure("display fallback could not locate visible target") }
            let crop = display.frame.intersection(rect)
            guard !crop.isNull, crop.width >= 2, crop.height >= 2 else {
              throw Failure("display fallback target outside display")
            }
            try validate()
            let scoped = SCContentFilter(display: display, including: [live])
            let cfg = config(crop.size, CGFloat(scoped.pointPixelScale))
            cfg.sourceRect = crop.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
            let frame = try await SCScreenshotManager.captureImage(
              contentFilter: scoped, configuration: cfg)
            route = "final-display-window-filtered"
            displayID = display.displayID
            let issue = error as NSError
            fallbackError = issue.domain + " " + String(issue.code)
            return frame
          })
      }, validate: validate,
      save: { image in
        let file = folder.appendingPathComponent(UUID().uuidString + ".png")
        guard
          let data = NSBitmapImageRep(cgImage: image).representation(
            using: .png, properties: [.interlaced: false])
        else { throw Failure("cannot encode final screenshot") }
        try data.write(to: file, options: .atomic)
        try self.recorder.append(image, folder: folder)
        var result: Object = [
          "app": expected, "window": wid, "image": file.path, "captureMode": route,
          "width": image.width, "height": image.height,
        ]
        if let fallbackError, let displayID {
          result["windowCaptureError"] = fallbackError
          result["displayID"] = displayID
        }
        return result
      })
    return try await evidence.collect()
  }
}
