import Cocoa
import IOKit.hid
import IOKit.pwr_mgt

// Keep only event provenance. Neither the CGEvent nor the HID value is retained.
struct InputSample {
  let time: UInt64
  let pid: Int32
  let state: Int64
  let keyboard: Bool

  init(time: UInt64, pid: Int32, state: Int64, keyboard: Bool) {
    self.time = time
    self.pid = pid
    self.state = state
    self.keyboard = keyboard
  }

  init(_ event: CGEvent, type: CGEventType) {
    self.init(
      time: event.timestamp,
      pid: Int32(clamping: event.getIntegerValueField(.eventSourceUnixProcessID)),
      state: event.getIntegerValueField(.eventSourceStateID),
      keyboard: type == .keyDown || type == .keyUp || type == .flagsChanged)
  }
}

struct InputDevice {
  let service: io_service_t
  let name: String
}

private func remoteSender(_ name: String) -> String? {
  switch name.lowercased() {
  case "universalcontrol": return "Universal Control"
  case "screensharingd", "screensharingagent", "ardagent", "vncserver", "windowserver_vnc", "xvnc",
    "vnc":
    return "Screen Sharing/VNC"
  default: return nil
  }
}

func remoteHIDLabel(transport: String?, creator: String?) -> String? {
  if let transport, let remote = remoteSender(transport) { return remote }
  guard let process = creator?.components(separatedBy: ", ").last else { return nil }
  return remoteSender(process)
}

private func senderName(_ pid: Int32) -> String? {
  var path = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
  guard pid > 0, proc_pidpath(pid, &path, UInt32(path.count)) > 0 else { return nil }
  return URL(fileURLWithPath: String(cString: path)).lastPathComponent
}

