// Track T, 14 Dec 2026. Read-only macOS Accessibility scene extractor for layout.mjs.
// Track AI, 14 Dec 2026: hint-redacted elements are never descended into; AXTitle and AXDescription are both
// checked for secret hints on every role after removing zero-width format characters; truncation is exact.
// It only copies attribute values. It never performs actions, sets attributes, posts events,
// launches apps or touches the network, and it never reads text values. Build:
//   swiftc -O mac/Scene.swift -o /path/to/Scene
// Usage: Scene [--pid N] [--max-nodes 1..256] [--max-depth 1..12] [--surface S] | Scene --self-test
import AppKit
import ApplicationServices
import CryptoKit
import Foundation

enum SceneError: Error {
  case usage(String)
  case refused(String, Int32)
}

// MARK: canonical JSON (sorted keys by code point, compact; matches Python json.dumps(sort_keys=True,
// separators=(',', ':'), ensure_ascii=False) for the ints, bools and strings emitted here)

indirect enum J {
  case s(String), i(Int), b(Bool), a([J]), o([String: J])
}

func quote(_ s: String) -> String {
  var out = "\""
  for u in s.unicodeScalars {
    switch u {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\n": out += "\\n"
    case "\r": out += "\\r"
    case "\t": out += "\\t"
    case "\u{08}": out += "\\b"
    case "\u{0C}": out += "\\f"
    default:
      if u.value < 0x20 { out += String(format: "\\u%04x", u.value) } else { out.unicodeScalars.append(u) }
    }
  }
  return out + "\""
}

func encode(_ j: J) -> String {
  switch j {
  case .s(let s): return quote(s)
  case .i(let n): return String(n)
  case .b(let b): return b ? "true" : "false"
  case .a(let xs): return "[" + xs.map(encode).joined(separator: ",") + "]"
  case .o(let d):
    let keys = d.keys.sorted { $0.unicodeScalars.lexicographicallyPrecedes($1.unicodeScalars) }
    return "{" + keys.map { quote($0) + ":" + encode(d[$0]!) }.joined(separator: ",") + "}"
  }
}

func sha256Hex(_ s: String) -> String {
  SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
}

// MARK: text hygiene

let lineSeparators: Set<UInt32> = [0x2028, 0x2029, 0x0085]

func isUnsafeScalar(_ u: Unicode.Scalar) -> Bool {
  let category = u.properties.generalCategory
  // Cc control, Cf format (bidi overrides, isolates, zero-width, BOM), Zl/Zp separators.
  return category == .control || category == .format || category == .lineSeparator ||
    category == .paragraphSeparator || lineSeparators.contains(u.value)
}

/// Structural label only: control/bidi stripped, whitespace collapsed, at most 120 scalars.
func cleanLabel(_ raw: String?) -> String {
  guard let raw = raw else { return "" }
  var scalars = String.UnicodeScalarView()
  for u in raw.unicodeScalars { scalars.append(isUnsafeScalar(u) ? " " : u) }
  let collapsed = String(scalars).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
  let limited = String(String.UnicodeScalarView(collapsed.unicodeScalars.prefix(120)))
  return limited.trimmingCharacters(in: .whitespaces)
}

func safeName(_ raw: String) -> String {
  var out = ""
  for u in raw.unicodeScalars.prefix(96) {
    let ok = (u.value >= 0x30 && u.value <= 0x39) || (u.value >= 0x41 && u.value <= 0x5A) ||
      (u.value >= 0x61 && u.value <= 0x7A) || u == "." || u == "_" || u == "-"
    out.unicodeScalars.append(ok ? u : "-")
  }
  return out.isEmpty ? "app" : out
}

func matches(_ s: String, _ pattern: String) -> Bool {
  s.range(of: pattern, options: .regularExpression) == s.startIndex..<s.endIndex
}

// MARK: classification (shared by live capture and the offline self-test)

struct Probe {
  let text: (String) -> String?
  let flag: (String) -> Bool?
  let frame: () -> [Double]?
}

struct Node {
  let role: String
  let label: String
  let rect: [Int]
  let visible: Bool
  let enabled: Bool
  let protected: Bool
  let secureByStructure: Bool
}

