import Cocoa

extension Desktop {
  func checkedKey(_ code: CGKeyCode, _ pid: pid_t, _ generation: Int) throws {
    try check()
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
      let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    else { throw Failure("keyboard target changed") }
    try input.post(down, epoch: generation, release: up)
    try input.post(up, epoch: generation, released: true)
  }
  func renameFile(_ p: Object, _ s: WindowState) async throws -> Object {
    guard s.bundle == "com.apple.finder", let root = p["directory"] as? String,
      let from = p["from"] as? String, let to = p["to"] as? String,
      [from, to].allSatisfy({
        !$0.isEmpty && !$0.hasPrefix(".") && !$0.contains("/") && !$0.contains(":")
      })
    else { throw Failure("invalid Finder rename request") }
    let location = URL(fileURLWithPath: root, isDirectory: true).standardizedFileURL
    func resolved(_ raw: CFTypeRef?) -> URL? {
      guard let url = (raw as? URL) ?? (raw as? String).flatMap(URL.init(string:)), url.isFileURL
      else { return nil }
      return (url as NSURL).filePathURL?.standardizedFileURL
    }
    // Finder icon views on Sequoia expose file-reference URLs on the icons,
    // while AXDocument can be empty even though the window advertises it.
    if let document = resolved(attribute(s.window, kAXDocumentAttribute)),
      document.path != location.path
    {
      throw Failure("Finder folder changed")
    }
    let source = location.appendingPathComponent(from)
    let dest = location.appendingPathComponent(to)
    let targets = s.nodes.filter { resolved(attribute($0, kAXURLAttribute))?.path == source.path }
    guard targets.count == 1, !FileManager.default.fileExists(atPath: dest.path) else {
      throw Failure("Finder target ambiguous or destination exists")
    }
    let node = targets[0]
    let g = epoch
    if attribute(node, kAXSelectedAttribute) as? Bool != true {
      let pt = try checkHit(node, expectedWindow: s.window)
      var settable = DarwinBoolean(false)
      let capability = AXUIElementIsAttributeSettable(
        node, kAXSelectedAttribute as CFString, &settable)
      if capability == .success && settable.boolValue {
        guard
          try input.dispatch(
            g, snapshot: snapshotID,
            perform: {
              AXUIElementSetAttributeValue(node, kAXSelectedAttribute as CFString, kCFBooleanTrue)
            }) == .success
        else { throw Failure("Finder AX selection refused") }
      } else {
        guard capability == .success || capability == .attributeUnsupported else {
          throw Failure("Finder AX selection capability unverified")
        }
        let reason =
          "Finder's bound item does not expose writable AXSelected; select its verified hit target."
        guard
          let down = CGEvent(
            mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: pt,
            mouseButton: .left),
          let up = CGEvent(
            mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: pt,
            mouseButton: .left)
        else { throw Failure("Finder selection unavailable") }
        try input.post(down, epoch: g, release: up, pixelReason: reason)
        try input.post(up, epoch: g, released: true, pixelReason: reason)
      }
      for _ in 0..<12 {
        try input.check(g)
        if attribute(node, kAXSelectedAttribute) as? Bool == true { break }
        try await Task.sleep(nanoseconds: 25_000_000)
      }
    }
    guard attribute(node, kAXSelectedAttribute) as? Bool == true,
      resolved(attribute(node, kAXURLAttribute))?.path == source.path,
      let current = nodeAttribute(AXUIElementCreateApplication(s.pid), kAXFocusedWindowAttribute),
      CFEqual(current, s.window)
    else { throw Failure("Finder selection changed") }
    guard let iconBounds = elementBounds(node) else {
      throw Failure("Finder icon bounds unavailable")
    }
    try checkedKey(36, s.pid, g)
    for _ in 0..<35 {
      try await Task.sleep(nanoseconds: 30_000_000)
      try input.check(g)
      let ax = AXUIElementCreateApplication(s.pid)
      guard let edit = nodeAttribute(ax, kAXFocusedUIElementAttribute),
        label(edit, kAXRoleAttribute) == "AXTextField"
      else { continue }
      let sameWindow =
        nodeAttribute(edit, kAXWindowAttribute).map { CFEqual($0, s.window) } ?? false
      // Sequoia temporarily removes AXFocusedWindow and AXWindow while its
      // inline icon editor is active. Bind that editor to the selected icon.
      let inline =
        label(edit, kAXIdentifierAttribute) == "ShrinkToFit Text Field"
        && elementBounds(edit).map { iconBounds.insetBy(dx: -80, dy: -55).intersects($0) } == true
      guard sameWindow || inline, label(edit, kAXValueAttribute) == from,
        NSWorkspace.shared.frontmostApplication?.processIdentifier == s.pid,
        resolved(attribute(node, kAXURLAttribute))?.path == source.path
      else { continue }
      try input.dispatch(g, snapshot: snapshotID) {
        guard
          AXUIElementSetAttributeValue(edit, kAXValueAttribute as CFString, to as CFString)
            == .success
        else { throw Failure("Finder edit refused") }
      }
      for _ in 0..<10 {
        try input.check(g)
        if label(edit, kAXValueAttribute) == to { break }
        try await Task.sleep(nanoseconds: 25_000_000)
      }
      guard let active = nodeAttribute(ax, kAXFocusedUIElementAttribute), CFEqual(active, edit),
        label(edit, kAXValueAttribute) == to,
        !FileManager.default.fileExists(atPath: dest.path)
      else { throw Failure("Finder edit could not be verified before committing") }
      try checkedKey(36, s.pid, g)
      return ["requested": to]
    }
    throw Failure("Finder rename editor unavailable")
  }

