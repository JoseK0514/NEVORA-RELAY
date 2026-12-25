import XCTest
@testable import Relay

/// The board keeps up with the stream. The same cases as web/test/live.test.ts.
@MainActor
final class BoardReadsTests: XCTestCase {
    /// A server with a number of tickets, and a screen that shows what `BoardReads` lets through.
    @MainActor private final class Kitchen {
        var tickets = 1
        var down = false
        var slow: Duration = .zero
        private(set) var reads = 0
        private(set) var cutShort = 0
        private(set) var screen = 0
        let board = BoardReads(settle: .milliseconds(20), longestSettle: .milliseconds(60), firstPause: .milliseconds(40), longestPause: .milliseconds(80))

        init() {
            board.read = { [unowned self] in try await self.load() }
        }

        func load() async throws {
            let turn = board.ask()
            reads += 1
            if down { throw APIError.unreachable }
            // An answer says what was true when it was asked for.
            let answer = tickets
            do { try await Task.sleep(for: slow) } catch {
                cutShort += 1
                throw error
            }
            if board.show(turn) { screen = answer }
        }

        func newTicket() {
            tickets += 1
            board.need()
        }
    }

    private func wait(_ milliseconds: Int) async { try? await Task.sleep(for: .milliseconds(milliseconds)) }

    /// Waits for something that happens on its own, for as long as a busy machine may need.
    private func eventually(_ what: String, _ condition: () -> Bool) async {
        for _ in 0 ..< 300 where !condition() { await wait(10) }
        XCTAssertTrue(condition(), what)
    }

    func testAFailedReadIsTriedAgainUntilOneSucceeds() async {
        let kitchen = Kitchen()
        kitchen.down = true
        kitchen.newTicket()
        await eventually("it goes on trying") { kitchen.reads >= 3 }
        XCTAssertTrue(kitchen.board.failing, "the board is old and must not be called live")
        kitchen.down = false
        await eventually("the ticket is on the board") { kitchen.screen == 2 }
        XCTAssertFalse(kitchen.board.failing)
        XCTAssertFalse(kitchen.board.behind)
        let reads = kitchen.reads
        await wait(150)
        XCTAssertEqual(kitchen.reads, reads, "nothing is read once the board is up to date")
    }

    func testAChangeReportedBeforeTheConnectionDroppedIsReadWhenItIsBack() async {
        let kitchen = Kitchen()
        kitchen.newTicket()
        kitchen.board.stop()
        await wait(80)
        XCTAssertEqual(kitchen.reads, 0)
        XCTAssertTrue(kitchen.board.behind)
        kitchen.board.resume()
        await eventually("the ticket is on the board") { kitchen.screen == 2 }
        kitchen.board.resume()
        await wait(60)
        XCTAssertEqual(kitchen.reads, 1, "a connection that comes back to an up-to-date board reads nothing")
    }

    func testAReconnectDoesNotWaitForTheNextTry() async {
        let slow = BoardReads(settle: .milliseconds(5), firstPause: .seconds(60), longestPause: .seconds(60))
        var tries = 0
        slow.read = {
            tries += 1
            throw APIError.unreachable
        }
        slow.need()
        await eventually("the first try") { tries == 1 && slow.failing }
        slow.resume()
        await eventually("the second try, at once") { tries == 2 }
        slow.stop()
    }

    func testASuccessfulReadByHandEndsTheWaitForTheNextTry() async {
        let slow = BoardReads(settle: .milliseconds(5), firstPause: .seconds(60), longestPause: .seconds(60))
        var tries = 0
        slow.read = {
            tries += 1
            throw APIError.unreachable
        }
        slow.need()
        await eventually("the first try") { tries == 1 && slow.failing }
        XCTAssertTrue(slow.show(slow.ask()))
        XCTAssertFalse(slow.failing)
        slow.need()
        await eventually("the next change is read at once") { tries == 2 }
        slow.stop()
    }

    func testUnderASteadyStreamAReadIsNeverCutShortAndOneFollowsIt() async {
        let kitchen = Kitchen()
        kitchen.slow = .milliseconds(60)
        for _ in 0 ..< 25 {
            kitchen.newTicket()
            await wait(10)
        }
        XCTAssertGreaterThan(kitchen.screen, 1, "the board keeps up while the events go on")
        await eventually("the last change is on the board") { kitchen.screen == 26 }
        XCTAssertEqual(kitchen.cutShort, 0)
        XCTAssertLessThan(kitchen.reads, 15, "a burst is read once, not once for each event")
    }

    func testTheStepsOfOneBurstAreReadTogetherWhenItEnds() async {
        var read = 0
        let board = BoardReads(settle: .milliseconds(300), longestSettle: .seconds(60))
        board.read = {
            read += 1
            _ = board.show(board.ask())
        }
        for _ in 0 ..< 8 {
            board.need()
            await wait(80)
        }
        XCTAssertEqual(read, 0, "a burst that goes on is not read half-way")
        await eventually("it is read when it ends") { read == 1 }
        await wait(400)
        XCTAssertEqual(read, 1)
        board.stop()
    }

    func testAnOlderAnswerNeverReplacesANewerOne() {
        let board = BoardReads()
        let first = board.ask(), second = board.ask()
        XCTAssertTrue(board.show(second))
        XCTAssertFalse(board.show(first))
        // After a recovery, an answer still on its way is from before it.
        let late = board.ask()
        board.discard()
        XCTAssertFalse(board.show(late))
        XCTAssertTrue(board.show(board.ask()))
    }

    func testAnAnswerAskedForBeforeTheChangeIsNotEnough() {
        let board = BoardReads()
        let early = board.ask()
        board.need()
        XCTAssertTrue(board.show(early))
        XCTAssertTrue(board.behind)
        XCTAssertTrue(board.show(board.ask()))
        XCTAssertFalse(board.behind)
        board.stop()
    }

    func testReadingEndsWhenTheSessionDoesAndForgettingLeavesNothingToRead() async {
        let kitchen = Kitchen()
        kitchen.board.failed = { _ in false }
        kitchen.down = true
        kitchen.newTicket()
        await eventually("one try") { kitchen.reads == 1 }
        await wait(150)
        XCTAssertEqual(kitchen.reads, 1)
        kitchen.board.forget()
        XCTAssertFalse(kitchen.board.behind)
        XCTAssertFalse(kitchen.board.failing)
    }
}
