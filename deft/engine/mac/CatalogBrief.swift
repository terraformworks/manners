import AppKit
import CryptoKit
import Foundation

enum DocError: Error, CustomStringConvertible {
  case invalid(String), failed(String)
  var description: String { switch self { case .invalid(let m), .failed(let m): return m } }
}

struct Handoff: Decodable { let code, revision, title: String; let quantity: Int }
func matches(_ s: String, _ p: String) -> Bool { s.range(of: p, options: .regularExpression) == s.startIndex..<s.endIndex }
func sha256Hex(_ d: Data) -> String { SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined() }

func parseDir(_ args: [String]) throws -> String {
  guard args.count == 3, args[1] == "--dir" else { throw DocError.invalid("usage: --dir <fresh-empty-abs-dir>") }
  var d = args[2]
  guard d.hasPrefix("/"), d.rangeOfCharacter(from: .controlCharacters) == nil,
        !d.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }) else {
    throw DocError.invalid("valid absolute --dir required")
  }
  while d.count > 1 && d.hasSuffix("/") { d.removeLast() }
  guard d != "/" else { throw DocError.invalid("--dir cannot be /") }
  return d
}

func readHandoff() throws -> Handoff {
  var input = Data()
  while input.count <= 4096 {
    guard let chunk = try FileHandle.standardInput.read(upToCount: 4097 - input.count), !chunk.isEmpty else { break }
    input.append(chunk)
  }
  guard !input.isEmpty, input.count <= 4096 else { throw DocError.invalid("stdin JSON must be 1..4096 bytes") }
  let h = try JSONDecoder().decode(Handoff.self, from: input)
  guard matches(h.code, #"^[A-Z]{2,8}-[0-9]{1,6}$"#) else { throw DocError.invalid("invalid synthetic code") }
  guard matches(h.revision, #"^R(?:0[1-9]|[1-9][0-9])$"#) else { throw DocError.invalid("invalid synthetic revision") }
  guard matches(h.title, #"^[A-Za-z0-9()-](?:[A-Za-z0-9 ()-]{0,62}[A-Za-z0-9()-])?$"#),
        h.title.contains(where: { $0.isLetter || $0.isNumber }),
        !h.title.contains("  "), !h.title.contains(" - "),
        h.title.range(of: #"\((?:c|r|tm)\)"#, options: [.regularExpression, .caseInsensitive]) == nil else {
    throw DocError.invalid("invalid catalog title")
  }
  guard (1...999).contains(h.quantity) else { throw DocError.invalid("quantity must be integer 1..999") }
  // JSONDecoder requires all four fields but discards duplicate and unknown
  // keys and can coerce 42.0 to Int. No allowed key or string above contains
  // a colon, so exactly four separators and one integer token must remain.
  guard let json = String(data: input, encoding: .utf8),
        json.utf8.filter({ $0 == 0x3a }).count == 4,
        json.range(of: #":\s*[1-9][0-9]{0,2}\s*[,}]"#, options: .regularExpression) != nil,
        json.range(of: #",\s*}"#, options: .regularExpression) == nil else {
    throw DocError.invalid("expected exactly four fields and an integer quantity")
  }
  return h
}

func buildRTF(title: String, qtyLine: String) throws -> Data {
  let style = NSMutableParagraphStyle()
  style.paragraphSpacing = 4
  var hAttrs: [NSAttributedString.Key: Any] = [.paragraphStyle: style]
  if let f = NSFont(name: "Helvetica-Bold", size: 14) { hAttrs[.font] = f }
  var bAttrs: [NSAttributedString.Key: Any] = [.paragraphStyle: style]
  if let f = NSFont(name: "Helvetica", size: 11) { bAttrs[.font] = f }
  let doc = NSMutableAttributedString(string: title + "\n", attributes: hAttrs)
  doc.append(NSAttributedString(string: qtyLine, attributes: bAttrs))
  return try doc.data(
    from: NSRange(location: 0, length: doc.length),
    documentAttributes: [.documentType: NSAttributedString.DocumentType.rtf]
  )
}

func run() throws {
  let dirPath = try parseDir(CommandLine.arguments)
  let fm = FileManager.default
  var rootURL = URL(fileURLWithPath: "/", isDirectory: true)
  for part in dirPath.split(separator: "/") {
    rootURL.appendPathComponent(String(part), isDirectory: true)
    let attrs = try fm.attributesOfItem(atPath: rootURL.path)
    guard (attrs[.type] as? FileAttributeType) == .typeDirectory else {
      throw DocError.invalid("--dir requires real directories at every level")
    }
  }
  guard try fm.contentsOfDirectory(atPath: rootURL.path).isEmpty else {
    throw DocError.invalid("--dir must be an empty scratch directory")
  }

  let h = try readHandoff()
  let qtyLine = h.quantity == 1 ? "1 unit" : "\(h.quantity) units"
  let briefURL = rootURL.appendingPathComponent("brief.rtf", isDirectory: false)
  let receiptURL = rootURL.appendingPathComponent("receipt.json", isDirectory: false)
  guard briefURL.resolvingSymlinksInPath().path == rootURL.path + "/brief.rtf",
        receiptURL.resolvingSymlinksInPath().path == rootURL.path + "/receipt.json" else {
    throw DocError.invalid("resolved path escaped scratch directory")
  }

  try buildRTF(title: h.title, qtyLine: qtyLine).write(to: briefURL, options: [.withoutOverwriting])
  var noOverwrite = false
  do { try Data("x".utf8).write(to: briefURL, options: [.withoutOverwriting]) }
  catch let error as CocoaError where error.code == .fileWriteFileExists { noOverwrite = true }
  guard noOverwrite else { throw DocError.failed("no-overwrite guard failed") }

  var reopenedAttrs: NSDictionary?
  let reopened = try NSAttributedString(
    url: briefURL,
    options: [.documentType: NSAttributedString.DocumentType.rtf],
    documentAttributes: &reopenedAttrs
  )
  let rawType = reopenedAttrs?[NSAttributedString.DocumentAttributeKey.documentType.rawValue] as? String
  guard rawType == NSAttributedString.DocumentType.rtf.rawValue else { throw DocError.failed("unexpected document type") }
  var lines = reopened.string.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init)
  if lines.last == "" { lines.removeLast() }
  guard lines == [h.title, qtyLine] else { throw DocError.failed("reopened brief mismatch") }

  let saved = try Data(contentsOf: briefURL)
  let receipt: [String: Any] = [
    "bytes": saved.count, "code": h.code, "documentType": "rtf", "filename": "brief.rtf",
    "noOverwrite": noOverwrite, "paragraphs": lines, "quantity": h.quantity,
    "reopened": true, "revision": h.revision, "sha256": sha256Hex(saved),
  ]
  let line = try JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys]) + Data("\n".utf8)
  try line.write(to: receiptURL, options: [.withoutOverwriting])
  guard try fm.contentsOfDirectory(atPath: rootURL.path).sorted() == ["brief.rtf", "receipt.json"] else {
    throw DocError.failed("unexpected files in scratch directory")
  }
  try FileHandle.standardOutput.write(contentsOf: line)
}

do { try run(); exit(0) } catch {
  try? FileHandle.standardError.write(contentsOf: Data("error: \(error)\n".utf8))
  exit(1)
}
