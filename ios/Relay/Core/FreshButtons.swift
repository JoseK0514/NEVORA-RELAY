import Foundation

/// Which buttons of a ticket take no tap yet, because a moment ago something else stood there.
///
/// Hand off becomes Undo in the same place, and Start becomes Ready: the second tap of a nervous
/// finger would do the opposite of the first, or the next step. So a button that has just taken the
/// place of another is held for a moment. Nothing about it looks different, and nobody who acts
/// without touching the place (VoiceOver, Switch Control) waits for it.
struct FreshButtons: Equatable {
    /// Longer than the pause between two taps meant as one, shorter than a decision.
    static let seconds: TimeInterval = 0.7

    /// What stands on a ticket: for each place the step it offers, and how many rows there are.
    struct Layout: Equatable {
        var steps: [String: String]
        var rows = 1
    }

    /// Nil until the ticket is on screen. What it shows first took nobody's place.
    private var shown: Layout?
    private var until: [String: Date] = [:]

    /// Takes in what stands there now.
    mutating func note(_ now: Layout, at time: Date) {
        let changed = Self.changed(from: shown, to: now)
        until = until.filter { $0.value > time && now.steps[$0.key] != nil }
        for place in changed { until[place] = time.addingTimeInterval(Self.seconds) }
        shown = now
    }

    /// Whether the button for these places is held. It is from the first moment it is drawn, before
    /// `note` has heard of it.
    func holds(_ places: [String], in now: Layout) -> Bool {
        places.contains { until[$0] != nil } || !Self.changed(from: shown, to: now).isDisjoint(with: places)
    }

    /// When the next button can be used.
    var nextEnd: Date? { until.values.min() }

    mutating func release(at time: Date) { until = until.filter { $0.value > time } }

    /// A row that joined another, or was split off, moved everything under it: then any button may
    /// stand where another was.
    private static func changed(from before: Layout?, to now: Layout) -> Set<String> {
        guard let before, before != now else { return [] }
        guard before.rows == now.rows else { return Set(now.steps.keys) }
        return Set(now.steps.filter { before.steps[$0.key] != $0.value }.keys)
    }
}
