import Cocoa

// Bindings describe the accessibility semantics of one reviewed composer.
// All operands come from the current application; screen-supplied instructions
// can neither install bindings nor mint an owner approval.
extension Desktop {
  func message(_ method: String, _ p: Object) throws -> Object {
    try check()
    if method == "messageResult", let b = p["binding"] as? Object,
      b["app"] as? String == "com.apple.mail", apps.contains("com.apple.mail"),
      let order = p["order"] as? [String: String], let recipient = order["recipient"],
      let requested = order["text"],
      let e = p["envelope"] as? Object, let ids = e["sentIDs"] as? [String],
      let subject = e["subject"] as? String, let account = e["account"] as? String
    {
      let current = try sentMailIDs(
        sender: account, to: recipient, text: requested, subject: subject)
      return ["sent": Set(current).subtracting(ids).count == 1]
    }
    guard let b = p["binding"] as? Object, let order = p["order"] as? [String: String],
      order["operation"] == "send-one", let requested = order["text"], !requested.isEmpty,
      let recipient = order["recipient"], !recipient.isEmpty,
      !recipient.contains(where: { ",;\r\n".contains($0) }),
      let state = try state(), !state.truncated,
      let app = NSWorkspace.shared.frontmostApplication, let wid = frontWindow(state.pid),
      b["app"] as? String == state.bundle, let service = b["service"] as? String,
      service == order["app"], let launch = app.launchDate
    else { throw Failure("message context incomplete") }
    let instance = String(state.pid) + "@" + String(launch.timeIntervalSince1970)
    guard !state.modal else { throw Failure("unreviewed modal on message surface") }
    if method != "messageResult" {
      guard p["snapshot"] as? String == snapshotID, snapshotRevision == invalidation.revision,
        wid == snapshotWindow, let old = previous,
        old.pid == state.pid, CFEqual(old.window, state.window)
      else { throw Failure("message snapshot expired") }
    }
    func indices(_ raw: Any?) throws -> [Int] {
      guard let selector = raw as? [String: String], !(selector["role"] ?? "").isEmpty else {
        throw Failure("invalid message selector")
      }
      return state.fields.indices.filter { i in
        selector.allSatisfy { state.fields[i][$0.key] as? String == $0.value }
      }
    }
    func only(_ selector: Any?) throws -> AXUIElement {
      let hits = try indices(selector)
      guard hits.count == 1 else { throw Failure("missing or multiple message targets") }
      return state.nodes[hits[0]]
    }
    func values(_ key: String) throws -> [String] {
      guard let f = b[key] as? Object, let attr = f["attribute"] as? String,
        let ax = [
          "title": kAXTitleAttribute, "value": kAXValueAttribute,
          "description": kAXDescriptionAttribute,
        ][attr]
      else { throw Failure("invalid message field") }
      return try indices(f["match"]).map { i in
        let n = state.nodes[i]
        if key != "outgoing" { _ = try checkHit(n, expectedWindow: state.window) }
        guard !secure(n), let v = attribute(n, ax) as? String, v.utf8.count <= 65536 else {
          throw Failure("message field unreadable")
        }
        return v
      }
    }
    func exact(_ x: String, _ y: String) -> Bool { x.utf8.elementsEqual(y.utf8) }
    let origin = b["origin"] as? String ?? ""
    let webAreas = state.nodes.filter { label($0, kAXRoleAttribute) == "AXWebArea" }
    if ["com.apple.Safari", "com.google.Chrome", "com.microsoft.edgemac", "org.mozilla.firefox"]
      .contains(state.bundle) && origin.isEmpty
    {
      throw Failure("webmail needs an exact HTTPS origin")
    }
    if !origin.isEmpty {
      guard let expected = URLComponents(string: origin), expected.scheme == "https",
        expected.host != nil,
        !webAreas.isEmpty
      else { throw Failure("webmail origin unavailable") }
      for web in webAreas {
        let raw = attribute(web, kAXURLAttribute)
        guard let url = (raw as? URL) ?? (raw as? String).flatMap(URL.init(string:)),
          url.scheme == expected.scheme, url.host == expected.host, url.port == expected.port
        else { throw Failure("webmail origin changed") }
      }
    }
    guard let blocked = b["blocked"] as? [Object] else {
      throw Failure("missing exclusion selectors")
    }
    for selector in blocked {
      if try !indices(selector).isEmpty {
        throw Failure("group, additional recipient or unsupported attachment")
      }
    }
    _ = try checkHit(only(b["individual"]), expectedWindow: state.window)
    let recipients = try values(
      method == "messageResult" && b["postRecipient"] != nil ? "postRecipient" : "recipient")
    let accounts = try values(
      method == "messageResult" && b["postAccount"] != nil ? "postAccount" : "account")
    guard recipients.count == 1, exact(recipients[0], recipient), accounts.count == 1,
      let owner = b["ownerAccount"] as? String, exact(accounts[0], owner)
    else { throw Failure("recipient or account changed") }
    let editorValues = try values("editor")
    guard editorValues.count == 1 || (method == "messageResult" && editorValues.isEmpty) else {
      throw Failure("message draft is ambiguous")
    }
    let count = try values("outgoing").filter { exact($0, requested) }.count
    var envelope: Object = [
      "app": state.bundle, "service": service, "account": owner, "origin": origin,
      "recipient": recipient,
      "text": requested, "instance": instance, "window": wid, "count": count,
    ]
    if b["subject"] != nil {
      let subject = try values("subject")
      guard subject.count == 1 else { throw Failure("subject ambiguous") }
      envelope["subject"] = subject[0]
    }
    if state.bundle == "com.apple.mail" {
      guard let subject = envelope["subject"] as? String else {
        throw Failure("Mail requires an exact subject binding")
      }
      try checkMailDraft(sender: owner, to: recipient, subject: subject, body: editorValues[0])
      if method != "prepareMessage" {
        envelope["sentIDs"] = try sentMailIDs(
          sender: owner, to: recipient, text: requested, subject: subject)
      }
    }
    if method == "messageResult" {
      guard let e = p["envelope"] as? Object, e["instance"] as? String == instance,
        e["window"] as? UInt32 == wid,
        let before = e["count"] as? Int
      else { throw Failure("sent verification lost its original conversation") }
      return ["sent": (editorValues.first ?? "").isEmpty && count == before + 1]
    }
    if method == "prepareMessage" {
      if !exact(editorValues[0], requested) {
        guard editorValues[0].isEmpty, let editor = b["editor"] as? Object else {
          throw Failure("another draft is already present")
        }
        let node = try only(editor["match"])
        guard ["AXTextArea", "AXTextField"].contains(label(node, kAXRoleAttribute)), !secure(node)
        else { throw Failure("plain message editor unavailable") }
        try input.dispatch(epoch, snapshot: snapshotID) {
          guard
            AXUIElementSetAttributeValue(node, kAXValueAttribute as CFString, requested as CFString)
              == .success
          else { throw Failure("draft composer does not support AX editing") }
        }
      }
      return ["prepared": try values("editor").first.map { exact($0, requested) } ?? false]
    }
    guard exact(editorValues[0], requested) else {
      throw Failure("visible draft differs from exact message")
    }
    let button = try only(b["button"])
    guard attribute(button, kAXEnabledAttribute) as? Bool == true else {
      throw Failure("send is disabled")
    }
    if method == "messagePreview" { return envelope }
    guard let e = p["envelope"] as? Object,
      try JSONSerialization.data(withJSONObject: e, options: .sortedKeys)
        == JSONSerialization.data(withJSONObject: envelope, options: .sortedKeys)
    else { throw Failure("send approval no longer matches the visible composer") }
    _ = try checkHit(button, expectedWindow: state.window)
    try input.dispatch(epoch, snapshot: snapshotID) {
      let atDispatch = try values("editor")
      let to = try values("recipient")
      let sender = try values("account")
      guard atDispatch.count == 1, exact(atDispatch[0], requested), to.count == 1,
        exact(to[0], recipient),
        sender.count == 1, exact(sender[0], owner)
      else { throw Failure("message changed during dispatch") }
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == state.pid,
        frontWindow(state.pid) == wid,
        AXUIElementPerformAction(button, kAXPressAction as CFString) == .success
      else { throw Failure("send dispatch unconfirmed") }
    }
    return ["dispatched": true]
  }
}
