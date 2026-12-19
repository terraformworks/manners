import Cocoa
import CoreGraphics

enum BluetoothSetup {
  static let assistant = "com.apple.BluetoothSetupAssistant"
  static let hosts = ["com.apple.BluetoothUIServer", "com.apple.BluetoothUIService"]
  static let reason = "Bluetooth Setup Assistant is open; dismiss it on the worker, then resume"

  // The dedicated assistant can have a localized or redacted title. A shared
  // Bluetooth host also owns unrelated UI, so match the assistant title there.
  static func blocker(owners: [pid_t: String], onScreen: [Object]?) -> String? {
    guard let onScreen else {
      return owners.values.contains(assistant)
        ? "Bluetooth Setup Assistant window state unavailable" : nil
    }
    for window in onScreen {
      guard let pid = window[kCGWindowOwnerPID as String] as? Int32,
        let bundle = owners[pid], (window[kCGWindowAlpha as String] as? Double ?? 1) > 0
      else { continue }
      if let bounds = window[kCGWindowBounds as String] as? [String: Any],
        let width = bounds["Width"] as? Double, let height = bounds["Height"] as? Double,
        width <= 1 || height <= 1
      {
        continue
      }
      if bundle == assistant { return reason }
      if hosts.contains(bundle), let title = window[kCGWindowName as String] as? String,
        title.caseInsensitiveCompare("Bluetooth Setup Assistant") == .orderedSame
      {
        return reason
      }
    }
    return nil
  }

  static func current() -> String? {
    var owners: [pid_t: String] = [:]
    for id in [assistant] + hosts {
      for app in NSRunningApplication.runningApplications(withBundleIdentifier: id)
      where !app.isTerminated {
        owners[app.processIdentifier] = id
      }
    }
    guard !owners.isEmpty else { return nil }
    let windows = CGWindowListCopyWindowInfo(
      [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    return blocker(owners: owners, onScreen: windows as? [Object])
  }
}
