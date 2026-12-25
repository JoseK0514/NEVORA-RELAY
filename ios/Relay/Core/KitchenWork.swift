import Foundation

// How the kitchen screens put a ticket's portions together. Nothing here changes what the server
// holds or what is sent to it: every portion is still its own action. This only decides which
// portions are read as one row, and what the totals across open tickets are.

extension Portion {
    /// Two portions with the same key are the same food, made the same way: same item, size,
    /// quantity, modifiers and note. Anything that differs keeps them apart, so "Burger" and
    /// "Burger, no onion" are never added together.
    var preparationKey: String {
        var parts = [itemName, variationName ?? "", quantity]
        parts += modifiers.map { "\($0.name)\u{1E}\($0.quantity)" }
        parts.append("\u{1D}" + (note?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""))
        return parts.joined(separator: "\u{1F}")
    }

    /// The item as the kitchen names it: "Burger", "Burger (Large)", "Brisket · 0.25".
    var displayName: String {
        var text = itemName
        if let variation = variationName, !variation.isEmpty { text += " (\(variation))" }
        if quantity != "1" { text += " · \(Quantity.display(quantity))" }
        return text
    }

    /// The note, when there is one worth showing.
    var shownNote: String? {
        guard let text = note?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }
}

enum KitchenWork {
    static let pendingStates: Set<String> = ["queued", "preparing"]

    /// One portion's work at one of the reader's stations.
    struct Entry: Equatable, Identifiable {
        let portion: Portion
        let task: Portion.Task
        var id: String { task.id }
    }

    /// One row on a station ticket: identical portions whose work at this station is at the same
    /// step. Starting one of two splits the row in two; finishing both joins them again.
    struct StationGroup: Equatable, Identifiable {
        let id: String
        let state: String
        let stationId: String
        let stationLabel: String
        let entries: [Entry]

        var portion: Portion { entries[0].portion }
        var count: Int { entries.count }
    }

    /// A ticket is late once it has waited the restaurant's target time, and badly late at twice that.
    static let defaultTargetMinutes = 10

    enum Wait: Equatable { case onTime, late, veryLate }

    static func wait(minutes: Int, target: Int) -> Wait {
        let target = max(1, target)
        return minutes >= target * 2 ? .veryLate : minutes >= target ? .late : .onTime
    }

    /// The portions whose Start the reader may still take back, by the server's clock. The server
    /// offers it to the person who tapped Start, for a short time, while no other station has
    /// started the portion, and decides again when the undo arrives.
    static func undoable(_ entries: [Entry], serverNow: Date) -> [Entry] {
        entries.filter { entry in
            guard entry.task.state == "preparing", let until = entry.task.undoStartUntil else { return false }
            return until > serverNow
        }
    }

    /// The reader's rows for a ticket, in ticket order.
    static func stationGroups(_ order: BoardOrder) -> [StationGroup] {
        var keys: [String] = []
        var byKey: [String: [Entry]] = [:]
        for portion in order.portions {
            for task in portion.tasks where task.mine {
                let key = [
                    portion.preparationKey, task.stationId, task.state,
                    portion.isRemake ? "remake:\(portion.remakeReason ?? "")" : "", portion.hasOpenChange ? "changed" : "",
                ].joined(separator: "\u{1C}")
                if byKey[key] == nil { keys.append(key) }
                byKey[key, default: []].append(Entry(portion: portion, task: task))
            }
        }
        return keys.compactMap { key in
            guard let entries = byKey[key], let first = entries.first else { return nil }
            return StationGroup(id: key, state: first.task.state, stationId: first.task.stationId, stationLabel: first.task.stationLabel, entries: entries)
        }
    }

    /// True when the reader works more than one station on this ticket, so rows name their station.
    static func spansStations(_ groups: [StationGroup]) -> Bool {
        Set(groups.map(\.stationId)).count > 1
    }

    /// How many of one preparation the reader's stations still have to finish, over every open ticket.
    struct Total: Equatable, Identifiable {
        let key: String
        let portion: Portion
        let count: Int
        var id: String { key }
    }