  func draft(_ op: String, _ p: Object, _ s: WindowState) async throws -> Object {
    guard !s.modal, let url = p["url"] as? String, let u = URL(string: url),
      u.scheme == "https" || (u.scheme == "http" && u.host == "127.0.0.1")
    else { throw Failure("unexpected draft surface") }
    let areas = s.nodes.filter { label($0, kAXRoleAttribute) == "AXWebArea" }
    func urlOf(_ n: AXUIElement) -> String? {
      let v = attribute(n, kAXURLAttribute)
      return (v as? URL)?.absoluteString ?? v as? String
    }
    guard areas.count == 1, urlOf(areas[0]) == url else { throw Failure("draft document changed") }
    func one(_ key: String) throws -> AXUIElement {
      guard let id = p[key] as? String, !id.isEmpty else { throw Failure("draft locator missing") }
      let hits = s.nodes.filter {
        label($0, "AXDOMIdentifier") == id || label($0, kAXIdentifierAttribute) == id
          || label($0, kAXDescriptionAttribute) == id
      }
      guard hits.count == 1, !secure(hits[0]) else {
        throw Failure("draft field missing or ambiguous")
      }
      return hits[0]
    }
    let ticket = try one("ticketID")
    let body = try one("bodyID")
    let save = try one("saveID")
    let ticketText = p["ticket"] as? String
    let bodyText = p["body"] as? String
    func fieldsMatch() -> Bool {
      label(ticket, kAXValueAttribute) == ticketText
        && (attribute(body, kAXValueAttribute) as? String) == bodyText
    }
    let gen = epoch
    let ax = AXUIElementCreateApplication(s.pid)
    func focused(_ n: AXUIElement) -> Bool {
      guard let live = nodeAttribute(ax, kAXFocusedUIElementAttribute) else { return false }
      return CFEqual(live, n)
    }
    func ensureFocus(_ n: AXUIElement) async throws {
      if focused(n) { return }
      try input.dispatch(gen, snapshot: snapshotID, target: label(n, "AXDOMIdentifier")) {
        guard
          AXUIElementSetAttributeValue(n, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            == .success
        else { throw Failure("focus refused") }
      }
      for _ in 0..<16 {
        try input.check(gen)
        if focused(n) { return }
        try await Task.sleep(nanoseconds: 25_000_000)
      }
      throw Failure("browser focus not verified")
    }
    func saved() -> Bool {
      guard let status = try? one("statusID"), let expected = p["savedText"] as? String else {
        return false
      }
      var queue = [status]
      var index = 0
      while index < queue.count && index < 16 {
        let node = queue[index]
        index += 1
        if [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute].contains(where: {
          label(node, $0) == expected
        }) {
          return true
        }
        queue.append(contentsOf: attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [])
      }
      return false
    }
    if op == "draftRead" {
      return ["matches": fieldsMatch(), "saved": saved(), "focused": focused(ticket)]
    }
    if op == "draftFocus" {
      try await ensureFocus(ticket)
    } else if op == "draftFill" {
      for (n, v) in [(ticket, ticketText), (body, bodyText)] {
        guard let v, ["AXTextArea", "AXTextField"].contains(label(n, kAXRoleAttribute)) else {
          throw Failure("invalid draft target")
        }
        if (attribute(n, kAXValueAttribute) as? String) == v { continue }
        try await ensureFocus(n)
        try input.dispatch(gen, snapshot: snapshotID, target: label(n, "AXDOMIdentifier")) {
          guard NSWorkspace.shared.frontmostApplication?.processIdentifier == s.pid, focused(n),
            AXUIElementSetAttributeValue(n, kAXValueAttribute as CFString, v as CFString)
              == .success
          else { throw Failure("draft edit refused") }
        }
        for _ in 0..<16 {
          try input.check(gen)
          if (attribute(n, kAXValueAttribute) as? String) == v { break }
          try await Task.sleep(nanoseconds: 25_000_000)
        }
        guard (attribute(n, kAXValueAttribute) as? String) == v else {
          throw Failure("browser field read-back differed")
        }
      }
    } else if op == "draftSave" {
      guard !saved(), fieldsMatch(), label(save, kAXRoleAttribute) == "AXButton",
        let expected = p["saveLabel"] as? String,
        [label(save, kAXTitleAttribute), label(save, kAXDescriptionAttribute)].contains(expected)
      else { throw Failure("draft save target changed") }
      try input.dispatch(epoch, snapshot: snapshotID) {
        guard AXUIElementPerformAction(save, kAXPressAction as CFString) == .success else {
          throw Failure("draft save unconfirmed")
        }
      }
    } else {
      throw Failure("unknown draft verb")
    }
    return [
      "matches": fieldsMatch(), "focused": focused(ticket),
    ]
  }
}
