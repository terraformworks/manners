import AppKit

func visibleContent(_ rect: CGRect, on display: CGRect) -> Bool {
  let hit = rect.intersection(display)
  return !hit.isNull && hit.width >= min(rect.width, 160) && hit.height >= min(rect.height, 100)
    && rect.minY >= display.minY && rect.minY + 30 < display.maxY
}
func restoredFrame(_ current: CGRect, on display: CGRect) -> CGRect {
  let safe = display.insetBy(dx: 24, dy: 36)
  let size = CGSize(width: min(current.width, safe.width), height: min(current.height, safe.height))
  return CGRect(
    x: max(safe.minX, min(current.minX, safe.maxX - size.width)),
    y: max(safe.minY, min(current.minY, safe.maxY - size.height)), width: size.width,
    height: size.height)
}

extension Desktop {
  func present(_ bundle: String) async throws -> Object {
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else {
      throw Failure("application unavailable")
    }
    try await launch(url)
    guard
      let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first(
        where: { !$0.isTerminated })
    else { throw Failure("application did not launch") }
    let pid = app.processIdentifier
    let ax = AXUIElementCreateApplication(pid)
    let generation = epoch
    AXUIElementSetMessagingTimeout(ax, 0.2)
    func issue<T>(_ name: String, _ f: () throws -> T) throws -> T {
      try check()
      guard !app.isTerminated else { throw Failure("application exited") }
      return try input.dispatch(generation, snapshot: snapshotID, target: name, perform: f)
    }
    func onScreen() -> [Object] {
      eligibleWindows(
        CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
          as? [Object] ?? [], pid: pid)
    }
    func bounds(_ row: Object) -> CGRect? {
      (row[kCGWindowBounds as String] as? NSDictionary).flatMap {
        CGRect(dictionaryRepresentation: $0)
      }
    }
    let screens = displayLayout().compactMap { d -> CGRect? in
      guard let x = d["x"] as? CGFloat, let y = d["y"] as? CGFloat, let w = d["width"] as? CGFloat,
        let h = d["height"] as? CGFloat
      else { return nil }
      return CGRect(x: x, y: y, width: w, height: h)
    }
    guard !screens.isEmpty else { throw Failure("no active display") }
    if app.isHidden { _ = try issue("unhide") { app.unhide() } }
    _ = try issue("activate") { app.activate(options: [.activateAllWindows]) }
    var raised = false
    var moved = false
    var unminimized = false
    var exitedFullScreen = false
    for turn in 0..<32 {
      try check()
      let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
      let windows = attribute(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []
      let content = windows.filter {
        elementBounds($0).map { $0.width >= 80 && $0.height >= 64 } ?? false
      }
      let focused =
        nodeAttribute(ax, kAXFocusedWindowAttribute) ?? nodeAttribute(ax, kAXMainWindowAttribute)
      let win =
        focused.flatMap { w in content.first(where: { CFEqual($0, w) }) }
        ?? (content.count == 1 ? content[0] : nil)
      if let win, let rect = elementBounds(win) {
        if attribute(win, kAXModalAttribute) as? Bool == true {
          throw Failure("target has a modal window")
        }
        if !unminimized && attribute(win, kAXMinimizedAttribute) as? Bool == true {
          try issue("unminimize") {
            guard
              AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
                == .success
            else { throw Failure("window refused unminimize") }
          }
          unminimized = true
        }
        if !raised {
          _ = try issue("raise") { AXUIElementPerformAction(win, kAXRaiseAction as CFString) }
          raised = true
        }
        let shown = onScreen()
        if front && shown.contains(where: { bounds($0) == rect })
          && screens.contains(where: { visibleContent(rect, on: $0) })
        {
          return [
            "focused": bundle, "visible": true, "raised": raised, "moved": moved,
            "window": shown.first(where: { bounds($0) == rect })?[kCGWindowNumber as String] ?? 0,
          ]
        }
        if turn >= 5 && !exitedFullScreen && shown.isEmpty
          && attribute(win, "AXFullScreen") as? Bool == true
        {
          _ = try issue("leave hidden full-screen space") {
            AXUIElementSetAttributeValue(win, "AXFullScreen" as CFString, kCFBooleanFalse)
          }
          exitedFullScreen = true
        } else if turn >= 7 && !moved
          && (!screens.contains(where: { visibleContent(rect, on: $0) }) || shown.isEmpty)
        {
          let goal = restoredFrame(rect, on: screens[0])
          var pt = goal.origin
          var sz = goal.size
          if goal.size != rect.size, let v = AXValueCreate(.cgSize, &sz) {
            _ = try issue("resize") {
              AXUIElementSetAttributeValue(win, kAXSizeAttribute as CFString, v)
            }
          }
          if let v = AXValueCreate(.cgPoint, &pt) {
            _ = try issue("position") {
              AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, v)
            }
          }
          _ = try issue("raise positioned window") {
            AXUIElementPerformAction(win, kAXRaiseAction as CFString)
          }
          moved = true
        }
      } else if front {
        let shown = onScreen()
        if shown.count == 1, let r = bounds(shown[0]),
          screens.contains(where: { visibleContent(r, on: $0) })
        {
          return [
            "focused": bundle, "visible": true, "window": shown[0][kCGWindowNumber as String] ?? 0,
            "source": "WindowServer",
          ]
        }
        if turn == 3 {
          _ = try issue("enable application accessibility") {
            AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
          }
        }
      }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    throw Failure("app activated but a frontmost visible content window could not be verified")
  }
}
