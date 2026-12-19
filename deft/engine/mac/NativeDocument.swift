import AppKit
import CryptoKit
import Foundation

enum DocError: Error, CustomStringConvertible {
  case invalid(String), failed(String)
  var description: String { switch self { case .invalid(let m), .failed(let m): return m } }
}

func matches(_ s: String, _ p: String) -> Bool {
  s.range(of: p, options: .regularExpression) == s.startIndex..<s.endIndex
}
func sha256Hex(_ d: Data) -> String { SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined() }

func parseArgs(_ args: [String]) throws -> (dir: String, nonce: String, name: String) {
  var dir: String?, nonce: String?, name = "brief.rtf", seenName = false
  var i = 1
  while i < args.count {
    guard i + 1 < args.count else { throw DocError.invalid("missing value for \(args[i])") }
    let flag = args[i], val = args[i + 1]
    switch flag {
    case "--dir": guard dir == nil else { throw DocError.invalid("duplicate --dir") }; dir = val
    case "--nonce": guard nonce == nil else { throw DocError.invalid("duplicate --nonce") }; nonce = val
    case "--name": guard !seenName else { throw DocError.invalid("duplicate --name") }; seenName = true; name = val
    default: throw DocError.invalid("unknown argument \(flag)")
    }
    i += 2
  }
  guard var d = dir, d.hasPrefix("/"), d.rangeOfCharacter(from: .controlCharacters) == nil,
        !d.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }) else {
    throw DocError.invalid("valid absolute --dir required")
  }
  while d.count > 1 && d.hasSuffix("/") { d.removeLast() }
  guard d != "/" else { throw DocError.invalid("--dir cannot be /") }
  guard let n = nonce, matches(n, #"^[A-Za-z0-9._-]{4,64}$"#) else {
    throw DocError.invalid("valid --nonce [A-Za-z0-9._-]{4,64} required")
  }
  guard matches(name, #"^[A-Za-z0-9_-]{1,48}\.rtf$"#) else {
    throw DocError.invalid("valid --name [A-Za-z0-9_-]{1,48}.rtf required")
  }
  return (d, n, name)
}

func buildRTF(heading: String, rows: [String]) throws -> Data {
  let style = NSMutableParagraphStyle()
  style.paragraphSpacing = 4
  var hAttrs: [NSAttributedString.Key: Any] = [.paragraphStyle: style]
  if let f = NSFont(name: "Helvetica-Bold", size: 14) { hAttrs[.font] = f }
  var bAttrs: [NSAttributedString.Key: Any] = [.paragraphStyle: style]
  if let f = NSFont(name: "Helvetica", size: 11) { bAttrs[.font] = f }
  let doc = NSMutableAttributedString(string: heading + "\n", attributes: hAttrs)
  for row in rows { doc.append(NSAttributedString(string: row + "\n", attributes: bAttrs)) }
  return try doc.data(
    from: NSRange(location: 0, length: doc.length),
    documentAttributes: [.documentType: NSAttributedString.DocumentType.rtf]
  )
}

func run() throws {
  let (dirPath, nonce, name) = try parseArgs(CommandLine.arguments)
  let fm = FileManager.default
  var rootURL = URL(fileURLWithPath: "/", isDirectory: true)
  for part in dirPath.split(separator: "/") {
    rootURL.appendPathComponent(String(part), isDirectory: true)
    let attrs = try fm.attributesOfItem(atPath: rootURL.path)
    guard (attrs[.type] as? FileAttributeType) == .typeDirectory else {
      throw DocError.invalid("--dir requires real directories at every level")
    }
  }
  guard try fm.contentsOfDirectory(atPath: dirPath).isEmpty else {
    throw DocError.invalid("--dir must be an empty scratch directory")
  }

  let decoyDir = rootURL.appendingPathComponent("decoy", isDirectory: true)
  let targetDir = rootURL.appendingPathComponent("target", isDirectory: true)
  try fm.createDirectory(at: decoyDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
  try fm.createDirectory(at: targetDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])

  let decoyURL = decoyDir.appendingPathComponent(name, isDirectory: false)
  let targetURL = targetDir.appendingPathComponent(name, isDirectory: false)
  let prefix = rootURL.path + "/"
  guard decoyURL.resolvingSymlinksInPath().path.hasPrefix(prefix),
        targetURL.resolvingSymlinksInPath().path.hasPrefix(prefix) else {
    throw DocError.invalid("resolved path escaped scratch directory")
  }

  let decoyData = try buildRTF(heading: "Decoy Brief", rows: [
    "Row 1 | Code DCY-000 | Rev R00 | Qty 0",
    "Row 2 | Status Untouched",
  ])
  try decoyData.write(to: decoyURL, options: [.withoutOverwriting])
  let decoyBefore = sha256Hex(try Data(contentsOf: decoyURL))

  let heading = "Synthetic Brief | Nonce \(nonce)"
  let rows = [
    "Row 1 | Code SYN-101 | Rev R01 | Qty 12 | Nonce \(nonce)",
    "Row 2 | Code SYN-202 | Rev R02 | Qty 24 | Nonce \(nonce)",
  ]
  try buildRTF(heading: heading, rows: rows).write(to: targetURL, options: [.withoutOverwriting])

  var noOverwrite = false
  do {
    try Data("x".utf8).write(to: targetURL, options: [.withoutOverwriting])
  } catch let error as CocoaError where error.code == .fileWriteFileExists {
    noOverwrite = true
  }
  guard noOverwrite else { throw DocError.failed("no-overwrite guard failed") }

  var reopenedAttrs: NSDictionary?
  let reopened = try NSAttributedString(
    url: targetURL,
    options: [.documentType: NSAttributedString.DocumentType.rtf],
    documentAttributes: &reopenedAttrs
  )
  let rawType = reopenedAttrs?[NSAttributedString.DocumentAttributeKey.documentType.rawValue] as? String
  guard rawType == NSAttributedString.DocumentType.rtf.rawValue else { throw DocError.failed("unexpected document type") }
  var lines = reopened.string.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init)
  if lines.last == "" { lines.removeLast() }
  guard lines == [heading] + rows else { throw DocError.failed("reopened brief mismatch") }

  let targetAfter = try Data(contentsOf: targetURL)
  let targetHash = sha256Hex(targetAfter), decoyAfter = sha256Hex(try Data(contentsOf: decoyURL))
  guard decoyAfter == decoyBefore, decoyAfter != targetHash,
        try fm.contentsOfDirectory(atPath: rootURL.path).sorted() == ["decoy", "target"],
        try fm.contentsOfDirectory(atPath: decoyDir.path) == [name],
        try fm.contentsOfDirectory(atPath: targetDir.path) == [name] else {
    throw DocError.failed("scratch isolation or decoy check failed")
  }

  let summary: [String: Any] = [
    "bytes": targetAfter.count, "decoyPreserved": true, "decoySha256": decoyAfter,
    "documentType": "rtf", "filename": name, "lines": lines.count, "noOverwrite": noOverwrite,
    "nonce": nonce, "nonceVerified": lines.allSatisfy { $0.contains(nonce) },
    "reopened": true, "rows": rows.count, "targetSha256": targetHash,
  ]
  let json = try JSONSerialization.data(withJSONObject: summary, options: [.sortedKeys])
  try FileHandle.standardOutput.write(contentsOf: json + Data("\n".utf8))
}

do { try run(); exit(0) } catch {
  try? FileHandle.standardError.write(contentsOf: Data("error: \(error)\n".utf8))
  exit(1)
}
