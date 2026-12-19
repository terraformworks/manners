import Cocoa
import CoreGraphics

func consoleStatus(_ values: Object?) -> String {
  guard let values else { return "unknown" }
  if values["CGSSessionScreenIsLocked"] as? Bool == true { return "locked" }
  return values[kCGSessionOnConsoleKey as String] as? Bool == true ? "unlocked" : "inactive"
}
func currentConsoleStatus() -> String { consoleStatus(CGSessionCopyCurrentDictionary() as? Object) }

final class ConsoleMonitor: @unchecked Sendable {
  private let queue = DispatchQueue(label: "works.terraform.cu.console"), input: InputMonitor
  private var timer: DispatchSourceTimer?, tokens: [NSObjectProtocol] = [], last: String?
  private var workspaceTokens: [NSObjectProtocol] = []
  init(input: InputMonitor) { self.input = input }
  func start() {
    for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
      let token = DistributedNotificationCenter.default().addObserver(
        forName: NSNotification.Name(name), object: nil, queue: nil
      ) { [weak self] _ in self?.schedule(name) }
      tokens.append(token)
    }
    // React to launch/activation immediately. Polling also catches a window
    // created later by an already-running Bluetooth UI service.
    let center = NSWorkspace.shared.notificationCenter
    for name in [
      NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didActivateApplicationNotification,
    ] {
      let token = center.addObserver(forName: name, object: nil, queue: nil) { [weak self] note in
        guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
          let id = app.bundleIdentifier,
          id == BluetoothSetup.assistant || BluetoothSetup.hosts.contains(id)
        else { return }
        self?.queue.async { [weak self] in self?.input.pollSetupAssistant() }
      }
      workspaceTokens.append(token)
    }
    schedule("initial")
    let t = DispatchSource.makeTimerSource(queue: queue)
    t.schedule(deadline: .now() + 1, repeating: 1)
    t.setEventHandler { [weak self] in
      self?.sample("CGSession poll")
      self?.input.pollSetupAssistant()
    }
    timer = t
    t.resume()
  }
  private func schedule(_ source: String) { queue.async { [weak self] in self?.sample(source) } }
  private func sample(_ source: String) {
    let state = currentConsoleStatus()
    guard last != state || source.hasPrefix("com.apple.") else { return }
    last = state
    emit([
      "jsonrpc": "2.0", "method": "console",
      "params": [
        "state": state, "source": source, "observedAt": Int64(Date().timeIntervalSince1970 * 1000),
      ],
    ])
    if state == "locked" || source == "com.apple.screenIsLocked" {
      input.disarm("console locked", notify: true)
    }
  }
  deinit {
    timer?.cancel()
    for token in workspaceTokens { NSWorkspace.shared.notificationCenter.removeObserver(token) }
    for t in tokens { DistributedNotificationCenter.default().removeObserver(t) }
  }
}
