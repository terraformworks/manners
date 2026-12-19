import Cocoa

extension Desktop {
  // Only claim a complete listing for a named, accessible workspace collection.
  // Generic sidebar text could include repositories, chats and action buttons.
  func workspaces() async throws -> Object {
    guard let start = try state(), start.bundle == "com.conductor.app" else {
      throw Failure("focus Conductor first")
    }
    func collection() throws -> AXUIElement {
      guard let current = try state(), current.pid == start.pid,
        CFEqual(start.window, current.window)
      else { throw Failure("Conductor window changed") }
      let found = current.nodes.filter { node in
        ["AXList", "AXOutline", "AXTable"].contains(label(node, kAXRoleAttribute))
          && [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute].contains {
            label(node, $0).lowercased().contains("workspaces")
          }
      }
      guard found.count == 1 else {
        throw Failure("workspace list unavailable in Accessibility; configure local Conductor MCP")
      }
      return found[0]
    }
    let list = try collection()
    // AXRows exposes the logical rows, including offscreen rows in native tables.
    if let rows = attribute(list, kAXRowsAttribute) as? [AXUIElement], !rows.isEmpty,
      let count = attribute(list, kAXRowCountAttribute) as? NSNumber, rows.count == count.intValue
    {
      let names = rows.map { row in
        [
          label(row, kAXTitleAttribute), label(row, kAXDescriptionAttribute),
          label(row, kAXValueAttribute),
        ]
        .first(where: { !$0.isEmpty }) ?? ""
      }
      if names.allSatisfy({ !$0.isEmpty }) {
        return ["workspaces": names, "source": "AXRows", "complete": true]
      }
    }
    // A virtualized collection may expose only its visible rows. Traverse
    // an identified vertical scrollbar and require its reported bottom.
    var parent: AXUIElement? = list
    var bar: AXUIElement?
    for _ in 0..<3 {
      guard let element = parent else { break }
      if let value = nodeAttribute(element, kAXVerticalScrollBarAttribute) {
        bar = value
        break
      }
      parent = nodeAttribute(element, kAXParentAttribute)
    }
    guard let bar,
      let min = (attribute(bar, kAXMinValueAttribute) as? NSNumber)?.doubleValue,
      let max = (attribute(bar, kAXMaxValueAttribute) as? NSNumber)?.doubleValue, max > min
    else { throw Failure("Accessibility did not expose a verifiable complete workspace list") }
    var names: [String] = []
    var seen = Set<String>()
    for page in 0...100 {
      try check()
      guard CFEqual(try collection(), list) else { throw Failure("workspace collection changed") }
      let desired = min + (max - min) * Double(page) / 100
      guard
        try input.dispatch(
          epoch, snapshot: snapshotID,
          perform: {
            AXUIElementSetAttributeValue(
              bar, kAXValueAttribute as CFString, NSNumber(value: desired))
          })
          == .success
      else {
        throw Failure("workspace scrollbar unavailable")
      }
      try await Task.sleep(nanoseconds: 60_000_000)
      try check()
      let rows =
        (attribute(list, kAXVisibleRowsAttribute) ?? attribute(list, kAXRowsAttribute))
        as? [AXUIElement] ?? []
      let visible = rows.map { row in
        [
          label(row, kAXTitleAttribute), label(row, kAXDescriptionAttribute),
          label(row, kAXValueAttribute),
        ]
        .first(where: { !$0.isEmpty }) ?? ""
      }
      guard !visible.isEmpty, !visible.contains(""),
        page == 0 || visible.contains(where: seen.contains)
      else { throw Failure("workspace rows missing between pages") }
      for name in visible where seen.insert(name).inserted { names.append(name) }
      if let actual = attribute(bar, kAXValueAttribute) as? NSNumber, actual.doubleValue >= max {
        return ["workspaces": names, "source": "AX visible rows", "complete": true]
      }
    }
    throw Failure("workspace scrollbar did not reach the end")
  }
}