let roleNames: [String: String] = [
  "AXButton": "button", "AXMenuItem": "menuitem", "AXMenuBarItem": "menuitem", "AXMenuButton": "button",
  "AXPopUpButton": "popup", "AXCheckBox": "checkbox", "AXRadioButton": "radio", "AXSlider": "slider",
  "AXTextField": "textbox", "AXTextArea": "textbox", "AXSearchField": "searchbox", "AXComboBox": "combobox",
  "AXLink": "link", "AXStaticText": "text", "AXImage": "image", "AXWindow": "window", "AXSheet": "sheet",
  "AXDialog": "dialog", "AXGroup": "group", "AXToolbar": "toolbar", "AXMenuBar": "menubar", "AXMenu": "menu",
  "AXTabGroup": "tablist", "AXScrollArea": "scrollarea", "AXScrollBar": "scrollbar", "AXTable": "table",
  "AXOutline": "outline", "AXRow": "row", "AXCell": "cell", "AXColumn": "column", "AXList": "list",
  "AXSplitGroup": "splitgroup", "AXSplitter": "splitter", "AXDisclosureTriangle": "disclosure",
  "AXIncrementor": "stepper", "AXProgressIndicator": "progress", "AXBrowser": "browser",
]
let secretHint = try! NSRegularExpression(
  pattern: #"pass(?:word|code|phrase|key)|passwd|secret|confidential|credential|private[ _-]?key|api[ _-]?key|bearer|cookie|\bpin\b|token|\botp\b|\b2fa\b|\bmfa\b|security[ _-]?code|\bcvv\b|\bssn\b"#,
  options: [.caseInsensitive])

/// Removes format scalars (zero-width, bidi, BOM) without inserting spaces, so "pass\u{200B}word"
/// is checked as "password". Used only for hint detection, never for emitted labels.
func hintText(_ s: String) -> String {
  var scalars = String.UnicodeScalarView()
  for u in s.unicodeScalars where u.properties.generalCategory != .format { scalars.append(u) }
  return String(scalars)
}

func hasHint(_ s: String) -> Bool {
  let text = hintText(s)
  return secretHint.firstMatch(in: text, options: [], range: NSRange(text.startIndex..., in: text)) != nil
}

func mapRole(_ role: String) -> String {
  if let name = roleNames[role] { return name }
  let bare = role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
  let clean = safeName(bare).lowercased()
  return role.isEmpty ? "unknown" : "ax:" + String(clean.prefix(48))
}

func geometry(_ frame: [Double]?) -> (rect: [Int], visible: Bool) {
  guard let f = frame, f.count == 4, f.allSatisfy({ $0.isFinite }) else { return ([0, 0, 0, 0], false) }
  let clamp = { (v: Double) -> Int in Int(max(-10_000_000, min(10_000_000, v.rounded()))) }
  let rect = [clamp(f[0]), clamp(f[1]), max(0, clamp(f[2])), max(0, clamp(f[3]))]
  return (rect, rect[2] > 0 && rect[3] > 0)
}

/// Reads role, subrole and identifier first. A structurally secure element is emitted without reading its
/// title or description. Every other element has both AXTitle and AXDescription checked for secret hints,
/// whatever its role, and is redacted on a match. AXValue is never requested for any element.
func classifyProbe(_ p: Probe) -> Node {
  let role = p.text("AXRole") ?? ""
  let subrole = p.text("AXSubrole") ?? ""
  let identifier = p.text("AXIdentifier") ?? ""
  let geo = geometry(p.frame())
  let visible = geo.visible && p.flag("AXHidden") != true
  if role == "AXSecureTextField" || subrole.range(of: "secure", options: .caseInsensitive) != nil ||
      hasHint(role) || hasHint(subrole) || hasHint(identifier) {
    return Node(role: "secure", label: "", rect: geo.rect, visible: visible, enabled: false, protected: true,
                secureByStructure: true)
  }
  let title = p.text("AXTitle")
  let description = p.text("AXDescription")
  // A neutral title must not shadow a secret description, and non-text roles can show secrets too.
  if hasHint(title ?? "") || hasHint(description ?? "") {
    return Node(role: "secure", label: "", rect: geo.rect, visible: visible, enabled: false, protected: true,
                secureByStructure: false)
  }
  let label = cleanLabel((title?.isEmpty == false) ? title : description)
  if hasHint(label) {
    return Node(role: "secure", label: "", rect: geo.rect, visible: visible, enabled: false, protected: true,
                secureByStructure: false)
  }
  return Node(role: mapRole(role), label: label, rect: geo.rect, visible: visible,
              enabled: p.flag("AXEnabled") ?? false, protected: false, secureByStructure: false)
}

