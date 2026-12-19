import Carbon
import Cocoa
import CryptoKit
import ScreenCaptureKit

struct WindowState {
  var bundle: String, title: String
  var pid: pid_t
  var window: AXUIElement
  var nodes: [AXUIElement]
  var fields: [Object]
  var truncated: Bool, modal: Bool
}

@MainActor final class Desktop {
  let input = InputMonitor(setupBlocker: BluetoothSetup.current), recorder = Recorder()
  var pressSelectors: [[String: String]] = []
  var evidenceOnly = false
  var epoch = -1, apps = Set<String>(), operandIDs: [String: [String]] = [:]
  var folder: URL?, sample: Task<Void, Never>?
  let invalidation = MapInvalidation()
  var warm: WindowStream?, streamKey = "", text = RegionText(), snapshotRevision = -1,
    previousAX: [Object] = []
  var snapshotID = "", snapshotWindow: CGWindowID = 0, layout = Data()
  var previous: WindowState?, map: DisplayMap?, clipboardVersion: Int?
  func close() {
    if let clipboardVersion {
      try? input.dispatch(epoch, snapshot: snapshotID) {
        if NSPasteboard.general.changeCount == clipboardVersion {
          NSPasteboard.general.clearContents()
        }
      }
    }
    input.disarm("closed")
    warm?.close()
    warm = nil
    streamKey = ""
    text = RegionText()
    invalidation.clear()
    sample?.cancel()
    sample = nil
    recorder.close()
    previous = nil
    snapshotID = ""
    snapshotWindow = 0
    map = nil
    folder = nil
    epoch = -1
    clipboardVersion = nil
  }
  func check() throws {
    try input.check(epoch)
    if currentConsoleStatus() == "locked" {
      throw Failure("console locked; unlock the worker and resume")
    }
    guard sessionReady(), AXIsProcessTrusted(), CGPreflightListenEventAccess(),
      CGPreflightScreenCaptureAccess(),
      !IsSecureEventInputEnabled()
    else { throw Failure("GUI locked, secure input, or missing permissions") }
  }
  // Structured calls still honor the password handoff without reading a window tree or image.
  func checkSensitiveFocus() throws {
    guard let front = NSWorkspace.shared.frontmostApplication, let bundle = front.bundleIdentifier
    else { return }
    if [
      "com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.Passwords",
      "com.apple.keychainaccess",
    ].contains(bundle) {
      throw Failure("password handoff")
    }
    let ax = AXUIElementCreateApplication(front.processIdentifier)
    AXUIElementSetMessagingTimeout(ax, 0.10)
    if let focused = nodeAttribute(ax, kAXFocusedUIElementAttribute), secure(focused) {
      throw Failure("password handoff")
    }
  }
  func health() -> Object {
    [
      "protocol": 2, "console": currentConsoleStatus(), "gui": sessionReady(),
      "accessibility": AXIsProcessTrusted(),
      "screen": CGPreflightScreenCaptureAccess(),
      "input": input.enabled && CGPreflightListenEventAccess(),
      "secureInput": IsSecureEventInputEnabled(),
      "desktopBlocker": input.setupBlocker() as Any? ?? NSNull(),
    ]
  }
  func arm(_ p: Object, expected: Int) throws {
    if currentConsoleStatus() == "locked" {
      throw Failure("console locked; unlock the worker and resume")
    }
    guard epoch == -1 else { throw Failure("previous task still armed") }
    guard let path = p["folder"] as? String, let allowed = p["apps"] as? [String] else {
      throw Failure("invalid arm")
    }
    apps = Set(allowed)
    pressSelectors = p["pressSelectors"] as? [[String: String]] ?? []
    operandIDs = p["operandIDs"] as? [String: [String]] ?? [:]
    folder = URL(fileURLWithPath: path, isDirectory: true)
    evidenceOnly = p["evidenceOnly"] as? Bool ?? false
    if evidenceOnly, let quiet = p["quietForMs"] as? Double {
      let events: [CGEventType] = [
        .keyDown, .keyUp, .flagsChanged, .mouseMoved, .leftMouseDown, .rightMouseDown,
        .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel,
      ]
      guard
        events.allSatisfy({
          CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) * 1000 >= quiet
        })
      else { throw input.recoveryPause(quietMs: quiet) }
    }
    epoch = try input.arm(expected: expected)
    do { try check() } catch {
      close()
      throw error
    }
    if !evidenceOnly && p["deferRecording"] as? Bool != true { startRecording() }
  }
  func suspendRecording() {
    guard sample != nil || warm != nil else { return }
    sample?.cancel()
    sample = nil
    warm?.close()
    warm = nil
    streamKey = ""
    recorder.close()
  }
  func startRecording() {
    guard epoch >= 0, folder != nil, !evidenceOnly, sample == nil else { return }
    sample = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        guard !Task.isCancelled, let self else { return }
        do { _ = try await self.capture(save: false) } catch {
          if !Task.isCancelled {
            self.input.disarm(error.localizedDescription, notify: true)
            self.recorder.close()
          }
          return
        }
      }
    }
  }
  func state(application: NSRunningApplication? = nil, selectedWindow: AXUIElement? = nil) throws
    -> WindowState?
  {
    try check()
    guard let app = application ?? NSWorkspace.shared.frontmostApplication,
      let bundle = app.bundleIdentifier
    else { return nil }
    if [
      "com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.Passwords",
      "com.apple.keychainaccess",
    ].contains(bundle) {
      throw Failure("password handoff")
    }
    guard apps.contains(bundle) else { return nil }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.10)
    invalidation.bind(app.processIdentifier, app: ax)
    if let focus = nodeAttribute(ax, kAXFocusedUIElementAttribute), secure(focus) {
      throw Failure("password handoff")
    }
    guard let window = selectedWindow ?? nodeAttribute(ax, kAXFocusedWindowAttribute) else {
      return nil
    }
    invalidation.bindWindow(window)
    let title = label(window, kAXTitleAttribute)
    var nodes: [AXUIElement] = []
    var fields: [Object] = []
    var queue = [window]
    var index = 0
    var truncated = false
    let deadline = milliseconds() + 300
    let names = [
      kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
      kAXIdentifierAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXPositionAttribute,
      kAXSizeAttribute, kAXChildrenAttribute, "AXProtectedContent",
    ]
    while index < queue.count && index < 350 && milliseconds() < deadline {
      let node = queue[index]
      index += 1
      var batch: CFArray?
      guard AXUIElementCopyMultipleAttributeValues(node, names as CFArray, [], &batch) == .success,
        let vals = batch as? [Any], vals.count == names.count
      else {
        truncated = true
        continue
      }
      let role = vals[0] as? String ?? ""
      let subrole = vals[1] as? String ?? ""
      if subrole.lowercased().contains("secure") || role.lowercased().contains("password")
        || vals[10] as? Bool == true
      {
        throw Failure("password handoff")
      }
      let identifier = vals[4] as? String ?? ""
      var item: Object = [
        "id": nodes.count, "role": role, "title": String((vals[2] as? String ?? "").prefix(450)),
        "description": String((vals[3] as? String ?? "").prefix(450)), "identifier": identifier,
        "enabled": vals[5] as? Bool ?? false,
        "focused": vals[6] as? Bool ?? false, "source": "ax",
      ]
      let pos = vals[7] as CFTypeRef
      let sz = vals[8] as CFTypeRef
      var pt = CGPoint.zero
      var size = CGSize.zero
      if CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(sz) == AXValueGetTypeID(),
        AXValueGetValue(unsafeBitCast(pos, to: AXValue.self), .cgPoint, &pt),
        AXValueGetValue(unsafeBitCast(sz, to: AXValue.self), .cgSize, &size)
      {
        item["bounds"] = [pt.x, pt.y, size.width, size.height]
      }
      if ["AXStaticText", "AXHeading", "AXLink", "AXRow", "AXCell"].contains(role)
        || operandIDs[bundle]?.contains(identifier) == true
      {
        item["value"] = label(node, kAXValueAttribute)
      }
      if pressSelectors.contains(where: { selector in
        selector.allSatisfy { item[$0.key] as? String == $0.value }
      }) {
        var actions: CFArray?
        let status = AXUIElementCopyActionNames(node, &actions)
        if status == .success {
          item["supportsPress"] = (actions as? [String] ?? []).contains(kAXPressAction)
        } else if status == .actionUnsupported || status == .noValue {
          item["supportsPress"] = false
        }
      }
      nodes.append(node)
      fields.append(item)
      if let children = vals[9] as? [AXUIElement] {
        let room = 350 - queue.count
        if children.count > room { truncated = true }
        queue.append(contentsOf: children.prefix(room))
      }
    }
    truncated = truncated || index < queue.count
    return WindowState(
      bundle: bundle, title: title, pid: app.processIdentifier, window: window, nodes: nodes,
      fields: fields, truncated: truncated || index >= 350,
      modal: (attribute(window, kAXModalAttribute) as? Bool) == true)
  }
  func frontWindow(_ pid: pid_t) -> CGWindowID? {
    let list =
      CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [Object]
    return eligibleWindows(list ?? [], pid: pid).first?[kCGWindowNumber as String] as? UInt32
  }
  var noteURL: URL? { folder?.deletingLastPathComponent().appendingPathComponent("work/note.txt") }
  func isTaskNote(_ state: WindowState) -> Bool {
    guard state.bundle == "com.apple.TextEdit", let note = noteURL,
      let url = URL(string: label(state.window, kAXDocumentAttribute)), url.isFileURL
    else { return false }
    return url.standardizedFileURL == note.standardizedFileURL
      && note.resolvingSymlinksInPath().path == note.standardizedFileURL.path
  }
  private var capturing = false
  func capture(save: Bool, pixels: Bool = true) async throws -> Object {
    if !save && capturing { return [:] }
    let expectedEpoch = epoch
    while capturing {
      try input.check(expectedEpoch)
      try await Task.sleep(nanoseconds: 10_000_000)
    }
    try input.check(expectedEpoch)
    capturing = true
    defer { capturing = false }
    if save {
      previous = nil
      snapshotID = ""
    }
    let generation = epoch
    let axBegin = milliseconds()
    let displays = displayLayout()
    var result: Object = ["displays": displays, "identity": ["generation": generation]]
    if let front = NSWorkspace.shared.frontmostApplication, let bundle = front.bundleIdentifier,
      apps.contains(bundle)
    {
      result["app"] = bundle
    }
    guard let state = try state(), let folder else {
      if save {
        previous = nil
        snapshotID = ""
      }
      recorder.close()
      warm?.close()
      warm = nil
      if save { try input.observed("", epoch: generation) }
      return result
    }
    let firstAX = milliseconds() - axBegin
    let captureStart = milliseconds()
    guard let id = frontWindow(state.pid) else { return result }
    if save && !pixels {
      let info = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [Object]
      guard let value = info?.first?[kCGWindowBounds as String] as? NSDictionary,
        let bounds = CGRect(dictionaryRepresentation: value)
      else { throw Failure("window geometry unavailable") }
      previous = state
      snapshotID = UUID().uuidString
      snapshotWindow = id
      snapshotRevision = invalidation.revision
      map = DisplayMap(bounds: bounds, pixels: bounds.size)
      layout = try JSONSerialization.data(withJSONObject: displays, options: .sortedKeys)
      result["identity"] = [
        "generation": generation, "revision": snapshotRevision, "pid": state.pid, "window": id,
        "truncated": state.truncated, "modal": state.modal, "observedMs": milliseconds(),
      ]
      result["app"] = state.bundle
      result["title"] = state.title
      result["window"] = id
      result["snapshot"] = snapshotID
      result["elements"] = state.fields
      result["timings"] = ["axMs": firstAX]
      result["frame"] = [
        "x": bounds.minX, "y": bounds.minY, "width": bounds.width, "height": bounds.height,
      ]
      try input.observed(snapshotID, epoch: generation)
      return result
    }
    let content = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: true)
    try Task.checkCancellation()
    guard
      let win = content.windows.first(where: {
        $0.windowID == id && $0.owningApplication?.processID == state.pid
      })
    else { throw Failure("window disappeared") }
    let filter = SCContentFilter(desktopIndependentWindow: win)
    let key =
      "\(generation):\(invalidation.scene):\(state.pid):\(id):\(win.frame):\(filter.pointPixelScale)"
    if warm == nil || streamKey != key {
      warm?.close()
      let gate = input
      let new = WindowStream {
        (try? gate.check(generation)) != nil && !IsSecureEventInputEnabled()
      }
      warm = new
      streamKey = key
      text = RegionText()
      do {
        try await new.start(
          filter,
          CGSize(
            width: win.frame.width * CGFloat(filter.pointPixelScale),
            height: win.frame.height * CGFloat(filter.pointPixelScale)))
      } catch {
        new.close()
        if warm === new { warm = nil }
        try check()
      }
    }
    let currentStream = warm
    let frame: Frame
    var bootstrap = false
    do {
      guard let currentStream else { throw Failure("warm stream unavailable") }
      frame = try await currentStream.frame(consume: save)
    } catch {
      try input.check(generation)
      guard warm === currentStream, let current = try self.state(), current.pid == state.pid,
        CFEqual(current.window, state.window), frontWindow(state.pid) == id
      else {
        if !save { return result }
        throw Failure("capture target changed")
      }
      let cfg = SCStreamConfiguration()
      cfg.width = max(2, Int(win.frame.width * CGFloat(filter.pointPixelScale)))
      cfg.height = max(2, Int(win.frame.height * CGFloat(filter.pointPixelScale)))
      cfg.showsCursor = false
      cfg.ignoreShadowsSingleWindow = true
      let still = try await SCScreenshotManager.captureImage(
        contentFilter: filter, configuration: cfg)
      frame = Frame(
        image: still, changed: CGRect(x: 0, y: 0, width: still.width, height: still.height),
        time: milliseconds())
      bootstrap = true
    }
    result["captureMode"] = bootstrap ? "bootstrap-still" : "warm-stream"
    guard warm === currentStream else { throw Failure("window stream changed") }
    let image = frame.image
    let captureMs = milliseconds() - captureStart
    let axStart = milliseconds()
    try input.check(generation)
    guard let fresh = try self.state(), fresh.pid == state.pid, CFEqual(fresh.window, state.window),
      frontWindow(state.pid) == id, fresh.title == state.title
    else {
      if save { throw Failure("focus changed during capture") }
      return result
    }
    let axMs = firstAX + milliseconds() - axStart
    try Task.checkCancellation()
    try recorder.append(image, folder: folder)
    if !save { return result }
    let ocrStart = milliseconds()
    try text.update(image: image, damage: frame.changed)
    try input.check(generation)
    snapshotRevision = invalidation.revision
    result["ocr"] = text.boxes.prefix(350).map(\.json)
    result["timings"] = ["captureMs": captureMs, "axMs": axMs, "ocrMs": milliseconds() - ocrStart]
    result["identity"] = [
      "pid": state.pid, "window": id, "generation": generation, "revision": snapshotRevision,
      "capturedMs": frame.time,
      "observedMs": milliseconds(),
      "instance": NSWorkspace.shared.frontmostApplication?.launchDate?.timeIntervalSince1970 ?? 0,
      "truncated": fresh.truncated, "modal": fresh.modal,
    ]
    result["zOrder"] =
      (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [Object] ?? []).prefix(32).compactMap { $0[kCGWindowNumber as String] }
    let preview = try overview(image)
    result["nativeSize"] = [image.width, image.height]
    snapshotID = UUID().uuidString
    snapshotWindow = id
    previous = fresh
    layout = try JSONSerialization.data(withJSONObject: displays, options: .sortedKeys)
    map = DisplayMap(
      bounds: win.frame, pixels: CGSize(width: preview.width, height: preview.height))
    let file = folder.appendingPathComponent(snapshotID + ".png")
    guard let data = NSBitmapImageRep(cgImage: preview).representation(using: .png, properties: [:])
    else { throw Failure("encode failed") }
    try data.write(to: file, options: .atomic)
    try input.check(generation)
    var screens: [Object] = []
    if content.displays.count > 1 {
      for display in content.displays where display.frame.intersects(win.frame) {
        let screenFilter = SCContentFilter(display: display, including: [win])
        let screenConfig = SCStreamConfiguration()
        let scale = min(1.0, 960 / max(1, display.frame.width))
        screenConfig.width = max(2, Int(display.frame.width * scale))
        screenConfig.height = max(2, Int(display.frame.height * scale))
        screenConfig.showsCursor = false
        try check()
        let frame = try await SCScreenshotManager.captureImage(
          contentFilter: screenFilter, configuration: screenConfig)
        try input.check(generation)
        guard let current = try self.state(), current.pid == state.pid,
          CFEqual(current.window, state.window),
          frontWindow(state.pid) == id
        else { throw Failure("display target changed") }
        let path = folder.appendingPathComponent(
          snapshotID + "-" + String(display.displayID) + ".png")
        guard
          let bytes = NSBitmapImageRep(cgImage: frame).representation(using: .png, properties: [:])
        else { throw Failure("display encode failed") }
        try bytes.write(to: path, options: .atomic)
        screens.append([
          "id": display.displayID, "image": path.path, "width": frame.width, "height": frame.height,
        ])
      }
    }
    result["screens"] = screens
    try input.observed(snapshotID, epoch: generation)
    result["snapshot"] = snapshotID
    result["image"] = file.path
    result["app"] = fresh.bundle
    result["taskNote"] = isTaskNote(fresh)
    result["title"] = fresh.title
    result["window"] = id
    result["elements"] = fresh.fields
    result["changedElements"] = fresh.fields.enumerated().compactMap { i, f -> Int? in
      i >= previousAX.count || !(previousAX[i] as NSDictionary).isEqual(to: f) ? i : nil
    }
    previousAX = fresh.fields
    let application = AXUIElementCreateApplication(fresh.pid)
    result["windows"] = (attribute(application, kAXWindowsAttribute) as? [AXUIElement] ?? [])
      .prefix(40)
      .map { label($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
    result["frame"] = [
      "x": win.frame.minX, "y": win.frame.minY, "width": win.frame.width,
      "height": win.frame.height,
      "imageWidth": preview.width, "imageHeight": preview.height,
    ]
    return result
  }
  func act(_ p: Object) async throws -> Object {
    guard !evidenceOnly else { throw Failure("evidence-only helper cannot dispatch") }
    try check()
    guard let op = p["op"] as? String, let app = p["app"] as? String, apps.contains(app) else {
      throw Failure("unknown action/app")
    }
    guard let permit = p["permit"] as? Object, let expected = permit["generation"] as? Int,
      expected == epoch,
      let nonce = permit["nonce"] as? String, UUID(uuidString: nonce) != nil
    else { throw Failure("missing or stale dispatch permit") }
    try input.bindAction(nonce, op, epoch: epoch, guiReason: permit["guiReason"] as? String)
    if let until = permit["expires"] as? Double, Date().timeIntervalSince1970 * 1000 >= until {
      throw Failure("expired dispatch permit")
    }
    if op != "fileRename" && op != "tailnetAdd" { startRecording() }
    if ["sendMessage", "prepareMessage"].contains(op) { return try message(op, p) }
    if op == "tailnetAdd" {
      return try await tailnetUI(op, p)
    }
    if op == "fileRename" {
      guard let root = p["directory"] as? String, let from = p["from"] as? String,
        let to = p["to"] as? String,
        [from, to].allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") && !$0.contains("/") })
      else { throw Failure("invalid file rename") }
      let dir = URL(fileURLWithPath: root)
      guard dir.resolvingSymlinksInPath().path == dir.standardizedFileURL.path else {
        throw Failure("file root changed")
      }
      try input.dispatch(epoch, snapshot: snapshotID) {
        guard
          renamex_np(
            dir.appendingPathComponent(from).path, dir.appendingPathComponent(to).path,
            UInt32(RENAME_EXCL)) == 0
        else { throw Failure("exclusive rename failed") }
      }
      return ["requested": to]
    }
    if op == "workspaceList" { return try await workspaces() }
    if op == "browser" { return try browser(p) }
    if op == "openNote" {
      guard app == "com.apple.TextEdit", let url = noteURL,
        let editor = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app),
        url.standardizedFileURL.path == url.resolvingSymlinksInPath().path
      else { throw Failure("invalid task note") }
      try await launch(editor, documents: [url])
      guard let current = try state(), isTaskNote(current) else {
        throw Failure("task note did not gain focus")
      }
      return ["document": url.path]
    }
    if op == "open" {
      if p["presentWindow"] as? Bool == true { return try await present(app) }
      guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app) else {
        throw Failure("application unavailable")
      }
      try await launch(url)
      try check()
      guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == app else {
        throw Failure("focus not verified")
      }
      return ["focused": app]
    }
    guard let s = try state(), let old = previous, let map,
      p["snapshot"] as? String == snapshotID, snapshotRevision == invalidation.revision,
      old.pid == s.pid, s.bundle == app,
      CFEqual(old.window, s.window), s.title == old.title, frontWindow(s.pid) == snapshotWindow,
      try JSONSerialization.data(withJSONObject: displayLayout(), options: .sortedKeys) == layout
    else { throw Failure("stale observation") }
    let info = CGWindowListCopyWindowInfo(.optionIncludingWindow, snapshotWindow) as? [Object]
    guard let bounds = info?.first?[kCGWindowBounds as String] as? NSDictionary,
      CGRect(dictionaryRepresentation: bounds) == map.bounds
    else { throw Failure("window moved or resized") }
    if let title = p["window"] as? String, title != s.title {
      throw Failure("window title changed")
    }
    if op == "finderRename" { return try await renameFile(p, s) }
    if ["draftRead", "draftFocus", "draftFill", "draftSave"].contains(op) {
      return try await draft(op, p, s)
    }
    if op == "focusWindow" {
      let ax = AXUIElementCreateApplication(s.pid)
      let windows = (attribute(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []).filter {
        label($0, kAXTitleAttribute) == p["target"] as? String
      }
      guard windows.count == 1 else { throw Failure("window missing or ambiguous") }
      try check()
      guard
        try input.dispatch(
          epoch, snapshot: snapshotID,
          perform: { AXUIElementPerformAction(windows[0], kAXRaiseAction as CFString) }) == .success
      else {
        throw Failure("raise failed")
      }
      return ["raised": label(windows[0], kAXTitleAttribute)]
    }
    if op == "selectRow" || op == "scrollPage" {
      guard let idx = p["element"] as? Int, old.nodes.indices.contains(idx),
        let node = s.nodes.first(where: { CFEqual($0, old.nodes[idx]) })
      else { throw Failure("stale element") }
      let role = label(node, kAXRoleAttribute)
      try check()
      if op == "selectRow" {
        guard app == "com.apple.finder", role == "AXRow",
          try input.dispatch(
            epoch, snapshot: snapshotID,
            perform: {
              AXUIElementSetAttributeValue(node, kAXSelectedAttribute as CFString, kCFBooleanTrue)
            })
            == .success,
          (attribute(node, kAXSelectedAttribute) as? Bool) == true
        else { throw Failure("selection failed") }
        return ["selected": old.fields[idx]]
      }
      guard role == "AXScrollArea", ["down", "up"].contains(p["direction"] as? String ?? "") else {
        throw Failure("invalid scroll")
      }
      let verb = p["direction"] as? String == "down" ? "AXScrollDownByPage" : "AXScrollUpByPage"
      guard
        try input.dispatch(
          epoch, snapshot: snapshotID, perform: { AXUIElementPerformAction(node, verb as CFString) }
        ) == .success
      else {
        throw Failure("scroll action unavailable")
      }
      return ["scrolled": verb]
    }
    if let conditions = p["requires"] as? [[String: String]] {
      for condition in conditions {
        guard
          s.fields.filter({ f in condition.allSatisfy { f[$0.key] as? String == $0.value } }).count
            == 1
        else { throw Failure("screen no longer matches action") }
      }
    }
    if op == "press" || op == "clickControl" {
      guard let selector = p["selector"] as? [String: String], !selector.isEmpty else {
        throw Failure("missing selector")
      }
      let indices = s.fields.indices.filter { i in
        selector.allSatisfy { s.fields[i][$0.key] as? String == $0.value }
      }
      guard indices.count == 1, old.nodes.contains(where: { CFEqual($0, s.nodes[indices[0]]) })
      else { throw Failure("ambiguous or stale control") }
      try check()
      let node = s.nodes[indices[0]]
      if op == "clickControl" {
        guard s.fields[indices[0]]["supportsPress"] as? Bool == false else {
          throw Failure("AX press capability changed; observe again")
        }
        let pt = try checkHit(node, expectedWindow: s.window)
        guard
          let down = CGEvent(
            mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: pt,
            mouseButton: .left),
          let up = CGEvent(
            mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: pt,
            mouseButton: .left)
        else { throw Failure("click target obscured") }
        try input.post(down, epoch: epoch, release: up)
        try input.post(up, epoch: epoch, released: true)
      } else {
        _ = try checkHit(node, expectedWindow: s.window)
        guard
          try input.dispatch(
            epoch, snapshot: snapshotID,
            perform: { AXUIElementPerformAction(node, kAXPressAction as CFString) }) == .success
        else {
          throw Failure("AX press failed")
        }
      }
      return ["pressed": selector]
    }
    let note = isTaskNote(s)
    guard note || (app == "works.terraform.computer-use" && s.title == "Computer Use Demo") else {
      throw Failure("opaque GUI effect: manual handoff")
    }
    if note && ["type", "shortcut", "saveNote"].contains(op) {
      guard
        let focused = nodeAttribute(
          AXUIElementCreateApplication(s.pid), kAXFocusedUIElementAttribute),
        label(focused, kAXRoleAttribute) == "AXTextArea", !secure(focused)
      else { throw Failure("focus the task document body") }
    }
    func point(_ name: String) throws -> CGPoint {
      guard let xy = p[name] as? [Double], xy.count == 2 else { throw Failure("missing point") }
      let pt = try map.point(x: xy[0], y: xy[1])
      var hit: AXUIElement?
      guard
        AXUIElementCopyElementAtPosition(
          AXUIElementCreateSystemWide(), Float(pt.x), Float(pt.y), &hit) == .success,
        let hit, let window = nodeAttribute(hit, kAXWindowAttribute), CFEqual(window, s.window)
      else { throw Failure("target occluded or moved") }
      if note && label(hit, kAXRoleAttribute) != "AXTextArea" {
        throw Failure("point outside task document body")
      }
      return pt
    }
    func mouse(_ kind: CGEventType, _ pt: CGPoint) throws -> CGEvent {
      guard
        let e = CGEvent(
          mouseEventSource: nil, mouseType: kind, mouseCursorPosition: pt, mouseButton: .left)
      else { throw Failure("mouse event unavailable") }
      return e
    }
    switch op {
    case "move", "click", "drag":
      let start = try point("point")
      let end = op == "drag" ? try point("end") : start
      try input.post(mouse(.mouseMoved, start), epoch: epoch)
      if op != "move" {
        try input.post(
          mouse(.leftMouseDown, start), epoch: epoch, release: mouse(.leftMouseUp, start))
        if op == "drag" { try input.post(mouse(.leftMouseDragged, end), epoch: epoch) }
        try input.post(mouse(.leftMouseUp, end), epoch: epoch, released: true)
      }
    case "scroll":
      let pt = try point("point")
      guard
        let e = CGEvent(
          scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1,
          wheel1: Int32(clamping: p["dy"] as? Int ?? 0), wheel2: 0, wheel3: 0)
      else { throw Failure("scroll unavailable") }
      e.location = pt
      try input.post(e, epoch: epoch)
    case "type", "shortcut", "saveNote":
      let code: CGKeyCode = op == "shortcut" ? 0 : op == "saveNote" ? 1 : 49
      var expectedHash: String?
      if op == "saveNote" {
        guard note,
          let field = nodeAttribute(
            AXUIElementCreateApplication(s.pid), kAXFocusedUIElementAttribute),
          let value = attribute(field, kAXValueAttribute) as? String
        else { throw Failure("document text unavailable") }
        expectedHash = SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }
          .joined()
      }
      guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
        let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
      else { throw Failure("keyboard unavailable") }
      if op == "type" {
        let appAX = AXUIElementCreateApplication(s.pid)
        guard let field = nodeAttribute(appAX, kAXFocusedUIElementAttribute), !secure(field),
          let value = attribute(field, kAXValueAttribute) as? String,
          let selection = attribute(field, kAXSelectedTextRangeAttribute),
          CFGetTypeID(selection) == AXValueGetTypeID(),
          let text = p["text"] as? String, !text.isEmpty, text.count <= 512
        else { throw Failure("editable selection unavailable") }
        var range = CFRange()
        guard AXValueGetValue(unsafeBitCast(selection, to: AXValue.self), .cfRange, &range),
          range.location >= 0, range.length >= 0, range.location + range.length <= value.utf16.count
        else { throw Failure("invalid selection") }
        let expected = (value as NSString).replacingCharacters(
          in: NSRange(location: range.location, length: range.length), with: text)
        let generation = epoch
        for character in text {
          try input.check(generation)
          guard sessionReady(), !IsSecureEventInputEnabled(),
            NSWorkspace.shared.frontmostApplication?.processIdentifier == s.pid,
            let active = nodeAttribute(appAX, kAXFocusedUIElementAttribute), CFEqual(active, field),
            !secure(active)
          else { throw Failure("typing target changed") }
          let chars = Array(String(character).utf16)
          down.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars)
          up.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars)
          try input.post(down, epoch: generation, release: up)
          try input.post(up, epoch: generation, released: true)
          try await Task.sleep(nanoseconds: 3_000_000)
        }
        for _ in 0..<10 {
          try input.check(generation)
          if attribute(field, kAXValueAttribute) as? String == expected {
            return ["charactersVerified": text.count]
          }
          try await Task.sleep(nanoseconds: 50_000_000)
        }
        throw Failure("typed text did not match")
      } else {
        down.flags = .maskCommand
        up.flags = .maskCommand
      }
      try input.post(down, epoch: epoch, release: up)
      try input.post(up, epoch: epoch, released: true)
      if let expectedHash { return ["expectedSHA256": expectedHash] }
    case "clipboard":
      return try input.dispatch(epoch, snapshot: snapshotID) {
        let board = NSPasteboard.general
        board.clearContents()
        guard board.setString(p["text"] as? String ?? "", forType: .string) else {
          throw Failure("clipboard write failed")
        }
        clipboardVersion = board.changeCount
        let text = board.string(forType: .string)
        guard board.changeCount == clipboardVersion else { throw Failure("clipboard changed") }
        return ["roundTrip": text ?? ""]
      }
    default: throw Failure("unsupported native verb")
    }
    return ["dispatched": op]
  }
}
