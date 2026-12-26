import XCTest
@testable import Relay

/// A build that was not given an address says so. It never talks to a guess.
final class ServerAddressTests: XCTestCase {
    func testAPublicHTTPSAddressIsTaken() {
        XCTAssertEqual(ServerAddress.published("https://api.relay.dev")?.host, "api.relay.dev")
        XCTAssertEqual(ServerAddress.published(" https://www.relay.dev/es/privacy ")?.path, "/es/privacy")
    }

    func testWhatAForgottenConfigurationLeavesBehindIsNotAnAddress() {
        for value in ["", "https://", "https://$(RELAY_API_HOST)", "https://relay.invalid", "http://api.relay.dev", "https://localhost",
                      "https://localhost:4310", "https://127.0.0.1:4310", "https://192.168.1.20", "https://10.0.0.4", "https://[::1]",
                      "https://kitchen", "https://mac.local", "https://api.example.com", "https://relay.test", "https://user:word@api.relay.dev",
                      "https://.dev", "ftp://api.relay.dev"] {
            XCTAssertNil(ServerAddress.published(value), value)
        }
        XCTAssertNil(ServerAddress.published(nil))
    }
}