func inputLabel(_ value: String) -> String {
  let unsafe = CharacterSet.controlCharacters.union(.newlines)
    .union(
      CharacterSet(
        charactersIn: "\u{202A}\u{202B}\u{202C}\u{202D}\u{202E}\u{2066}\u{2067}\u{2068}\u{2069}"))
  return String(
    value.components(separatedBy: unsafe).joined(separator: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
}

final class InputSources: @unchecked Sendable {
  private struct Report {
    let time: UInt64
    let keyboard: Bool
    let device: InputDevice
  }

  private let lock = NSLock()
  private var reports = [Report?](repeating: nil, count: 128)
  private var next = 0
  private var manager: IOHIDManager?
  // Only the HID run loop accesses this map.
  private var devices: [io_service_t: InputDevice] = [:]
  private var scale = mach_timebase_info_data_t()

  func record(time: UInt64, keyboard: Bool, device: InputDevice) {
    lock.withLock {
      reports[next] = Report(time: time, keyboard: keyboard, device: device)
      next = (next + 1) % reports.count
    }
  }

  func describe(_ sample: InputSample, process: String?) -> String {
    let name = process.map(inputLabel)
    if let name, let remote = remoteSender(name) { return remote + " (event sender " + name + ")" }
    // Software can post to the HID tap. A nearby device report does not override
    // an explicit software sender. WindowServer can relay physical HID events.
    if sample.state == Int64(CGEventSourceStateID.privateState.rawValue)
      || (sample.state == Int64(CGEventSourceStateID.combinedSessionState.rawValue)
        && sample.pid > 0 && name != nil && name?.lowercased() != "windowserver")
    {
      return "synthetic event" + (name.map { " from " + $0 } ?? " (private event source)")
    }
    let matches = lock.withLock {
      reports.compactMap { report -> InputDevice? in
        guard let report, report.keyboard == sample.keyboard else { return nil }
        let delta = max(report.time, sample.time) - min(report.time, sample.time)
        return delta <= 2_000_000 ? report.device : nil
      }
    }
    let ids = Set(matches.map(\.service))
    if ids.count == 1, let device = matches.first {
      return "HID " + device.name + " (time-correlated)"
    }
    if ids.count > 1 { return "source unknown (multiple matching HID services)" }
    if let name { return "source unknown (reported by " + name + ")" }
    if sample.pid > 0 { return "source unknown (sender PID " + String(sample.pid) + ")" }
    return "source unknown (macOS supplied no matching sender)"
  }

  func describe(_ sample: InputSample?) -> String {
    guard let sample else { return "source unknown (event unavailable)" }
    return describe(sample, process: senderName(sample.pid))
  }

  // Only used when delivering an arming refusal, after the dispatch gate is closed.
  // A still-held UserIsActive assertion may be minutes older than the event.
  static func tickle(_ row: [String: Any], near event: Date) -> String? {
    guard row["AssertType"] as? String == "UserIsActive",
      let created = row["AssertStartWhen"] as? Date, abs(created.timeIntervalSince(event)) <= 0.25,
      let name = row["AssertName"] as? String,
      name.hasPrefix("com.apple.iohideventsystem.queue.tickle"),
      let service = name.range(of: " service:"),
      let end = name.range(of: " eventType:", range: service.upperBound..<name.endIndex)
    else { return nil }
    let fields = String(name[service.upperBound..<end.lowerBound])
    return inputLabel(fields.replacingOccurrences(of: " product:", with: " / "))
  }

  func armingSource(_ sample: InputSample?) -> String {
    let primary = describe(sample)
    guard let sample, primary.hasPrefix("source unknown"), !primary.contains("multiple matching"),
      sample.time > 0
    else { return primary }
    let uptime = DispatchTime.now().uptimeNanoseconds
    guard uptime >= sample.time, uptime - sample.time <= 1_000_000_000 else { return primary }
    let at = Date().addingTimeInterval(-Double(uptime - sample.time) / 1e9)
    var output: Unmanaged<CFDictionary>?
    guard IOPMCopyAssertionsByProcess(&output) == kIOReturnSuccess,
      let byPID = output?.takeRetainedValue() as? [NSNumber: [[String: Any]]]
    else { return primary }
    var candidates = Set<String>()
    for (pid, rows) in byPID {
      for row in rows
      where (row["Process Name"] as? String ?? senderName(pid.int32Value)) == "WindowServer" {
        if let name = Self.tickle(row, near: at), !name.isEmpty { candidates.insert(name) }
      }
    }
    guard candidates.count == 1, let name = candidates.first else { return primary }
    return "possible HID " + name + " (contemporaneous WindowServer assertion)"
  }

  func start() {
    // Passive, non-exclusive HID access. Attribution loss cannot open the guard.
    // A separate run loop keeps device discovery and callbacks off the event tap.
    Thread.detachNewThread { [self] in
      mach_timebase_info(&scale)
      let hid = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
      manager = hid
      let match = [(1, 1), (1, 2), (1, 6), (1, 7), (13, 2), (13, 4), (13, 5)].map {
        [kIOHIDDeviceUsagePageKey: $0.0, kIOHIDDeviceUsageKey: $0.1]
      }
      IOHIDManagerSetDeviceMatchingMultiple(hid, match as CFArray)
      let context = Unmanaged.passUnretained(self).toOpaque()
      IOHIDManagerRegisterDeviceMatchingCallback(
        hid,
        { ctx, status, _, device in
          guard let ctx, status == kIOReturnSuccess else { return }
          let owner = Unmanaged<InputSources>.fromOpaque(ctx).takeUnretainedValue()
          let service = IOHIDDeviceGetService(device)
          guard service != 0 else { return }
          let product = IOHIDDeviceGetProperty(device, kIOHIDProductKey as CFString) as? String
          let fallback = IOObjectCopyClass(service)?.takeRetainedValue() as String?
          let label = inputLabel(product ?? "")
          var name = label.isEmpty ? inputLabel(fallback ?? "IOHIDDevice") : label
          let transport = IOHIDDeviceGetProperty(device, kIOHIDTransportKey as CFString) as? String
          let creator =
            IORegistryEntrySearchCFProperty(
              service, kIOServicePlane,
              "IOUserClientCreator" as CFString, kCFAllocatorDefault,
              IOOptionBits(kIORegistryIterateRecursively | kIORegistryIterateParents)) as? String
          if let remote = remoteHIDLabel(transport: transport, creator: creator) {
            name += " (" + remote + " virtual device)"
          }
          owner.devices[service] = InputDevice(service: service, name: name)
        }, context)
      IOHIDManagerRegisterDeviceRemovalCallback(
        hid,
        { ctx, _, _, device in
          guard let ctx else { return }
          Unmanaged<InputSources>.fromOpaque(ctx).takeUnretainedValue()
            .devices.removeValue(forKey: IOHIDDeviceGetService(device))
        }, context)
      IOHIDManagerRegisterInputValueCallback(
        hid,
        { ctx, status, _, value in
          guard let ctx, status == kIOReturnSuccess else { return }
          let owner = Unmanaged<InputSources>.fromOpaque(ctx).takeUnretainedValue()
          let element = IOHIDValueGetElement(value)
          let device = IOHIDElementGetDevice(element)
          guard let info = owner.devices[IOHIDDeviceGetService(device)] else { return }
          let page = IOHIDElementGetUsagePage(element)
          guard [1, 7, 9, 13].contains(page) else { return }
          let ticks = IOHIDValueGetTimeStamp(value)
          let denom = UInt64(owner.scale.denom)
          guard denom != 0 else { return }
          let numer = UInt64(owner.scale.numer)
          let ns = (ticks / denom) * numer + (ticks % denom) * numer / denom
          owner.record(time: ns, keyboard: page == 7, device: info)
        }, context)
      IOHIDManagerScheduleWithRunLoop(
        hid, CFRunLoopGetCurrent(), CFRunLoopMode.defaultMode.rawValue)
      guard IOHIDManagerOpen(hid, IOOptionBits(kIOHIDOptionsTypeNone)) == kIOReturnSuccess else {
        return
      }
      CFRunLoopRun()
    }
  }
}

struct InputPause: LocalizedError {
  let reason: String
  let sample: InputSample?
  let sources: InputSources
  var source: String { sources.armingSource(sample) }
  var errorDescription: String? { reason + " · " + source }
}
