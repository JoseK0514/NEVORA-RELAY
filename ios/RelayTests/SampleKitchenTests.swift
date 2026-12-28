#if DEBUG || RELAY_SAMPLES
import XCTest
@testable import Relay

final class SampleKitchenTests: XCTestCase {
    private func pair(_ owner: String = "empty.new@relay.example.test", _ lunch: String = "lunch.sol@relay.example.test") throws -> String {
        let logins = ["empty": ["email": owner, "password": UUID().uuidString],
                      "orders": ["email": lunch, "password": UUID().uuidString]]
        return String(decoding: try JSONSerialization.data(withJSONObject: logins), as: UTF8.self)
    }

    func testPresetSizesAndFreshState() throws {
        let logins = try XCTUnwrap(SampleAccount.decode(pair()))
        XCTAssertEqual(logins.count, 2)
        XCTAssertNotEqual(logins["empty"]?.email, logins["orders"]?.email)
        XCTAssertNil(SampleSignIn().selection)
        var form = SampleSignIn()
        form.choose(.orders)
        XCTAssertFalse(form.manual)
        form.choose(nil)
        XCTAssertTrue(form.manual)
        XCTAssertNil(form.selection)
        XCTAssertNil(SampleAccount.orders.login(for: nil))
    }

    func testOnlyTheTwoDedicatedTrialIdentitiesCanBeSelected() throws {
        XCTAssertNil(SampleAccount.decode("{}"))
        XCTAssertNil(SampleAccount.decode("invalid"))
        XCTAssertNil(SampleAccount.decode(try pair("empty.new@example.org")))
        XCTAssertNil(SampleAccount.decode(try pair("empty.new@elsewhere@relay.example.test")))
        XCTAssertNil(SampleAccount.decode(try pair("lunch.sol@relay.example.test")))
        XCTAssertNil(SampleAccount.decode(try pair("empty.new@relay.example.test", "empty.new@relay.example.test")))
        XCTAssertNil(SampleAccount.decode(try pair("empty.new@relay.example.test", "lunch.abc@relay.example.test.evil")))
    }
}
#endif
