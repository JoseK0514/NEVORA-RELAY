import Foundation
import os
import Security

/// Secrets stay in the Keychain, available only on this device after first unlock.
enum Keychain {
    private static let service = "com.nevora.relay"

    private static let log = Logger(subsystem: "com.nevora.relay", category: "keychain")

    /// Saves or, with `nil`, removes a secret. Returns whether it is now stored as asked.
    @discardableResult
    static func set(_ value: String?, for key: String) -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
        SecItemDelete(query as CFDictionary)
        guard let value, let data = value.data(using: .utf8) else { return true }
        var attributes = query
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if status != errSecSuccess {
            // Without this the sign-in or pairing would be lost the next time the app starts.
            // The status says why (an unsigned build has no keychain access, for example).
            log.error("Could not save \(key, privacy: .public) to the keychain: status \(status)")
        }
        return status == errSecSuccess
    }

    static func get(_ key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
