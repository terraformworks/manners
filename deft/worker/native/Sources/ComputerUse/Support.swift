import ApplicationServices
import Cocoa

struct Failure: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}
typealias Object = [String: Any]
let outputLock = NSLock()
func emit(_ obj: Object) {
  guard var data = try? JSONSerialization.data(withJSONObject: obj) else { return }
  data.append(10)
  outputLock.lock()
  defer { outputLock.unlock() }
  FileHandle.standardOutput.write(data)
}

struct DisplayMap {
  let bounds: CGRect
  let pixels: CGSize
  func point(x: Double, y: Double) throws -> CGPoint {
    guard pixels.width > 0, pixels.height > 0, x >= 0, y >= 0,
      x < pixels.width, y < pixels.height
    else { throw Failure("point outside snapshot") }
    return CGPoint(
      x: bounds.minX + x * bounds.width / pixels.width,
      y: bounds.minY + y * bounds.height / pixels.height)
  }
}

func displayLayout() -> [Object] {
  var ids = [CGDirectDisplayID](repeating: 0, count: 32)
  var count: UInt32 = 0
  guard CGGetActiveDisplayList(32, &ids, &count) == .success else { return [] }
  return ids.prefix(Int(count)).map { id in
    let frame = CGDisplayBounds(id)
    let mode = CGDisplayCopyDisplayMode(id)
    return [
      "id": id, "x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height,
      "pixelWidth": mode?.pixelWidth ?? 0, "pixelHeight": mode?.pixelHeight ?? 0,
    ]
  }
}

func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success ? value : nil
}
func nodeAttribute(_ node: AXUIElement, _ key: String) -> AXUIElement? {
  guard let value = attribute(node, key), CFGetTypeID(value) == AXUIElementGetTypeID() else {
    return nil
  }
  return unsafeBitCast(value, to: AXUIElement.self)
}
func label(_ node: AXUIElement, _ key: String) -> String {
  String(((attribute(node, key) as? String) ?? "").prefix(450))
}
func secure(_ node: AXUIElement) -> Bool {
  label(node, kAXSubroleAttribute).lowercased().contains("secure")
    || label(node, kAXRoleAttribute).lowercased().contains("password")
    || (attribute(node, "AXProtectedContent") as? Bool == true)
}
func sessionReady() -> Bool {
  guard let d = CGSessionCopyCurrentDictionary() as? Object else { return false }
  return d["CGSSessionScreenIsLocked"] as? Bool != true
    && d[kCGSessionOnConsoleKey as String] as? Bool == true
}

func checkHit(_ node: AXUIElement, expectedWindow: AXUIElement) throws -> CGPoint {
  guard let pos = attribute(node, kAXPositionAttribute),
    let size = attribute(node, kAXSizeAttribute),
    CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
  else { throw Failure("missing hit bounds") }
  var origin = CGPoint.zero
  var extent = CGSize.zero
  guard AXValueGetValue(unsafeBitCast(pos, to: AXValue.self), .cgPoint, &origin),
    AXValueGetValue(unsafeBitCast(size, to: AXValue.self), .cgSize, &extent),
    extent.width > 0, extent.height > 0
  else { throw Failure("empty hit bounds") }
  let point = CGPoint(x: origin.x + extent.width / 2, y: origin.y + extent.height / 2)
  var hit: AXUIElement?
  guard
    AXUIElementCopyElementAtPosition(
      AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success,
    let hit, let win = nodeAttribute(hit, kAXWindowAttribute), CFEqual(win, expectedWindow)
  else { throw Failure("target is not topmost") }
  if CFEqual(hit, node) { return point }
  if ["AXStaticText", "AXImage"].contains(label(hit, kAXRoleAttribute)),
    let parent = nodeAttribute(hit, kAXParentAttribute), CFEqual(parent, node)
  {
    return point
  }
  throw Failure("different control covers target")
}
func overview(_ image: CGImage, maxEdge: Int = 1440) throws -> CGImage {
  let scale = min(1, Double(maxEdge) / Double(max(image.width, image.height)))
  if scale == 1 { return image }
  let w = max(1, Int(Double(image.width) * scale))
  let h = max(1, Int(Double(image.height) * scale))
  guard
    let ctx = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { throw Failure("overview allocation failed") }
  ctx.interpolationQuality = .high
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
  guard let result = ctx.makeImage() else { throw Failure("overview unavailable") }
  return result
}

func elementBounds(_ element: AXUIElement) -> CGRect? {
  guard let pos = attribute(element, kAXPositionAttribute),
    let dim = attribute(element, kAXSizeAttribute),
    CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(dim) == AXValueGetTypeID()
  else { return nil }
  var pt = CGPoint.zero
  var size = CGSize.zero
  guard AXValueGetValue(unsafeBitCast(pos, to: AXValue.self), .cgPoint, &pt),
    AXValueGetValue(unsafeBitCast(dim, to: AXValue.self), .cgSize, &size),
    size.width > 0, size.height > 0
  else { return nil }
  return CGRect(origin: pt, size: size)
}
