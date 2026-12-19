import Cocoa

extension Desktop {
  func stamp() -> Object {
    ["revision": invalidation.revision, "generation": epoch, "frame": warm?.revision ?? 0]
  }
  func awaitChange(_ seed: Object) async throws -> Object {
    let start = milliseconds()
    let limit = min(1000, max(10, seed["timeoutMs"] as? Int ?? 200))
    while milliseconds() - start < Double(limit) {
      try check()
      if seed["generation"] as? Int != epoch { throw Failure("observation generation changed") }
      if seed["revision"] as? Int != invalidation.revision
        || seed["frame"] as? Int != (warm?.revision ?? 0)
      {
        break
      }
      try await Task.sleep(nanoseconds: 8_000_000)
    }
    var result = stamp()
    result["settleMs"] = milliseconds() - start
    return result
  }
  func launch(_ application: URL, documents: [URL] = []) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      let complete: @Sendable (NSRunningApplication?, Error?) -> Void = { _, err in
        if let err { continuation.resume(throwing: err) } else { continuation.resume() }
      }
      do {
        try input.dispatch(epoch, snapshot: snapshotID) {
          let cfg = NSWorkspace.OpenConfiguration()
          if documents.isEmpty {
            NSWorkspace.shared.openApplication(
              at: application, configuration: cfg, completionHandler: complete)
          } else {
            NSWorkspace.shared.open(
              documents, withApplicationAt: application, configuration: cfg,
              completionHandler: complete)
          }
        }
      } catch { continuation.resume(throwing: error) }
    }
  }
}