    /// Totals of what is not finished yet at the reader's stations. A portion counts once, however
    /// many of the reader's stations it passes through. Different modifiers or notes are different
    /// rows. Oldest ticket's items come first, so the strip does not reshuffle as tickets arrive.
    static func totals(_ orders: [BoardOrder]) -> [Total] {
        var keys: [String] = []
        var counts: [String: Int] = [:]
        var sample: [String: Portion] = [:]
        for order in orders where order.readiness != "handed_off" {
            for portion in order.portions where isPendingForReader(portion) {
                let key = portion.preparationKey
                if counts[key] == nil {
                    keys.append(key)
                    sample[key] = portion
                }
                counts[key, default: 0] += 1
            }
        }
        return keys.compactMap { key in
            guard let portion = sample[key], let count = counts[key] else { return nil }
            return Total(key: key, portion: portion, count: count)
        }
    }

    /// Whether a ticket holds any of the unfinished work a total counts.
    static func contributes(_ order: BoardOrder, to key: String) -> Bool {
        order.readiness != "handed_off" && order.portions.contains { $0.preparationKey == key && isPendingForReader($0) }
    }

    private static func isPendingForReader(_ portion: Portion) -> Bool {
        portion.tasks.contains { $0.mine && pendingStates.contains($0.state) }
    }

    /// What a station still owes an order, for the pass: "2 Burger at Assembly".
    struct Missing: Equatable, Identifiable {
        struct Item: Equatable {
            let name: String
            let count: Int
        }

        let stationId: String
        let stationLabel: String
        let items: [Item]
        var id: String { stationId }
    }

    /// Every station that has not finished its part of the order, and what it still has to finish.
    static func missing(_ order: BoardOrder) -> [Missing] {
        var stations: [String] = []
        var labels: [String: String] = [:]
        var names: [String: [String]] = [:]
        var counts: [String: [String: Int]] = [:]
        for portion in order.portions {
            for task in portion.tasks where pendingStates.contains(task.state) {
                if labels[task.stationId] == nil {
                    stations.append(task.stationId)
                    labels[task.stationId] = task.stationLabel
                }
                let name = portion.displayName
                if counts[task.stationId]?[name] == nil { names[task.stationId, default: []].append(name) }
                counts[task.stationId, default: [:]][name, default: 0] += 1
            }
        }
        return stations
            .map { id in
                Missing(stationId: id, stationLabel: labels[id] ?? "",
                        items: (names[id] ?? []).map { Missing.Item(name: $0, count: counts[id]?[$0] ?? 0) })
            }
            .sorted { $0.stationLabel.localizedStandardCompare($1.stationLabel) == .orderedAscending }
    }

    /// Where a ticket stands on the board. What a ticket says is always the server's latest; where it
    /// stands changes only at a calm moment.
    struct Place: Equatable, Identifiable {
        let order: BoardOrder
        /// No longer on the board: its place is held, with nothing in it to press.
        let gone: Bool
        var id: String { order.id }
    }

    /// The places for what is on the board now, moving nothing that was there `before`: a ticket that
    /// left keeps its place empty, one that moved up the list stays where it was, and new ones go last.
    static func places(before: [Place], now: [BoardOrder]) -> [Place] {
        // Nothing left standing to hold still.
        if !now.isEmpty, before.allSatisfy(\.gone) { return settled(now) }
        var latest: [String: BoardOrder] = [:]
        for order in now { latest[order.id] = order }
        let held = before.map { place -> Place in
            let fresh = latest.removeValue(forKey: place.id)
            return Place(order: fresh ?? place.order, gone: fresh == nil)
        }
        return held + now.filter { latest[$0.id] != nil }.map { Place(order: $0, gone: false) }
    }

    /// Every ticket in its proper place.
    static func settled(_ now: [BoardOrder]) -> [Place] { now.map { Place(order: $0, gone: false) } }

    /// One row on a pass ticket: every portion of the same preparation, whatever step each is at.
    struct PassGroup: Equatable, Identifiable {
        let id: String
        let portions: [Portion]

        var portion: Portion { portions[0] }
        var count: Int { portions.count }
        /// Portions that are cooking or cooked, which is what a remake can be ordered for.
        var remakeable: [Portion] { portions.filter { $0.state == "preparing" || $0.state == "ready" } }
    }