// MARK: bounded, cycle-safe walk

struct Walk<N> {
  let probe: (N) -> Probe
  let children: (N, Int) -> (items: [N], more: Bool)
  let same: (N, N) -> Bool
}

struct Captured {
  var nodes: [(node: Node, path: String)] = []
  var truncated = false
}

func walk<N>(_ roots: [N], _ tree: Walk<N>, maxNodes: Int, maxDepth: Int, deadline: Date) -> Captured {
  var result = Captured()
  var seen: [N] = []
  func visit(_ element: N, depth: Int, path: String) {
    if result.nodes.count >= maxNodes || Date() > deadline { result.truncated = true; return }
    if seen.contains(where: { tree.same($0, element) }) { return }
    seen.append(element)
    let node = classifyProbe(tree.probe(element))
    result.nodes.append((node, path))
    if node.protected { return }  // Never descend into secure or secret-hinted elements.
    // With no node or depth budget left, ask only whether children exist: truncated means an element was
    // actually left unvisited, so an exact fit on a leaf is not reported as truncated.
    let budget = maxNodes - result.nodes.count
    let kids = tree.children(element, depth < maxDepth && budget > 0 ? budget : 0)
    if kids.more { result.truncated = true }
    if depth >= maxDepth || budget <= 0 { return }
    for (index, kid) in kids.items.enumerated() { visit(kid, depth: depth + 1, path: path + "/" + String(index)) }
  }
  for (index, root) in roots.enumerated() { visit(root, depth: 1, path: String(index)) }
  return result
}

// MARK: live Accessibility reads (copy only)

func axCopy(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
  return value
}

func axProbe(_ element: AXUIElement) -> Probe {
  Probe(
    text: { attribute in axCopy(element, attribute) as? String },
    flag: { attribute in
      guard let value = axCopy(element, attribute), CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
      return CFBooleanGetValue((value as! CFBoolean))
    },
    frame: {
      guard let p = axCopy(element, "AXPosition"), CFGetTypeID(p) == AXValueGetTypeID(),
            let s = axCopy(element, "AXSize"), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
      var point = CGPoint.zero, size = CGSize.zero
      guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
      return [Double(point.x), Double(point.y), Double(size.width), Double(size.height)]
    })
}

func axChildren(_ element: AXUIElement, _ limit: Int) -> (items: [AXUIElement], more: Bool) {
  var count: CFIndex = 0
  guard AXUIElementGetAttributeValueCount(element, "AXChildren" as CFString, &count) == .success, count > 0 else {
    return ([], false)
  }
  guard limit > 0 else { return ([], true) }
  var values: CFArray?
  let wanted = min(count, CFIndex(limit))
  guard AXUIElementCopyAttributeValues(element, "AXChildren" as CFString, 0, wanted, &values) == .success,
        let array = values, let items = array as? [AXUIElement] else { return ([], true) }
  return (items, count > wanted)
}

typealias SecureInputCheck = @convention(c) () -> UInt8

/// Resolved once per process. The one handle that provides the symbol stays open for the process lifetime
/// (closing it would invalidate the function pointer); every other handle is closed immediately.
let secureInputCheck: SecureInputCheck? = {
  let paths = ["/System/Library/Frameworks/Carbon.framework/Frameworks/HIToolbox.framework/HIToolbox",
               "/System/Library/Frameworks/Carbon.framework/Carbon"]
  for path in paths {
    guard let handle = dlopen(path, RTLD_LAZY | RTLD_LOCAL) else { continue }
    if let symbol = dlsym(handle, "IsSecureEventInputEnabled") {
      return unsafeBitCast(symbol, to: SecureInputCheck.self)
    }
    dlclose(handle)
  }
  return nil
}()

func secureInputEnabled() -> Bool? {
  guard let check = secureInputCheck else { return nil }
  return check() != 0
}

