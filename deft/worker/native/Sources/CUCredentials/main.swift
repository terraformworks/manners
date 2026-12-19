import Foundation
import Security

// Private pipe protocol. Exit codes distinguish missing and duplicate items from
// a locked Keychain or denied access. No credential ever appears in an argument.
let args = CommandLine.arguments
var output = stat()
guard fstat(STDOUT_FILENO, &output) == 0, (output.st_mode & S_IFMT) != S_IFREG,
  args.count == 4, args[2].hasPrefix("works.terraform.computer-use."),
  !args[3].isEmpty, isatty(STDOUT_FILENO) == 0
else { exit(2) }
// This command-line helper uses the user's classic local Keychain. The
// per-query no-UI flags only cover the Data Protection Keychain on macOS.
guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { exit(1) }
var query: [String: Any] = [
  kSecClass as String: kSecClassGenericPassword,
  kSecAttrService as String: args[2],
  kSecAttrAccount as String: args[3],
  kSecAttrSynchronizable as String: false,
]
let status: OSStatus
switch args[1] {
case "get":
  query[kSecReturnData as String] = true
  query[kSecMatchLimit as String] = kSecMatchLimitOne
  var result: CFTypeRef?
  status = SecItemCopyMatching(query as CFDictionary, &result)
  if status == errSecSuccess {
    guard let bytes = result as? Data else { exit(1) }
    FileHandle.standardOutput.write(bytes)
  }
case "create":
  guard isatty(STDIN_FILENO) == 0 else { exit(2) }
  let value = FileHandle.standardInput.readDataToEndOfFile()
  guard !value.isEmpty, value.count <= 65536 else { exit(2) }
  query[kSecValueData as String] = value
  status = SecItemAdd(query as CFDictionary, nil)
default: exit(2)
}
switch status {
case errSecSuccess: exit(0)
case errSecItemNotFound: exit(44)
case errSecDuplicateItem: exit(45)
default: exit(1)
}