    static func passGroups(_ order: BoardOrder) -> [PassGroup] {
        var keys: [String] = []
        var byKey: [String: [Portion]] = [:]
        for portion in order.portions {
            let key = [
                portion.preparationKey, portion.isRemake ? "remake:\(portion.remakeReason ?? "")" : "", portion.hasOpenChange ? "changed" : "",
            ].joined(separator: "\u{1C}")
            if byKey[key] == nil { keys.append(key) }
            byKey[key, default: []].append(portion)
        }
        return keys.compactMap { key in byKey[key].map { PassGroup(id: key, portions: $0) } }
    }

    /// One run of a ticket through the kitchen, or its handoff.
    struct Trip: Equatable {
        let generation: Int
        /// "original" or "replacement". Nil from an older server, where every run after the first
        /// was a replacement.
        let kind: String?

        var isReplacement: Bool { kind.map { $0 == "replacement" } ?? (generation > 1) }
    }

    /// What a run is called: nothing for the order's first; "Later items" for food the POS released
    /// after the first part was handed off; "Replacement", then "Replacement 2", for food made again.
    /// `all` holds the ticket's other runs or handoffs, among which replacements are counted.
    static func tripName(_ trip: Trip, among all: [Trip]) -> String? {
        guard trip.isReplacement else { return trip.generation > 1 ? String(localized: "Later items") : nil }
        let number = all.filter { $0.isReplacement && $0.generation < trip.generation }.count + 1
        return number > 1 ? String(localized: "Replacement \(number)") : String(localized: "Replacement")
    }

    // MARK: What a sheet may still send

    /// Whether a decision may be sent, going by the ticket on the board now.
    enum DecisionCheck: Equatable {
        case send(version: Int, changeId: String)
        /// The item changed again: this is the change that is open now, and nobody has decided about it yet.
        case changed(BoardOrder.Change)
        /// The portion was remade meanwhile, though its change is still open.
        case remade
        /// Someone else decided, or the change went away.
        case closed
    }

    /// A decision carries the version of the ticket on the board `now`, and the id its change has
    /// there, so an update to another item does not refuse it. It is sent only about what the person
    /// read: `change`, on the ticket as they last `saw` it.
    static func decisionCheck(now: BoardOrder?, saw: BoardOrder, change: BoardOrder.Change, decision: String) -> DecisionCheck {
        guard let now else { return .closed }
        func holds(_ order: BoardOrder) -> Bool { order.portions.contains { $0.attemptId == change.attemptId } }
        let same = now.changes.first { isSame($0, change) }
        if let same, same.allowedDecisions.contains(decision) {
            if change.attemptId != nil, holds(saw), !holds(now) { return .remade }
            return .send(version: now.version, changeId: same.id)
        }
        let newer = same ?? now.changes.first { $0.id == change.id } ?? now.changes.first { sameItem($0, change) }
        guard let newer, newer.allowedDecisions.contains(decision) else { return .closed }
        return .changed(newer)
    }

    /// An update to another item makes the server list a change again under a new id, saying the same.
    private static func isSame(_ a: BoardOrder.Change, _ b: BoardOrder.Change) -> Bool {
        a.kind == b.kind && a.summary == b.summary && a.newModifiers == b.newModifiers && a.newNote == b.newNote && (a.id == b.id || sameItem(a, b))
    }

    private static func sameItem(_ a: BoardOrder.Change, _ b: BoardOrder.Change) -> Bool {
        b.attemptId != nil ? a.attemptId == b.attemptId : a.attemptId == nil && b.orderLineId != nil && a.orderLineId == b.orderLineId
    }

    /// Whether a replacement may be sent, going by the ticket on the board now.
    enum ReplacementCheck: Equatable {
        case send(version: Int)
        /// The order changed after the person last saw it. A replacement answers these too, so they
        /// have to be read first.
        case changed([BoardOrder.Change])
        /// The ticket went back to the kitchen meanwhile.
        case reopened
    }

    /// A ticket that has left the board is judged by the server, by the version it was last seen with.
    static func replacementCheck(now: BoardOrder?, saw: BoardOrder) -> ReplacementCheck {
        guard let now else { return .send(version: saw.version) }
        guard now.run?.id == saw.run?.id else { return .reopened }
        let changes = now.changes.filter { change in !saw.changes.contains { isSame(change, $0) } }
        return changes.isEmpty ? .send(version: now.version) : .changed(changes)
    }
}