/// Credential, login and password-manager processes are never read, even when named with --pid.
let protectedBundlePrefixes = ["com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.LocalAuthentication",
                               "com.apple.keychainaccess", "com.apple.Passwords", "com.apple.coreautha",
                               "com.1password", "com.agilebits", "com.bitwarden", "com.lastpass", "com.dashlane",
                               "com.keepassxc", "in.sinew.Enpass"]

func isProtectedApp(_ app: NSRunningApplication) -> Bool {
  guard let bundle = app.bundleIdentifier?.lowercased() else { return false }
  return protectedBundlePrefixes.contains { bundle == $0.lowercased() || bundle.hasPrefix($0.lowercased() + ".") }
}

// MARK: output

func controlJSON(_ node: Node, path: String, salt: Data, pid: Int, surface: String) -> J {
  var material = salt
  material.append(Data("\(pid)|\(path)".utf8))
  let id = "ax_" + String(SHA256.hash(data: material).map { String(format: "%02x", $0) }.joined().prefix(16))
  return .o(["id": .s(id), "role": .s(node.role), "label": .s(node.label), "rect": .a(node.rect.map { .i($0) }),
             "surface": .s(surface), "visible": .b(node.visible), "enabled": .b(node.enabled),
             "protected": .b(node.protected)])
}

func envelope(_ captured: Captured, salt: Data, surface: String, app: String, pid: Int, trusted: Bool,
              extra: [String: J] = [:]) -> String {
  var body: [String: J] = [
    "version": .i(1), "generation": .i(1), "frame": .i(1), "surface": .s(surface), "app": .s(app), "pid": .i(pid),
    "trusted": .b(trusted), "secureInput": .b(false), "controlCount": .i(captured.nodes.count),
    "truncated": .b(captured.truncated),
    "controls": .a(captured.nodes.map { controlJSON($0.node, path: $0.path, salt: salt, pid: pid, surface: surface) }),
  ]
  for (key, value) in extra { body[key] = value }
  body["sha256"] = .s(sha256Hex(encode(.o(body))))
  return encode(.o(body)) + "\n"
}

// MARK: offline self-test on synthetic nodes

final class Synthetic {
  let attributes: [String: Any]
  var kids: [Synthetic] = []
  init(_ attributes: [String: Any]) { self.attributes = attributes }
}

