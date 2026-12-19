import Carbon
import Cocoa

extension Desktop {
  func browser(_ p: Object) throws -> Object {
    guard let app = p["app"] as? String, ["com.apple.Safari", "com.google.Chrome"].contains(app),
      let current = try state(), current.bundle == app
    else { throw Failure("browser focus changed") }
    let safari = app == "com.apple.Safari"
    let tab = safari ? "current tab of front window" : "active tab of front window"
    let verb = p["verb"] as? String
    let operation: String
    var argument = ""
    switch verb {
    case "url": operation = "return URL of " + tab
    case "navigate":
      guard let value = p["url"] as? String, let url = URL(string: value), url.scheme == "https",
        url.user == nil, url.password == nil
      else { throw Failure("invalid report URL") }
      argument = value
      operation =
        "ignoring application responses\nset URL of " + tab + " to inputValue\nend ignoring"
    case "links":
      guard let expected = p["index"] as? String else { throw Failure("missing index URL") }
      argument = expected
      let js =
        "JSON.stringify(Array.from(document.links).slice(0,500).map(a=>({url:a.href,title:a.innerText})))"
      let query =
        safari
        ? "do JavaScript \"" + js + "\" in " + tab : "execute " + tab + " javascript \"" + js + "\""
      operation = "if URL of " + tab + " is not inputValue then return \"[]\"\nreturn " + query
    default: throw Failure("unknown browser operation")
    }
    let source =
      "on cu(inputValue)\nwith timeout of 5 seconds\ntell application id \"" + app + "\"\n"
      + operation + "\nend tell\nend timeout\nend cu"
    guard let script = NSAppleScript(source: source) else {
      throw Failure("cannot prepare browser operation")
    }
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kASAppleScriptSuite), eventID: AEEventID(kASSubroutineEvent),
      targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID),
      transactionID: AETransactionID(kAnyTransactionID))
    event.setParam(NSAppleEventDescriptor(string: "cu"), forKeyword: AEKeyword(keyASSubroutineName))
    let args = NSAppleEventDescriptor.list()
    args.insert(NSAppleEventDescriptor(string: argument), at: 1)
    event.setParam(args, forKeyword: AEKeyword(keyDirectObject))
    var error: NSDictionary?
    try check()
    guard script.compileAndReturnError(&error) else { throw Failure("browser handler unavailable") }
    let output =
      verb == "navigate"
      ? try input.dispatch(
        epoch, snapshot: snapshotID, perform: { script.executeAppleEvent(event, error: &error) })
      : script.executeAppleEvent(event, error: &error)
    guard error == nil else {
      throw Failure(
        "browser operation unavailable; check Automation and browser JavaScript permission")
    }
    try check()
    return ["value": output.stringValue ?? ""]
  }
}
