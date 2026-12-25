import Foundation

/// Which tickets are new to the people at this screen. A new one makes a sound once and carries a
/// mark until somebody starts something on it, or two minutes pass.
struct Arrivals: Equatable {
    static let markSeconds: TimeInterval = 120
    /// A ticket that has been off the board this long is not coming back.
    private static let remember: TimeInterval = 18 * 60 * 60

    /// Every ticket that was on this board, and when it was last there. A ticket that comes back after
    /// a lost connection, or because a Hand off was undone, is not new.
    private var seen: [String: Date] = [:]
    /// The new ones, and when each came.
    private var marked: [String: Date] = [:]
    /// The stations the board showed. Nil before the first board.
    private var stations: [String]?

    /// Takes in what the board shows now, in full, and answers the tickets that have just come.
    /// The first board brings none, and neither does the first one for somebody with other stations:
    /// their tickets were already there. `done` are the ones handed off, which are known and not new:
    /// one of them comes back when somebody undoes a Hand off.
    mutating func note(_ orders: [BoardOrder], done: [BoardOrder] = [], stations now: [String], at time: Date) -> [BoardOrder] {
        let first = stations != now
        stations = now
        let came = first ? [] : orders.filter { seen[Self.key($0)] == nil }
        for order in orders + done { seen[Self.key(order)] = time }
        seen = seen.filter { time.timeIntervalSince($0.value) < Self.remember }
        for order in came where !Self.begun(order) { marked[Self.key(order)] = time }
        // Once somebody has begun, or the ticket has left, the mark does not come back.
        let waiting = Set(orders.filter { !Self.begun($0) }.map(Self.key))
        marked = marked.filter { waiting.contains($0.key) && time.timeIntervalSince($0.value) < Self.markSeconds }
        return came
    }

    /// Somebody at this screen is sending a replacement for this order. It is new to the stations, not
    /// to them. Said before it is sent, because the board can show it before the answer is here.
    mutating func opening(replacementFor order: BoardOrder, at time: Date) { seen[Self.nextKey(order)] = time }

    /// The server refused it. If somebody else opened one meanwhile, that one is new here.
    mutating func refused(replacementFor order: BoardOrder) { seen[Self.nextKey(order)] = nil }

    func isNew(_ order: BoardOrder, at time: Date) -> Bool {
        guard let came = marked[Self.key(order)] else { return false }
        return time.timeIntervalSince(came) < Self.markSeconds && !Self.begun(order)
    }

    /// When the next mark goes away by itself.
    func nextEnd(after time: Date) -> Date? {
        marked.values.map { $0.addingTimeInterval(Self.markSeconds) }.filter { $0 > time }.min()
    }

    /// One trip of an order through the kitchen. A replacement, or food released after the first part
    /// was handed off, is new work; an order that was held and is now released is the same ticket.
    private static func key(_ order: BoardOrder) -> String { "\(order.id)#\(order.run?.generation ?? 1)" }
    private static func nextKey(_ order: BoardOrder) -> String { "\(order.id)#\((order.run?.generation ?? 1) + 1)" }

    private static func begun(_ order: BoardOrder) -> Bool {
        order.portions.contains { $0.tasks.contains { $0.state != "queued" } }
    }
}