func selfTest() throws -> String {
  var reads: [(ObjectIdentifier, String)] = []
  func node(_ a: [String: Any]) -> Synthetic { Synthetic(a) }
  let frame = { (x: Double, y: Double, w: Double, h: Double) -> [Double] in [x, y, w, h] }
  let window = node(["AXRole": "AXWindow", "AXTitle": "Synthetic window", "frame": frame(0, 0, 800, 600), "AXEnabled": true])
  let secure = node(["AXRole": "AXSecureTextField", "AXTitle": "Password SELFTEST-SECRET-T",
                     "AXDescription": "SELFTEST-SECRET-D", "AXValue": "hunter2-SELFTEST-SECRET",
                     "frame": frame(20, 60, 200, 24), "AXEnabled": true])
  let subroleSecure = node(["AXRole": "AXTextField", "AXSubrole": "AXSecureTextField", "AXTitle": "Card SELFTEST-SECRET-T2",
                            "AXValue": "SELFTEST-SECRET-V2", "frame": frame(20, 90, 200, 24), "AXEnabled": true])
  let identified = node(["AXRole": "AXTextField", "AXIdentifier": "login-password", "AXTitle": "SELFTEST-SECRET-T3",
                         "AXValue": "SELFTEST-SECRET-V3", "frame": frame(20, 120, 200, 24), "AXEnabled": true])
  let search = node(["AXRole": "AXTextField", "AXTitle": "Search", "AXValue": "typed SELFTEST-SECRET-V4",
                     "frame": frame(20, 150, 200, 24), "AXEnabled": true])
  let hinted = node(["AXRole": "AXTextField", "AXDescription": "Password", "AXValue": "SELFTEST-SECRET-V5",
                     "frame": frame(20, 180, 200, 24), "AXEnabled": true])
  let notes = node(["AXRole": "AXTextArea", "AXDescription": "Notes", "AXValue": "SELFTEST-SECRET-V6",
                    "frame": frame(20, 210, 300, 80), "AXEnabled": true])
  let combo = node(["AXRole": "AXComboBox", "AXTitle": "Account token", "AXValue": "SELFTEST-SECRET-V7",
                    "frame": frame(20, 300, 200, 24), "AXEnabled": true])
  let staticText = node(["AXRole": "AXStaticText", "AXValue": "SELFTEST-SECRET-V8", "frame": frame(20, 330, 200, 18)])
  let save = node(["AXRole": "AXButton", "AXTitle": "Save\u{202E}exe.txt\u{0007}\u{200B} now", "frame": frame(600, 540, 80, 24),
                   "AXEnabled": true])
  let long = node(["AXRole": "AXButton", "AXTitle": String(repeating: "A", count: 300), "frame": frame(500, 540, 80, 24),
                   "AXEnabled": true])
  let hidden = node(["AXRole": "AXCheckBox", "AXTitle": "Remember me", "AXHidden": true, "frame": frame(20, 360, 120, 20),
                     "AXEnabled": true])
  let negative = node(["AXRole": "AXButton", "AXTitle": "Collapsed", "frame": frame(-40, 10, -5, 24), "AXEnabled": false])
  let unknown = node(["AXRole": "AXWeirdWidget\u{202E}", "AXTitle": "Odd", "frame": frame(10, 10, 10, 10)])
  // A neutral title must not hide a secret description; zero-width splits and non-text roles are redacted too.
  let shadowed = node(["AXRole": "AXTextField", "AXTitle": "Value", "AXDescription": "Account password",
                       "AXValue": "SELFTEST-SECRET-V9", "frame": frame(20, 390, 200, 24), "AXEnabled": true])
  let zeroWidth = node(["AXRole": "AXButton", "AXTitle": "Show pass\u{200B}word SELFTEST-SECRET-ZW",
                        "frame": frame(20, 420, 200, 24), "AXEnabled": true])
  let otp = node(["AXRole": "AXButton", "AXTitle": "Copy OTP 842910", "frame": frame(20, 450, 200, 24), "AXEnabled": true])
  let group = node(["AXRole": "AXGroup", "AXDescription": "Nested group", "frame": frame(400, 60, 300, 200)])
  let nested = node(["AXRole": "AXButton", "AXTitle": "Nested", "frame": frame(410, 70, 60, 24), "AXEnabled": true])
  group.kids = [nested, window]  // Cycle back to the window.
  window.kids = [secure, subroleSecure, identified, search, hinted, notes, combo, staticText, save, long, hidden, negative,
                 unknown, shadowed, zeroWidth, otp, group]
  secure.kids = [node(["AXRole": "AXStaticText", "AXTitle": "SELFTEST-SECRET-CHILD", "frame": frame(0, 0, 1, 1)])]
  // A hint-redacted (not structurally secure) field must not be descended into either.
  hinted.kids = [node(["AXRole": "AXStaticText", "AXTitle": "SELFTEST-SECRET-HINT-CHILD", "frame": frame(0, 0, 1, 1)])]

  let tree = Walk<Synthetic>(
    probe: { element in
      Probe(
        text: { attribute in reads.append((ObjectIdentifier(element), attribute)); return element.attributes[attribute] as? String },
        flag: { attribute in reads.append((ObjectIdentifier(element), attribute)); return element.attributes[attribute] as? Bool },
        frame: { reads.append((ObjectIdentifier(element), "AXPosition")); reads.append((ObjectIdentifier(element), "AXSize"))
                 return element.attributes["frame"] as? [Double] })
    },
    children: { element, limit in (Array(element.kids.prefix(max(0, limit))), element.kids.count > max(0, limit)) },
    same: { $0 === $1 })
  let far = Date().addingTimeInterval(30)
  let captured = walk([window], tree, maxNodes: 128, maxDepth: 8, deadline: far)
  let salt = Data(repeating: 0x5A, count: 16)
  let output = envelope(captured, salt: salt, surface: "macos:self-test:0", app: "self-test", pid: 0, trusted: false,
                        extra: ["selfTest": .b(true)])

  // Independent checks of the read log and output before anything is printed.
  let secureIds = [secure, subroleSecure, identified].map(ObjectIdentifier.init)
  let valueReads = reads.filter { $0.1 == "AXValue" }.count
  let secureLabelReads = reads.filter { secureIds.contains($0.0) && ["AXTitle", "AXDescription", "AXValue"].contains($0.1) }.count
  let childOfSecureRead = reads.contains { $0.0 == ObjectIdentifier(secure.kids[0]) }
  let childOfHintedRead = reads.contains { $0.0 == ObjectIdentifier(hinted.kids[0]) }
  let shadowedDescriptionRead = reads.contains { $0.0 == ObjectIdentifier(shadowed) && $0.1 == "AXDescription" }
  let labels = captured.nodes.map { $0.node.label }
  let leaked = output.contains("SELFTEST-SECRET") || output.contains("hunter2") || output.contains("842910")
  let unsafe = output.unicodeScalars.contains { $0 != "\n" && isUnsafeScalar($0) }
  let byRole = Dictionary(grouping: captured.nodes.map { $0.node }, by: { $0.role })
  let capped = walk([window], tree, maxNodes: 3, maxDepth: 8, deadline: far)
  let shallow = walk([window], tree, maxNodes: 128, maxDepth: 1, deadline: far)
  // Exact fits: a leaf with a one-node budget, and a separate acyclic three-node tree with a budget of three.
  let fitTree = node(["AXRole": "AXGroup", "AXDescription": "Fit", "frame": frame(0, 0, 100, 40)])
  fitTree.kids = [node(["AXRole": "AXButton", "AXTitle": "One", "frame": frame(0, 0, 40, 20), "AXEnabled": true]),
                  node(["AXRole": "AXButton", "AXTitle": "Two", "frame": frame(50, 0, 40, 20), "AXEnabled": true])]
  let exactLeaf = walk([nested], tree, maxNodes: 1, maxDepth: 8, deadline: far)
  let exactTree = walk([fitTree], tree, maxNodes: 3, maxDepth: 8, deadline: far)
  let overTree = walk([fitTree], tree, maxNodes: 2, maxDepth: 8, deadline: far)
  // Precomputed so the dictionary literal below stays cheap for the Swift type checker.
  let shadowedRedacted: Bool = shadowedDescriptionRead && !labels.contains("Value")
  let zeroWidthRedacted: Bool = !labels.contains(where: { $0.lowercased().contains("pass word") || $0.lowercased().contains("password") })
  let nonTextRedacted: Bool = !labels.contains(where: { $0.contains("OTP") })
  let leafFits: Bool = exactLeaf.nodes.count == 1 && !exactLeaf.truncated
  let treeFits: Bool = exactTree.nodes.count == 3 && !exactTree.truncated
  let overflowFlagged: Bool = overTree.nodes.count == 2 && overTree.truncated
  let exactFit: Bool = leafFits && treeFits && overflowFlagged
  let checks: [String: Bool] = [
    "noValueReads": valueReads == 0, "noSecureLabelReads": secureLabelReads == 0, "secureChildrenSkipped": !childOfSecureRead,
    "noLeakedSecrets": !leaked, "noUnsafeScalars": !unsafe, "cycleVisitedOnce": captured.nodes.count == 19,
    "secureNodes": (byRole["secure"]?.count ?? 0) == 8, "labelsBounded": captured.nodes.allSatisfy { $0.node.label.unicodeScalars.count <= 120 },
    "capTruncates": capped.nodes.count == 3 && capped.truncated, "depthTruncates": shallow.nodes.count == 1 && shallow.truncated,
    "notTruncated": !captured.truncated,
    "hintedChildrenSkipped": !childOfHintedRead, "shadowedDescriptionRedacted": shadowedRedacted,
    "zeroWidthHintRedacted": zeroWidthRedacted, "nonTextHintRedacted": nonTextRedacted, "exactFitNotTruncated": exactFit,
  ]
  guard checks.values.allSatisfy({ $0 }) else {
    throw SceneError.refused("self-test-failed " + checks.filter { !$0.value }.keys.sorted().joined(separator: ","), 6)
  }
  return envelope(captured, salt: salt, surface: "macos:self-test:0", app: "self-test", pid: 0, trusted: false,
                  extra: ["selfTest": .b(true), "checks": .o(checks.mapValues { J.b($0) })])
}

