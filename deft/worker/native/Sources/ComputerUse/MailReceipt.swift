import Carbon
import Cocoa

/// Read-only Mail dictionary query. Capture IDs before the click and verify
/// exactly one new matching sent item after the compose window disappears.
func sentMailIDs(sender: String, to: String, text: String, subject: String) throws -> [String] {
  let source = """
    on receipts(fromAddress, targetAddress, exactBody, exactSubject)
      set matchedIDs to {}
      with timeout of 4 seconds
        tell application id "com.apple.mail"
          set total to count of messages of sent mailbox
          repeat with i from 1 to (my smaller(total, 40))
            set m to message i of sent mailbox
            if subject of m is exactSubject and (extract address from (sender of m)) is fromAddress then
              if (count of to recipients of m) is 1 and (count of cc recipients of m) is 0 and (count of bcc recipients of m) is 0 then
                if address of to recipient 1 of m is targetAddress and (content of m as text) is exactBody then set end of matchedIDs to {message id of m, subject of m, extract address from (sender of m), address of to recipient 1 of m, content of m as text}
              end if
            end if
          end repeat
        end tell
      end timeout
      return matchedIDs
    end receipts
    on smaller(a, b)
      if a < b then return a
      return b
    end smaller
    """
  guard let script = NSAppleScript(source: source) else {
    throw Failure("Mail receipt reader unavailable")
  }
  let event = NSAppleEventDescriptor(
    eventClass: AEEventClass(kASAppleScriptSuite), eventID: AEEventID(kASSubroutineEvent),
    targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID),
    transactionID: AETransactionID(kAnyTransactionID))
  event.setParam(
    NSAppleEventDescriptor(string: "receipts"), forKeyword: AEKeyword(keyASSubroutineName))
  let args = NSAppleEventDescriptor.list()
  for (i, v) in [sender, to, text, subject].enumerated() {
    args.insert(NSAppleEventDescriptor(string: v), at: i + 1)
  }
  event.setParam(args, forKeyword: AEKeyword(keyDirectObject))
  var err: NSDictionary?
  let result = script.executeAppleEvent(event, error: &err)
  guard err == nil else {
    throw Failure("Mail sent receipt unavailable; check Automation permission")
  }
  guard result.numberOfItems > 0 else { return [] }
  return (1...result.numberOfItems).compactMap { i -> String? in
    guard let row = result.atIndex(i), row.numberOfItems == 5 else { return nil }
    for (index, expected) in [subject, sender, to, text].enumerated() {
      guard let actual = row.atIndex(index + 2)?.stringValue,
        actual.utf8.elementsEqual(expected.utf8)
      else { return nil }
    }
    return row.atIndex(1)?.stringValue
  }.sorted()
}

/// Cross-check Mail's addressing model, including collapsed Cc and Bcc rows.
func checkMailDraft(sender: String, to: String, subject: String, body: String) throws {
  let source = """
    with timeout of 3 seconds
      tell application id "com.apple.mail"
        set drafts to (every outgoing message whose visible is true)
        if (count of drafts) is not 1 then error "ambiguous compose window"
        set m to item 1 of drafts
        if (count of to recipients of m) is not 1 then error "recipient count changed"
        if (count of cc recipients of m) is not 0 then error "Cc present"
        if (count of bcc recipients of m) is not 0 then error "Bcc present"
        if (count of attachments of content of m) is not 0 then error "attachment present"
        return {extract address from (sender of m), address of to recipient 1 of m, subject of m, content of m as text}
      end tell
    end timeout
    """
  var err: NSDictionary?
  guard let result = NSAppleScript(source: source)?.executeAndReturnError(&err), err == nil,
    result.numberOfItems == 4
  else { throw Failure("Mail addressing or attachment state unverifiable") }
  for (i, v) in [sender, to, subject, body].enumerated() {
    guard result.atIndex(i + 1)?.stringValue?.utf8.elementsEqual(v.utf8) == true else {
      throw Failure("Mail dictionary differs from the visible draft")
    }
  }
}
