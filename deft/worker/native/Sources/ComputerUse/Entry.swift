import Cocoa

@main struct Entry {
  @MainActor static func main() {
    let desktop = Desktop()
    if CommandLine.arguments.contains("--demo") {
      let app = NSApplication.shared
      app.setActivationPolicy(.regular)
      let w = NSWindow(
        contentRect: NSRect(x: 200, y: 200, width: 500, height: 220),
        styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
      w.title = "Computer Use Demo"
      let field = NSTextField(frame: NSRect(x: 30, y: 80, width: 440, height: 60))
      field.placeholderString = "Type demo text"
      w.contentView?.addSubview(field)
      w.makeKeyAndOrderFront(nil)
      app.activate(ignoringOtherApps: true)
      app.run()
      return
    }
    if CommandLine.arguments.contains("--permissions") {
      _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
      _ = CGRequestListenEventAccess()
      _ = CGRequestScreenCaptureAccess()
      return
    }
    NSApplication.shared.setActivationPolicy(.prohibited)
    desktop.input.start()
    let console = ConsoleMonitor(input: desktop.input)
    console.start()
    let stream = AsyncStream<(Data, Int)> { continuation in
      Thread.detachNewThread {
        while let line = readLine() {
          let data = Data(line.utf8)
          if let req = try? JSONSerialization.jsonObject(with: data) as? Object,
            req["method"] as? String == "disarm"
          {
            desktop.input.disarm("remote stop")
          }
          continuation.yield((data, desktop.input.epoch))
        }
        desktop.input.disarm("controller disconnected")
        continuation.finish()
      }
    }
    Task { @MainActor in
      for await (data, receivedGeneration) in stream {
        var id: Any = NSNull()
        let atStart = desktop.input.dispatchCount
        do {
          guard let request = try JSONSerialization.jsonObject(with: data) as? Object,
            request["jsonrpc"] as? String == "2.0", let method = request["method"] as? String,
            let requestID = request["id"] as? Int
          else { throw Failure("invalid JSON-RPC request") }
          id = requestID
          let p = request["params"] as? Object ?? [:]
          let result: Object
          switch method {
          case "hello", "health": result = desktop.health()
          case "arm":
            try desktop.arm(p, expected: receivedGeneration)
            result = desktop.health()
          case "finalEvidence": result = try await desktop.finalEvidence(p)
          case "admit":
            guard !desktop.evidenceOnly else {
              throw Failure("evidence-only helper cannot dispatch")
            }
            try desktop.check()
            try desktop.checkSensitiveFocus()
            guard p["generation"] as? Int == desktop.epoch, let nonce = p["nonce"] as? String,
              UUID(uuidString: nonce) != nil
            else { throw Failure("stale external admission") }
            try desktop.input.bindAction(
              nonce, p["primitive"] as? String ?? "external", epoch: desktop.epoch)
            if let until = p["expires"] as? Double, Date().timeIntervalSince1970 * 1000 >= until {
              throw Failure("expired external admission")
            }
            try desktop.input.dispatch(desktop.epoch, snapshot: desktop.snapshotID) {}
            result = ["admitted": true]
          case "gate":
            try desktop.input.checkSetupAssistant()
            try desktop.check()
            try desktop.checkSensitiveFocus()
            result = ["ready": true]
          case "draftEvidence":
            guard let s = try desktop.state(), p["app"] as? String == s.bundle else {
              throw Failure("draft surface changed")
            }
            result = try await desktop.draft("draftRead", p, s)
          case "messagePreview", "messageResult": result = try desktop.message(method, p)
          case "watch":
            try desktop.check()
            if p["connectorOnly"] as? Bool == true { desktop.suspendRecording() }
            result = desktop.stamp()
          case "awaitChange": result = try await desktop.awaitChange(p)
          case "observe":
            desktop.startRecording()
            result = try await desktop.capture(save: true, pixels: p["pixels"] as? Bool ?? true)
          case "act": result = try await desktop.act(p)
          case "disarm":
            let folder = desktop.folder
            desktop.close()
            try await desktop.recorder.flush()
            let files =
              try folder.map { directory in
                try FileManager.default.contentsOfDirectory(atPath: directory.path).filter { name in
                  name.hasSuffix(".mp4")
                    && ((try? directory.appendingPathComponent(name).resourceValues(forKeys: [
                      .fileSizeKey
                    ]).fileSize) ?? 0) > 0
                }.sorted()
              } ?? []
            result = ["segments": files]
          default: throw Failure("unknown method")
          }
          emit(["jsonrpc": "2.0", "id": id, "result": result])
        } catch {
          var data: Object = ["nativeDispatches": desktop.input.dispatchCount - atStart]
          let message: String
          if let pause = error as? InputPause {
            let source = pause.source
            data["inputSource"] = source
            message = pause.reason + " · " + source
          } else {
            message = error.localizedDescription
          }
          emit([
            "jsonrpc": "2.0", "id": id,
            "error": ["code": -32000, "message": message, "data": data],
          ])
        }
      }
      desktop.close()
      exit(0)
    }
    withExtendedLifetime(console) { RunLoop.main.run() }
  }
}
