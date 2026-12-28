import Foundation

/// First setup in four steps. The server keeps its own finer list of what is done; here the parts that
/// belong together are one step, and the step opens the first part that is not done yet.
struct SetupGroup: Identifiable, Equatable {
    enum Key: String {
        case pos, stations, people, test, recipes, count
    }

    let key: Key
    /// The server's steps in it, in order.
    let steps: [SetupProgress.Step]

    var id: String { key.rawValue }
    var done: Bool { steps.allSatisfy(\.done) }
    var next: SetupProgress.Step? { steps.first { !$0.done } }

    static func == (a: SetupGroup, b: SetupGroup) -> Bool {
        a.key == b.key && a.steps.map(\.key) == b.steps.map(\.key) && a.steps.map(\.done) == b.steps.map(\.done)
    }

    var title: String {
        switch key {
        case .pos: return String(localized: "Connect your POS")
        case .stations: return String(localized: "Set up your stations")
        case .people: return String(localized: "Add your screens and cooks")
        case .test: return String(localized: "Ring up a test order")
        case .recipes: return String(localized: "Write recipes")
        case .count: return String(localized: "Count what you have")
        }
    }

    /// What is left in a step that is not finished, in the order it is done.
    var left: String? {
        guard let next else { return nil }
        switch next.key {
        case "pos_connect": return String(localized: "Orders come from it")
        case "pos_map": return String(localized: "Next: choose its location")
        case "menu": return String(localized: "Next: bring in the menu")
        case "stations": return String(localized: "Grill, Fryer, Prep: wherever food is made")
        case "routing": return String(localized: "Next: choose where each dish is made")
        case "device": return String(localized: "A tablet for each station")
        case "team": return String(localized: "Next: invite your cooks")
        case "test_ticket": return String(localized: "See an order reach the kitchen")
        case "recipes": return String(localized: "Start with your ten best sellers")
        case "opening_count": return String(localized: "Stock is right from today on")
        default: return nil
        }
    }

    private static let kitchenParts: [(Key, [String])] = [
        (.pos, ["pos_connect", "pos_map", "menu"]), (.stations, ["stations", "routing"]),
        (.people, ["device", "team"]), (.test, ["test_ticket"]),
    ]
    private static let stockParts: [(Key, [String])] = [(.recipes, ["recipes"]), (.count, ["opening_count"])]

    static func kitchen(_ setup: SetupProgress) -> [SetupGroup] { groups(kitchenParts, in: setup) }
    static func stock(_ setup: SetupProgress) -> [SetupGroup] { groups(stockParts, in: setup) }

    private static func groups(_ parts: [(Key, [String])], in setup: SetupProgress) -> [SetupGroup] {
        parts.compactMap { key, wanted in
            let steps = wanted.compactMap { name in setup.steps.first { $0.key == name } }
            return steps.isEmpty ? nil : SetupGroup(key: key, steps: steps)
        }
    }
}

/// The name Relay gives a new screen: its station, with a number when that name is taken.
enum ScreenName {
    static func next(_ wanted: String, taken: [String]) -> String {
        // The server keeps 60 characters. Room stays for the number.
        let base = String(wanted.prefix(54)).trimmingCharacters(in: .whitespaces)
        let used = Set(taken.map { $0.lowercased() })
        guard used.contains(base.lowercased()) else { return base }
        var number = 2
        while used.contains("\(base) \(number)".lowercased()) { number += 1 }
        return "\(base) \(number)"
    }
}

/// What a code typed at the sign-in screen opens.
enum CodeKind: String, Decodable {
    case pairing, invitation, password, recovery, unknown

    init(from decoder: Decoder) throws {
        self = CodeKind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }

    /// As the server reads a code: capitals and digits, whatever stands between them.
    static func clean(_ typed: String) -> String {
        typed.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }

    /// Known from the code itself, with nothing to ask the server.
    static func known(_ typed: String) -> CodeKind? {
        clean(typed).count == 16 ? .recovery : nil
    }

    /// The six digits of an email belong on the screen that asked for them.
    static func isEmailed(_ typed: String) -> Bool {
        let code = clean(typed)
        return code.count == 6 && code.allSatisfy(\.isNumber)
    }
}

struct CodeKindAnswer: Decodable {
    let kind: CodeKind
}
