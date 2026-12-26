import XCTest
@testable import Relay

/// Face ID before Relay opens: when it asks, what it covers, and that nobody is locked out by it.
@MainActor
final class AppLockTests: XCTestCase {
    private final class Check: OwnerCheck {
        var kind = OwnerCheckKind.faceID
        var answer = OwnerCheckResult.confirmed
        var asked = 0
        func confirm(_ reason: String) async -> OwnerCheckResult {
            asked += 1
            return answer
        }
    }

    private final class Memory: LockMemory {
        var account: String?
        init(_ account: String?) { self.account = account }
    }

    private final class Clock { var now: TimeInterval = 0 }

    private let check = Check()
    private let clock = Clock()

    private func lock(_ memory: Memory) -> AppLock {
        let clock = clock
        return AppLock(check: check, memory: memory, clock: { clock.now })
    }

    func testItIsOnOnlyAfterACheckThatWentWell() async {
        let memory = Memory(nil)
        let lock = lock(memory)
        check.answer = .notConfirmed
        var result = await lock.turnOn(for: "mia", reason: "")
        XCTAssertEqual(result, .notConfirmed)
        XCTAssertFalse(lock.isOn)
        XCTAssertNil(memory.account)
        check.answer = .confirmed
        result = await lock.turnOn(for: "mia", reason: "")
        XCTAssertEqual(result, .confirmed)
        XCTAssertTrue(lock.isOn)
        XCTAssertEqual(memory.account, "mia")
        XCTAssertNil(lock.cover, "whoever turned it on goes on working")
    }

    func testAColdStartIsLockedBeforeAnythingIsShown() async {
        let lock = lock(Memory("mia"))
        lock.started(signedIn: true, paired: false)
        XCTAssertEqual(lock.cover, .locked)
        await lock.unlockIfDue(reason: "")
        XCTAssertNil(lock.cover)
    }

    func testWithoutASessionOrTheChoiceNothingIsLocked() {
        for (memory, signedIn) in [(Memory("mia"), false), (Memory(nil), true)] {
            let lock = lock(memory)
            lock.started(signedIn: signedIn, paired: false)
            XCTAssertNil(lock.cover)
        }
    }

    func testAPairedDeviceNeverHasIt() async {
        let memory = Memory("mia")
        let lock = lock(memory)
        lock.started(signedIn: true, paired: true)
        XCTAssertNil(lock.cover)
        XCTAssertNil(memory.account)
        _ = await lock.turnOn(for: "mia", reason: "")
        lock.belongs(to: "mia", paired: true)
        XCTAssertFalse(lock.isOn)
    }

    func testItCoversAtOnceAndAsksAfterAMinuteAway() async {
        let lock = lock(Memory(nil))
        _ = await lock.turnOn(for: "mia", reason: "")
        lock.leftFront()
        XCTAssertEqual(lock.cover, .away, "the app switcher shows nothing")
        lock.cameToFront()
        XCTAssertNil(lock.cover)

        lock.leftFront()
        lock.wentToBackground()
        clock.now += 59
        lock.cameToFront()
        XCTAssertNil(lock.cover, "a short look elsewhere asks for nothing")

        lock.wentToBackground()
        clock.now += 60
        lock.cameToFront()
        XCTAssertEqual(lock.cover, .locked)
    }

    func testAfterCancelItWaitsForTheButton() async {
        let lock = lock(Memory("mia"))
        lock.started(signedIn: true, paired: false)
        check.answer = .notConfirmed
        await lock.unlockIfDue(reason: "")
        await lock.unlockIfDue(reason: "")
        XCTAssertEqual(check.asked, 1, "it does not ask over and over")
        XCTAssertEqual(lock.cover, .locked)
        check.answer = .confirmed
        await lock.unlock(reason: "")
        XCTAssertNil(lock.cover)
    }

    func testWithoutAPasscodeTheWayOnIsSigningOut() async {
        let memory = Memory("mia")
        let lock = lock(memory)
        lock.started(signedIn: true, paired: false)
        check.answer = .unavailable
        await lock.unlock(reason: "")
        XCTAssertTrue(lock.cannotAsk)
        XCTAssertEqual(lock.cover, .locked, "a passcode that was removed opens nothing")
        lock.forget()
        XCTAssertNil(lock.cover)
        XCTAssertNil(memory.account)
    }

    func testTheChoiceIsOnePersons() async {
        let memory = Memory(nil)
        let lock = lock(memory)
        _ = await lock.turnOn(for: "mia", reason: "")
        lock.sessionEnded()
        XCTAssertFalse(lock.isOn)
        lock.belongs(to: "mia", paired: false)
        XCTAssertTrue(lock.isOn, "the session ran out, and Mia is back")
        lock.sessionEnded()
        lock.belongs(to: "max", paired: false)
        XCTAssertFalse(lock.isOn)
        XCTAssertNil(memory.account)
    }

    func testItCannotBeTurnedOffWhileLocked() {
        let memory = Memory("mia")
        let lock = lock(memory)
        lock.started(signedIn: true, paired: false)
        lock.turnOff()
        XCTAssertEqual(memory.account, "mia")
        XCTAssertEqual(lock.cover, .locked)
    }
}
