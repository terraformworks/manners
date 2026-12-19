import Carbon
import Cocoa

// The event tap has its own run loop. An AX request or screen capture on the GUI
// thread cannot delay closing the dispatch gate.
final class InputMonitor: @unchecked Sendable {
  private let lock = NSLock()
  private var live = false, armed = false
  private var tap: CFMachPort?
  private var generation = 0
  private var issued = 0
  var dispatchCount: Int { lock.withLock { issued } }
  private var lastPhysical: UInt64 = 0
  private let sources = InputSources()
  private var lastSample: InputSample?
  private var lastFence = "stop"
  private var seq = 0, currentSnapshot = "", actionNonce = "", primitive = ""
  private var guiReason: String?
  func bindAction(_ nonce: String, _ op: String, epoch: Int, guiReason: String? = nil) throws {
    try lock.withLock {
      guard armed, live, generation == epoch else { throw Failure("stale action generation") }
      self.guiReason = guiReason
      actionNonce = nonce
      primitive = op
    }
  }
  private func audit(_ kind: String, target: String = "", pixelReason: String? = nil) {
    seq += 1
    if kind == "dispatch" { issued += 1 }
    var data: Object = [
      "seq": seq, "timeMs": Double(DispatchTime.now().uptimeNanoseconds) / 1e6,
      "generation": generation, "kind": kind, "snapshot": currentSnapshot, "target": target,
      "nonce": actionNonce, "primitive": primitive,
    ]
    if kind == "dispatch", let reason = pixelReason ?? guiReason { data["guiReason"] = reason }
    if pixelReason != nil { data["route"] = "pixels" }
    emit(["jsonrpc": "2.0", "method": "audit", "params": data])
  }
  func observed(_ id: String, epoch: Int) throws {
    try lock.withLock {
      guard armed, generation == epoch else { throw Failure("input paused") }
      currentSnapshot = id
      audit("observe")
    }
  }
  func dispatch<T>(_ epoch: Int, snapshot: String, target: String = "", perform: () throws -> T)
    throws -> T
  {
    try checkSetupAssistant()
    return try lock.withLock {
      guard armed, live, generation == epoch, currentSnapshot == snapshot else {
        throw Failure("stale dispatch")
      }
      audit("dispatch", target: target)
      return try perform()
    }
  }
  private let tag = Int64.random(in: 1...Int64.max)
  private var releases: [CGEvent] = []
  let setupBlocker: () -> String?
  private let deliver: (CGEvent) -> Void
  init(
    ready: Bool = false, setupBlocker: @escaping () -> String? = { nil },
    deliver: @escaping (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }
  ) {
    self.setupBlocker = setupBlocker
    self.live = ready
    self.deliver = deliver
  }
  func checkSetupAssistant() throws {
    // Query WindowServer outside the input lock so a physical takeover can latch immediately.
    if let reason = setupBlocker() {
      disarm(reason, notify: true, onlyIfArmed: true)
      throw Failure(reason)
    }
  }

  func pollSetupAssistant() {
    if lock.withLock({ armed }) { try? checkSetupAssistant() }
  }

  var enabled: Bool { lock.withLock { live } }
  var epoch: Int { lock.withLock { generation } }
  func arm(expected: Int? = nil) throws -> Int {
    try checkSetupAssistant()
    return try lock.withLock {
      guard live else { throw Failure("Input Monitoring permission or event tap missing") }
      if let expected {
        if expected != generation && lastFence != "human input" {
          throw Failure(lastFence + " while arming")
        }
        if expected != generation
          || DispatchTime.now().uptimeNanoseconds - lastPhysical <= 500_000_000
        {
          throw InputPause(reason: "human input while arming", sample: lastSample, sources: sources)
        }
      }
      generation += 1
      armed = true
      currentSnapshot = ""
      audit("arm")
      return generation
    }
  }
  func check(_ epoch: Int) throws {
    try lock.withLock {
      guard armed, live, generation == epoch else { throw Failure("input paused") }
    }
  }
  func recoveryPause(quietMs: Double) -> InputPause {
    lock.withLock {
      let age = Double(DispatchTime.now().uptimeNanoseconds - lastPhysical) / 1e6
      return InputPause(
        reason: "human input during evidence recovery",
        sample: age <= quietMs ? lastSample : nil, sources: sources)
    }
  }

