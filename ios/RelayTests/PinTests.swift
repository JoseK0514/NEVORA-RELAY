import Foundation
import XCTest
@testable import Relay

/// Typing a PIN on the screen's own keys, and what is said when it is not accepted.
final class PinTests: XCTestCase {
    func testAPinTakesFourToEightDigits() {
        var pin = PinDraft()
        XCTAssertTrue(pin.isEmpty)
        for digit in "482" { XCTAssertTrue(pin.add(digit)) }
        XCTAssertFalse(pin.canSend, "three digits are never a PIN")
        XCTAssertEqual(pin.places, 4, "four places from the start, so nothing moves")
        pin.add("7")
        XCTAssertTrue(pin.canSend)
        for digit in "1359" { XCTAssertTrue(pin.add(digit)) }
        XCTAssertFalse(pin.add("6"), "a ninth digit is not taken")
        XCTAssertEqual(pin.digits, "48271359")
        XCTAssertEqual(pin.places, 8)
    }

    func testOnlyDigitsAreTakenAndTheyCanBeTakenBack() {
        var pin = PinDraft()
        for other in "a -½٣" { XCTAssertFalse(pin.add(other), "\(other)") }
        pin.deleteLast()
        XCTAssertTrue(pin.isEmpty, "nothing to delete is not a mistake")
        for digit in "12" { pin.add(digit) }
        pin.deleteLast()
        XCTAssertEqual(pin.digits, "1")
        pin.clear()
        XCTAssertTrue(pin.isEmpty)
    }

    func testARefusalSaysWhatHappened() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let wrong = PinRefusal(APIError.server(status: 401, code: "INVALID_PIN", message: "That PIN is not right.", reasons: [], retryAfterSeconds: nil), now: now)
        XCTAssertEqual(wrong.words(now: now), "That PIN didn’t match. Try again.")
        XCTAssertEqual(wrong.secondsLeft(now: now), 0, "another try can be sent straight away")
        let offline = PinRefusal(APIError.unreachable, now: now)
        XCTAssertEqual(offline.words(now: now), "Can’t reach the server. Check the connection and try again.")
    }

    func testTooManyWrongTriesCountDownAndEnd() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func limited(_ seconds: Int) -> PinRefusal {
            PinRefusal(APIError.server(status: 429, code: "RATE_LIMITED", message: "", reasons: [], retryAfterSeconds: seconds), now: now)
        }
        XCTAssertEqual(limited(30).words(now: now), "Too many wrong tries. Try again in 30 sec.")
        XCTAssertEqual(limited(30).secondsLeft(now: now.addingTimeInterval(12.4)), 18)
        XCTAssertEqual(limited(30).secondsLeft(now: now.addingTimeInterval(29.9)), 1, "never 0 while there is still a wait")
        XCTAssertEqual(limited(30).secondsLeft(now: now.addingTimeInterval(30)), 0)
        XCTAssertEqual(limited(30).words(now: now.addingTimeInterval(31)), "You can try again now.")
        XCTAssertEqual(limited(61).words(now: now), "Too many wrong tries. Try again in 2 min.", "rounded up, so nobody tries too early")
        XCTAssertEqual(limited(900).words(now: now), "Too many wrong tries. Try again in 15 min.")
    }
}
