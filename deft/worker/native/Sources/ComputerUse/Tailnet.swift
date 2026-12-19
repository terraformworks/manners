import Cocoa

extension Desktop {
  /// A small fixed vocabulary for the signed Tailscale GUI. No keystrokes,
  /// arbitrary menu titles, password fields or sign-out action are accepted.
  func tailnetUI(_ op: String, _ p: Object) async throws -> Object {
    let bundle = "io.tailscale.ipn.macsys"
    guard p["app"] as? String == bundle, apps.contains(bundle) else {
      throw Failure("unapproved network client")
    }
    try check()
    if NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty {
      guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else {
        throw Failure("Tailscale is unavailable")
      }
      try await launch(url)
    }
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first
    else { throw Failure("Tailscale unavailable") }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    let g = epoch
    AXUIElementSetMessagingTimeout(ax, 0.15)
    func children(_ n: AXUIElement) -> [AXUIElement] {
      attribute(n, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }
    func all(_ root: AXUIElement) throws -> [AXUIElement] {
      var list = [root]
      var i = 0
      while i < list.count {
        try input.check(g)
        if list.count > 450 { throw Failure("incomplete network controls") }
        let n = list[i]
        i += 1
        if secure(n) { throw Failure("password handoff") }
        list.append(contentsOf: children(n))
      }
      return list
    }
    func norm(_ s: String) -> String {
      s.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(
        of: "...", with: ""
      ).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    func names(_ n: AXUIElement) -> [String] {
      [label(n, kAXTitleAttribute), label(n, kAXDescriptionAttribute)].map(norm)
    }
    func press(_ n: AXUIElement, _ action: String = kAXPressAction) throws {
      try check()
      guard !app.isTerminated, attribute(n, kAXEnabledAttribute) as? Bool != false else {
        throw Failure("network control disabled")
      }
      try input.dispatch(g, snapshot: snapshotID, target: op) {
        guard AXUIElementPerformAction(n, action as CFString) == .success else {
          throw Failure("network control refused action")
        }
      }
    }
    func chooser(_ title: [String]) async throws -> AXUIElement {
      guard let bar = nodeAttribute(ax, kAXExtrasMenuBarAttribute) else {
        throw Failure("Tailscale menu bar is unavailable")
      }
      let items = children(bar).filter { label($0, kAXRoleAttribute) == "AXMenuBarItem" }
      guard items.count == 1 else { throw Failure("Tailscale status item is ambiguous") }
      if !children(items[0]).contains(where: { label($0, kAXRoleAttribute) == "AXMenu" }) {
        try press(items[0])
      }
      for round in 0..<20 {
        try await Task.sleep(nanoseconds: 80_000_000)
        let nodes = try all(items[0])
        let menu = nodes.filter { label($0, kAXRoleAttribute) == "AXMenuItem" }
        let hits = menu.filter { n in names(n).contains(where: title.contains) }
        if hits.count == 1 { return hits[0] }
        if hits.count > 1 { throw Failure("ambiguous Tailscale menu item") }
        if round == 5 {
          let parents = menu.filter { n in
            names(n).contains(where: {
              ["accounts", "account", "switch account", norm(p["from"] as? String ?? "")].filter {
                !$0.isEmpty
              }.contains($0)
            })
          }
          if parents.count == 1 { try press(parents[0], kAXShowMenuAction) }
        }
      }
      throw Failure("expected Tailscale menu item was not exposed")
    }
    let item = try await chooser([
      "add account", "add another account", "log in to another account",
      "log in to a different account",
    ])
    try press(item)
    return ["loginRequested": true]
  }
}
