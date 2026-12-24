import XCTest
@testable import Relay

/// A sign-in or a device pairing has to outlive the app being closed, so the keychain must
/// really keep what it is given. This fails on a build that has no keychain access.
final class KeychainTests: XCTestCase {
    private let key = "relay.test.roundtrip"

    override func tearDown() {
        Keychain.set(nil, for: key)
        super.tearDown()
    }

    func testAValueIsKeptReplacedAndRemoved() {
        XCTAssertTrue(Keychain.set("first", for: key), "the keychain accepts a value")
        XCTAssertEqual(Keychain.get(key), "first")
        XCTAssertTrue(Keychain.set("second", for: key))
        XCTAssertEqual(Keychain.get(key), "second", "a new value replaces the old one")
        XCTAssertTrue(Keychain.set(nil, for: key))
        XCTAssertNil(Keychain.get(key), "a removed value is gone")
    }
}