  func disarm(
    _ reason: String, notify: Bool = false, detected: UInt64? = nil, sample: InputSample? = nil,
    onlyIfArmed: Bool = false
  ) {
    lock.lock()
    let wasArmed = armed
    if onlyIfArmed && !wasArmed {
      lock.unlock()
      return
    }
    lastFence = reason
    if detected != nil {
      lastPhysical = DispatchTime.now().uptimeNanoseconds
      lastSample = sample
    }
    armed = false
    generation += 1
    let releaseCount = releases.count
    for event in releases { deliver(event) }
    releases.removeAll()
    if wasArmed && reason == "human input" { audit("takeover") }
    lock.unlock()
    if wasArmed && notify {
      let end = DispatchTime.now().uptimeNanoseconds
      let delay = detected.flatMap { $0 <= end ? Double(end - $0) / 1_000_000 : nil }
      var info: Object = ["reason": reason, "released": releaseCount]
      if reason == "human input" {
        let source = sources.describe(sample)
        info["inputSource"] = source
        info["reason"] = reason + " · " + source
      }
      if let delay { info["latencyMs"] = delay }
      emit(["jsonrpc": "2.0", "method": "interrupt", "params": info])
    }
  }
  func post(
    _ event: CGEvent, epoch: Int, release: CGEvent? = nil, released: Bool = false,
    pixelReason: String? = nil
  ) throws {
    try checkSetupAssistant()
    try lock.withLock {
      guard armed, live, generation == epoch else { throw Failure("input paused") }
      event.setIntegerValueField(.eventSourceUserData, value: tag)
      if let release {
        release.setIntegerValueField(.eventSourceUserData, value: tag)
        releases.append(release)
      }
      audit("dispatch", pixelReason: pixelReason)
      deliver(event)
      if released && !releases.isEmpty { releases.removeLast() }
    }
  }
  func start() {
    Thread.detachNewThread { [self] in
      let types: [CGEventType] = [
        .keyDown, .keyUp, .flagsChanged, .mouseMoved, .leftMouseDown, .leftMouseUp,
        .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .scrollWheel,
        .leftMouseDragged,
        .rightMouseDragged, .otherMouseDragged,
      ]
      let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
      let callback: CGEventTapCallBack = { _, type, event, ref in
        guard let ref else { return Unmanaged.passUnretained(event) }
        let owner = Unmanaged<InputMonitor>.fromOpaque(ref).takeUnretainedValue()
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
          owner.lock.withLock { owner.live = false }
          owner.disarm("input monitor disabled", notify: true)
          if let tap = owner.tap {
            CGEvent.tapEnable(tap: tap, enable: true)
            owner.lock.withLock { owner.live = CGEvent.tapIsEnabled(tap: tap) }
          }
        } else if event.getIntegerValueField(.eventSourceUserData) != owner.tag {
          let stop =
            type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == 53
            && event.flags.contains([.maskControl, .maskAlternate])
          if stop {
            owner.disarm("hotkey")
            emit(["jsonrpc": "2.0", "method": "interrupt", "params": ["reason": "hotkey"]])
          } else {
            owner.disarm(
              "human input", notify: true, detected: event.timestamp,
              sample: InputSample(event, type: type))
          }
        }
        return Unmanaged.passUnretained(event)
      }
      guard
        let tap = CGEvent.tapCreate(
          tap: .cghidEventTap, place: .headInsertEventTap, options: .listenOnly,
          eventsOfInterest: mask, callback: callback,
          userInfo: Unmanaged.passUnretained(self).toOpaque())
      else { return }
      self.tap = tap
      self.sources.start()
      CFRunLoopAddSource(
        CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
      CGEvent.tapEnable(tap: tap, enable: true)
      lock.withLock { live = CGEvent.tapIsEnabled(tap: tap) }
      CFRunLoopRun()
    }
  }
}
