import Foundation

/// Keeps the board on screen as new as the last change the stream reported. The same rules as
/// web/src/live.ts.
///
/// Snapshots are numbered as they are asked for, so a slow answer never replaces a newer one. A
/// reported change needs a snapshot asked for after it: the board is read, one read at a time and
/// each to its end, until one of those is shown. A read that fails is tried again after a pause.
@MainActor
final class BoardReads {
    /// Reads the board and shows it, with `ask` and `show`.
    var read: () async throws -> Void = {}
    /// Told of a read that failed. Answers whether to try again.
    var failed: (Error) -> Bool = { _ in true }

    /// Changes that arrive together are read once, this long after the last of them, so that a
    /// ticket's half-finished steps don't flash by, but never later than `longestSettle` after the
    /// first: a steady stream must not hold the board back.
    private let settle: Duration
    private let longestSettle: Duration
    /// The wait after a failed read: twice as long each time, up to the longest.
    private let firstPause: Duration
    private let longestPause: Duration

    private var asked = 0
    private var shown = 0
    /// The first snapshot asked for after the last reported change.
    private var needed = 0
    /// Reads that failed in a row.
    private var failures = 0
    private var reader: Task<Void, Never>?
    private var pausing = false
    /// When the read that is waiting for a burst to end has to go ahead. Nil while nothing waits for that.
    private var readBy: ContinuousClock.Instant?

    init(settle: Duration = .milliseconds(120), longestSettle: Duration = .milliseconds(500), firstPause: Duration = .milliseconds(500), longestPause: Duration = .seconds(10)) {
        self.settle = settle
        self.longestSettle = longestSettle
        self.firstPause = firstPause
        self.longestPause = longestPause
    }

    /// The stream reported a change that the board on screen does not hold yet.
    var behind: Bool { shown < needed }
    /// The board is known to be old, and reading it does not work.
    var failing: Bool { behind && failures > 0 }

    /// The number of a snapshot that is about to be asked for.
    func ask() -> Int {
        asked += 1
        return asked
    }

    /// Whether the answer to `turn` may be shown: not when a newer one was.
    func show(_ turn: Int) -> Bool {
        guard turn > shown else { return false }
        shown = turn
        failures = 0
        // Reads work again, so there is nothing to wait for. This one may still have been asked for
        // before the last change.
        if pausing {
            stop()
            if behind { start(after: settle) }
        }
        return true
    }

    /// The stream reported a change. A read in progress goes on, and another follows it.
    func need() {
        needed = asked + 1
        if reader == nil {
            start(after: settle)
        } else if let readBy {
            start(after: min(settle, max(ContinuousClock.now.duration(to: readBy), .zero)), readBy: readBy)
        }
    }

    /// The stream is up again. What it reported before it dropped is not reported again.
    func resume() {
        if behind, reader == nil || pausing { start(after: .zero) }
    }

    /// Answers still on their way are from before now and are not shown.
    func discard() { shown = asked }

    func stop() {
        reader?.cancel()
        reader = nil
        pausing = false
        readBy = nil
    }

    /// Nothing is held any more, so nothing is old.
    func forget() {
        stop()
        discard()
        needed = shown
        failures = 0
    }

    private var pause: Duration { min(firstPause * (1 << min(failures - 1, 10)), longestPause) }

    private func start(after wait: Duration, readBy limit: ContinuousClock.Instant? = nil) {
        stop()
        readBy = limit ?? .now + longestSettle
        reader = Task { [weak self] in await self?.run(after: wait) }
    }

    private func run(after wait: Duration) async {
        var wait = wait
        while behind {
            pausing = failures > 0
            if pausing { readBy = nil } else if readBy == nil { readBy = .now + longestSettle }
            try? await Task.sleep(for: wait)
            // Whoever cancelled this has already taken its place or put it away.
            if Task.isCancelled { return }
            pausing = false
            readBy = nil
            // Another read, such as the one after an action, may have made it good meanwhile.
            guard behind else { break }
            do {
                try await read()
                if Task.isCancelled { return }
            } catch {
                if Task.isCancelled { return }
                failures += 1
                guard failed(error) else { break }
                if Task.isCancelled { return }
            }
            wait = failures > 0 ? pause : settle
        }
        reader = nil
    }
}