// MARK: CLI

struct Options {
  var pid: Int?
  var maxNodes = 128
  var maxDepth = 8
  var surface: String?
  var selfTest = false
}

func parse(_ args: [String]) throws -> Options {
  var options = Options()
  var seen = Set<String>()
  var i = 1
  func number(_ flag: String, _ text: String, _ range: ClosedRange<Int>) throws -> Int {
    guard matches(text, #"[1-9][0-9]{0,8}"#), let value = Int(text), range.contains(value) else {
      throw SceneError.usage("invalid \(flag)")
    }
    return value
  }
  for arg in args.dropFirst() where arg.unicodeScalars.contains(where: isUnsafeScalar) {
    throw SceneError.usage("control or bidi character in arguments")
  }
  while i < args.count {
    let flag = args[i]
    guard ["--pid", "--max-nodes", "--max-depth", "--surface", "--self-test"].contains(flag) else {
      throw SceneError.usage("unknown argument")
    }
    guard seen.insert(flag).inserted else { throw SceneError.usage("duplicate \(flag)") }
    if flag == "--self-test" { options.selfTest = true; i += 1; continue }
    guard i + 1 < args.count else { throw SceneError.usage("missing value for \(flag)") }
    let value = args[i + 1]
    switch flag {
    case "--pid": options.pid = try number(flag, value, 1...Int(Int32.max))
    case "--max-nodes": options.maxNodes = try number(flag, value, 1...256)
    case "--max-depth": options.maxDepth = try number(flag, value, 1...12)
    default:
      guard matches(value, #"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}"#) else { throw SceneError.usage("invalid --surface") }
      options.surface = value
    }
    i += 2
  }
  if options.selfTest && options.pid != nil { throw SceneError.usage("--self-test is offline and takes no --pid") }
  return options
}

func live(_ options: Options) throws -> String {
  guard AXIsProcessTrusted() else { throw SceneError.refused("ax-untrusted", 3) }
  guard let secureBefore = secureInputEnabled() else { throw SceneError.refused("secure-input-unknown", 4) }
  guard !secureBefore else { throw SceneError.refused("secure-input-active", 4) }

  let target: NSRunningApplication?
  if let pid = options.pid {
    // An explicit pid may name a regular app (Finder) or an accessory UI process (Dock). Background-only
    // (.prohibited) processes such as SecurityAgent are refused.
    let named = NSRunningApplication(processIdentifier: pid_t(pid))
    let policy = named?.activationPolicy
    target = named?.processIdentifier == pid_t(pid) && (policy == .regular || policy == .accessory) ? named : nil
  } else {
    let front = NSWorkspace.shared.frontmostApplication
    target = front?.activationPolicy == .regular ? front : nil
  }
  guard let app = target, !app.isTerminated, app.processIdentifier > 0 else { throw SceneError.refused("no-target", 5) }
  guard !isProtectedApp(app) else { throw SceneError.refused("protected-target", 5) }
  let pid = Int(app.processIdentifier)
  let name = safeName(app.bundleIdentifier ?? app.localizedName ?? "app")
  let surface = options.surface ?? "macos:\(name):\(pid)"

  // Client-side bound on every AX message; this changes nothing in the target app.
  _ = AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.5)
  let root = AXUIElementCreateApplication(app.processIdentifier)
  let tree = Walk<AXUIElement>(probe: axProbe, children: axChildren, same: { CFEqual($0, $1) })
  let top = axChildren(root, options.maxNodes)
  var captured = walk(top.items, tree, maxNodes: options.maxNodes, maxDepth: options.maxDepth,
                      deadline: Date().addingTimeInterval(10))
  if top.more { captured.truncated = true }

  // Fail closed if secure input started while reading.
  guard secureInputEnabled() == false else { throw SceneError.refused("secure-input-active", 4) }
  var salt = Data(count: 16)
  var generator = SystemRandomNumberGenerator()
  for index in 0..<16 { salt[index] = UInt8.random(in: 0...255, using: &generator) }
  return envelope(captured, salt: salt, surface: surface, app: name, pid: pid, trusted: true)
}

do {
  let options = try parse(CommandLine.arguments)
  let output = try options.selfTest ? selfTest() : live(options)
  FileHandle.standardOutput.write(Data(output.utf8))
  exit(0)
} catch SceneError.usage(let message) {
  FileHandle.standardError.write(Data("usage-error: \(message)\n".utf8))
  exit(2)
} catch SceneError.refused(let reason, let code) {
  FileHandle.standardError.write(Data("\(reason)\n".utf8))
  exit(code)
} catch {
  FileHandle.standardError.write(Data("scene-error\n".utf8))
  exit(6)
}
