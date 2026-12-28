import Foundation

// What the owner's screens work out for themselves: what needs someone first, which button fixes a
// problem, what closing a ticket will do, and which day it is for the restaurant. Nothing here
// changes what the server holds; it only decides what is said and offered.

/// A service day as the server writes it, "2026-12-24". It is a calendar date, so it is counted in
/// UTC and never shifts with the phone's own time zone.
enum ServiceDay {
    static let utc = TimeZone(identifier: "UTC") ?? .gmt

    private static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        return calendar
    }

    /// The restaurant's day at this moment: before `cutoff` ("04:00") it is still the day before.
    static func current(at now: Date = Date(), timeZone: TimeZone, cutoff: String) -> String {
        var local = Calendar(identifier: .gregorian)
        local.timeZone = timeZone
        let clock = local.dateComponents([.year, .month, .day, .hour, .minute], from: now)
        let today = text(year: clock.year ?? 0, month: clock.month ?? 0, day: clock.day ?? 0)
        let parts = cutoff.split(separator: ":").compactMap { Int($0) }
        let start = parts.count >= 2 ? parts[0] * 60 + parts[1] : 0
        let minutes = (clock.hour ?? 0) * 60 + (clock.minute ?? 0)
        return minutes < start ? moved(today, by: -1) ?? today : today
    }

    static func moved(_ day: String, by days: Int) -> String? {
        guard let date = date(day), let moved = calendar.date(byAdding: .day, value: days, to: date) else { return nil }
        return text(moved)
    }

    /// Midnight UTC on that date, for a date picker that works in UTC.
    static func date(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    static func text(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return text(year: parts.year ?? 0, month: parts.month ?? 0, day: parts.day ?? 0)
    }

    private static func text(year: Int, month: Int, day: Int) -> String {
        String(format: "%04d-%02d-%02d", year, month, day)
    }
}

extension Today {
    /// Time alone can make an open ticket late. Use the server's elapsed seconds so a device
    /// clock ahead or behind the kitchen cannot change the result. The server rounds seconds
    /// and tests strictly greater than the target, so read again one second past the boundary.
    static func nextLateCheck(in tickets: [Ticket], targetMinutes: Int) -> Duration? {
        let oldest = tickets.lazy
            .filter { $0.handedOffAt == nil && $0.closedByManager != true && !$0.late }
            .compactMap(\.seconds).max()
        guard let oldest else { return nil }
        return .seconds(max(1, targetMinutes * 60 - oldest + 1))
    }
}

/// One thing that needs someone, as Today says it. The first of the list is the sentence at the top.
struct TodayAttention: Equatable, Identifiable {
    enum Kind: String {
        case recovery, late, oldTickets, decisions, posOff, posDegraded, problems
    }

    let kind: Kind
    let text: String
    var id: String { kind.rawValue }

    static var calm: String { String(localized: "Nothing needs your attention right now.") }

    /// Most urgent first. `hasPOS` is off for the demo restaurant, which has none to connect, and
    /// `seesProblems` for someone who may not open the list of problems.
    static func list(_ a: Today.Attention, hasPOS: Bool, seesProblems: Bool) -> [TodayAttention] {
        var list: [TodayAttention] = []
        func add(_ kind: Kind, _ text: String) { list.append(TodayAttention(kind: kind, text: text)) }
        if a.inRecovery { add(.recovery, String(localized: "This location is being recovered. Review open orders and stock.")) }
        if let late = a.lateNow, late > 0 {
            add(.late, late == 1 ? String(localized: "1 order is late right now") : String(localized: "\(late) orders are late right now"))
        }
        if let old = a.oldTickets, old > 0 {
            add(.oldTickets, old == 1 ? String(localized: "1 ticket is still open from an earlier day") : String(localized: "\(old) tickets are still open from an earlier day"))
        }
        if a.needsDecision > 0 {
            add(.decisions, a.needsDecision == 1 ? String(localized: "1 order needs a decision") : String(localized: "\(a.needsDecision) orders need a decision"))
        }
        if hasPOS {
            if a.pos == nil || a.pos?.status == "disconnected" {
                add(.posOff, String(localized: "POS not connected"))
            } else if a.pos?.status == "degraded" {
                add(.posDegraded, String(localized: "The POS connection needs a look"))
            }
        }
        if a.openExceptions > 0, seesProblems {
            add(.problems, a.openExceptions == 1 ? String(localized: "1 problem to review") : String(localized: "\(a.openExceptions) problems to review"))
        }
        return list
    }
}

/// The one step that puts a problem right, offered on the problem itself.
enum ProblemFix: Equatable {
    /// Choose the item's stations, which also sends the orders waiting for it.
    case chooseStations
    /// The POS sells an item this menu does not have yet.
    case refreshMenu
    /// The dish has no recipe.
    case writeRecipe(menuItemId: String)
    /// The recipe says nothing about a modifier.
    case editRecipe(recipeId: String)
    /// Stock is below zero, or more is promised than there is.
    case checkStock(ingredientId: String)
    /// A dish was cooked before its recipe existed: only a count puts its ingredients right.
    case countStock

    init?(_ problem: ExceptionList.Item) {
        switch problem.type {
        case "UNROUTED_ITEM":
            self = problem.menuItemId == nil ? .refreshMenu : .chooseStations
        case "MISSING_RECIPE", "UNMAPPED_MODIFIER":
            // What the dish has now decides, not what was missing when the problem was raised.
            if let recipeId = problem.recipeId {
                self = .editRecipe(recipeId: recipeId)
            } else if let menuItemId = problem.menuItemId {
                self = .writeRecipe(menuItemId: menuItemId)
            } else {
                return nil
            }
        case "NEGATIVE_STOCK":
            guard problem.sourceType == "ingredient", let ingredientId = problem.sourceId else { return nil }
            self = .checkStock(ingredientId: ingredientId)
        case "INCOMPLETE_STOCK_ESTIMATE":
            self = .countStock
        default:
            return nil
        }
    }

    /// Whether someone with these permissions can take the step.
    func allowed(_ can: (String) -> Bool) -> Bool {
        switch self {
        case .chooseStations: return can("config.manage") || can("recipes.manage")
        // Which POS connection to refresh from is only told to someone who may see it.
        case .refreshMenu: return can("pos.manage") || (can("config.manage") && can("diagnostics.view"))
        case .writeRecipe, .editRecipe: return can("recipes.manage")
        case .checkStock, .countStock: return can("inventory.manage")
        }
    }

    /// Who to ask, for someone who cannot take the step.
    var whoCan: String {
        switch self {
        case .chooseStations: return String(localized: "The owner or a manager can choose its station.")
        case .refreshMenu: return String(localized: "The owner or a manager can update the menu from the POS.")
        case .writeRecipe, .editRecipe: return String(localized: "The owner or a manager can change the recipe.")
        case .checkStock, .countStock: return String(localized: "The owner or a manager can count the stock.")
        }
    }
}

/// Limits from access.invite. Keep the reason requirement and the disabled state in sync.
struct InvitationRequirements {
    let nameProblem: String?
    let emailProblem: String?
    let reasonProblem: String?
    let permissionProblem: String?

    init(name: String, email: String, support: Bool, reason: String, hasPermission: Bool) {
        let person = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let count = reason.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count
        nameProblem = person.isEmpty ? String(localized: "Enter the person’s name.") :
            (person.unicodeScalars.count > 120 ? String(localized: "Use up to 120 characters.") : nil)
        let validAddress = address.unicodeScalars.count <= 254 &&
            address.range(of: #"^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$"#, options: .regularExpression) != nil
        emailProblem = validAddress ? nil : String(localized: "Enter a valid email address.")
        reasonProblem = support && !(10 ... 300).contains(count) ? String(localized: "Write a reason with 10 to 300 characters.") : nil
        permissionProblem = !support && !hasPermission ? String(localized: "Choose at least one permission.") : nil
    }

    var ready: Bool { nameProblem == nil && emailProblem == nil && reasonProblem == nil && permissionProblem == nil }
}

enum POSWork {
    static func label(_ state: String?) -> String {
        switch state {
        case "needs_review": return String(localized: "Failed · needs review")
        case "pending": return String(localized: "Retry queued")
        case "leased": return String(localized: "Retrying")
        case "retry_wait": return String(localized: "Waiting to retry")
        case "succeeded": return String(localized: "Processed by the server")
        default: return String(localized: "Check Failed work under POS connection.")
        }
    }

    static func active(_ state: String?) -> Bool {
        state == "pending" || state == "leased" || state == "retry_wait"
    }
}

extension ExceptionList.Item {
    var isJob: Bool { sourceType == "job" || type == "ORDER_INTAKE_FAILED" || type == "RECONCILIATION_FAILED" }
    // Earlier servers wrote "reprocessed" on enqueue. A legacy history row alone proves nothing.
    var unconfirmedJobHistory: Bool {
        isJob && status == "resolved" && (resolution == "reprocessed" || resolution == "fixed") && jobState != "succeeded"
    }
    var retryJobID: String? { isJob && jobState == "needs_review" ? sourceId : nil }
    var canRecordOutcome: Bool { !isJob || jobState == "needs_review" }

    /// What is wrong, in a few words, with the dish named when the server names it.
    var title: String {
        switch type {
        case "ORDER_INTAKE_FAILED": return String(localized: "POS order update")
        case "RECONCILIATION_FAILED": return String(localized: "Check for missed tickets")
        case "UNROUTED_ITEM":
            if menuItemId == nil, status == "open" { return itemName.map { String(localized: "\($0) is not in the menu yet") } ?? String(localized: "Item not in the menu yet") }
            return itemName.map { String(localized: "\($0) has no station") } ?? String(localized: "Item without a station")
        case "MISSING_RECIPE": return itemName.map { String(localized: "\($0) has no recipe") } ?? String(localized: "Dish without a recipe")
        case "UNMAPPED_MODIFIER": return itemName.map { String(localized: "\($0) has a modifier its recipe doesn’t cover") } ?? String(localized: "Modifier not in the recipe")
        case "NEGATIVE_STOCK": return String(localized: "Stock doesn’t add up")
        case "INCOMPLETE_STOCK_ESTIMATE": return itemName.map { String(localized: "Stock wasn’t fully counted for \($0)") } ?? String(localized: "Stock use is incomplete")
        case "AMBIGUOUS_REVISION": return String(localized: "Two versions of one order")
        case "LATE_CHANGE_AFTER_HANDOFF": return String(localized: "Order changed after handoff")
        default: return Format.humanize(type.lowercased())
        }
    }

    /// How it can be closed by hand, the first one chosen to begin with. A dish still without a
    /// station can't be closed as fixed: choosing its station closes the problem by itself.
    var outcomes: [String] { isJob || type == "UNROUTED_ITEM" ? ["accepted", "dismissed"] : ["fixed", "accepted", "dismissed"] }

    /// What closing it by hand does, where that is more than closing it. The same for each outcome.
    var closingEffect: String? {
        if isJob { return String(localized: "This closes only the notice. The update stays in Failed work, under POS connection, until someone retries it.") }
        return type == "UNROUTED_ITEM" ? String(localized: "The kitchen will not make this dish for this order.") : nil
    }

    /// What it means and what is done about it. The server's own summary for anything else, and for
    /// a problem that is over, where it is the record of what happened.
    var explanation: String {
        if isJob {
            if unconfirmedJobHistory { return POSWork.label(jobState) }
            if status == "resolved" {
                return resolution == "reprocessed" ? POSWork.label("succeeded") : String(localized: "The notice was closed without confirming the update.")
            }
            if POSWork.active(jobState) { return String(localized: "The server hasn’t confirmed the update yet. Check the kitchen before making another ticket.") }
        }
        guard status == "open", type == "UNROUTED_ITEM" else { return PracticeKitchen.sentence(summary) }
        let order = orderReference.map { String(localized: "Order #\($0)") } ?? String(localized: "The order")
        return menuItemId == nil
            ? String(localized: "\(order) has an item that is new in the POS. Update the menu, then choose its station.")
            : String(localized: "\(order) waits for it. Choose where it is made, and every order waiting for it goes to the kitchen.")
    }
}

/// What closing a late ticket will do, worked out from its portions before anything is sent.
struct TicketClosing: Equatable {
    /// Portions nobody started. Only these can still change the stock.
    let untouched: Int
    /// Portions somebody started: their ingredients are deducted already.
    let started: Int

    init(_ run: OrderDetail.Run) {
        let current = run.attempts.filter(\.current)
        untouched = current.filter { $0.state == "queued" }.count
        started = current.filter { $0.state == "preparing" || $0.state == "ready" }.count
    }

    /// Someone has to say what happened to food that was started and never went out.
    func needsDisposition(cooked: Bool) -> Bool { !cooked && started > 0 }

    func effect(cooked: Bool) -> String {
        if untouched == 0 { return String(localized: "Every portion was started, so nothing more is deducted from stock.") }
        if cooked {
            return untouched == 1
                ? String(localized: "Deducts the ingredients of the 1 portion nobody started.")
                : String(localized: "Deducts the ingredients of the \(untouched) portions nobody started.")
        }
        return untouched == 1
            ? String(localized: "Deducts nothing for the 1 portion nobody started.")
            : String(localized: "Deducts nothing for the \(untouched) portions nobody started.")
    }

    /// Who closed a ticket and how. Nil for one that was not closed this way.
    static func record(_ run: OrderDetail.Run) -> String? {
        guard let outcome = run.closedOutcome else { return nil }
        let who = run.closedBy ?? String(localized: "a manager")
        return outcome == "cooked" ? String(localized: "Closed by \(who): it was cooked.") : String(localized: "Closed by \(who): it was not cooked.")
    }
}

/// The recipe a menu item has, and what may be chosen in its place. The one it has is a choice from
/// the start, and nothing is said to the server about it until the recipes were read and another one
/// was chosen: a list that could not be read must never look like "no recipe", or be saved as one.
struct RecipeLink: Equatable {
    struct Choice: Equatable, Identifiable {
        let id: String
        let name: String
    }

    let current: Choice?
    private(set) var choices: [Choice]
    private(set) var loaded = false
    /// The chosen recipe, or "" for none.
    var chosen: String

    init(recipeId: String?, recipeName: String?) {
        current = recipeId.map { Choice(id: $0, name: recipeName ?? String(localized: "Current recipe")) }
        choices = current.map { [$0] } ?? []
        chosen = recipeId ?? ""
    }

    /// The published recipes were read. The one the item has stays a choice even if it is not among them.
    mutating func read(_ recipes: [Choice]) {
        let missing = current.flatMap { kept in recipes.contains { $0.id == kept.id } ? nil : kept }
        choices = (missing.map { [$0] } ?? []) + recipes
        loaded = true
        if !chosen.isEmpty, !choices.contains(where: { $0.id == chosen }) { chosen = current?.id ?? "" }
    }

    /// What to send about the recipe: nothing while it stays as it is.
    var change: JSONValue? {
        guard loaded, chosen != current?.id ?? "" else { return nil }
        return chosen.isEmpty ? .null : .string(chosen)
    }
}

/// The first thing a recipe still needs before it can be published, in the order of the form.
enum RecipeGap: Equatable {
    case name, noIngredients, ingredient, amount, modifier

    struct Line {
        let hasIngredient: Bool
        let hasAmount: Bool
    }

    static func first(name: String, lines: [Line], rulesDone: Bool) -> RecipeGap? {
        if name.trimmingCharacters(in: .whitespaces).isEmpty { return .name }
        if lines.isEmpty { return .noIngredients }
        if lines.contains(where: { !$0.hasIngredient }) { return .ingredient }
        if lines.contains(where: { !$0.hasAmount }) { return .amount }
        return rulesDone ? nil : .modifier
    }

    var words: String {
        switch self {
        case .name: return String(localized: "To publish, type a name for the recipe.")
        case .noIngredients: return String(localized: "To publish, add at least one ingredient.")
        case .ingredient: return String(localized: "To publish, choose an ingredient on every line. Swipe a line you don’t need to delete it.")
        case .amount: return String(localized: "To publish, type an amount for every ingredient.")
        case .modifier: return String(localized: "To publish, finish the modifier that adds or removes an ingredient.")
        }
    }
}

/// The words that confirm what an owner's action did, from the server's own counts.
enum OwnerWords {
    static func ordersSent(_ item: String, _ orders: Int) -> String {
        switch orders {
        case 0: return String(localized: "\(item) has its station. No orders were waiting.")
        case 1: return String(localized: "\(item) has its station. 1 order was sent to the kitchen.")
        default: return String(localized: "\(item) has its station. \(orders) orders were sent to the kitchen.")
        }
    }

    static func workMoved(to station: String, portions: Int, dishes: Int, future: Bool) -> String {
        let moved: String
        switch portions {
        case 0: moved = String(localized: "There was no open work to move.")
        case 1: moved = String(localized: "1 portion moved to \(station).")
        default: moved = String(localized: "\(portions) portions moved to \(station).")
        }
        guard future else { return moved }
        return dishes == 0 ? moved : moved + " " + String(localized: "New orders go there too.")
    }

    /// What recording a count after a restore will do, with the amount as it is typed.
    static func recoveryCount(typed: String, restored: String, unit: String) -> String {
        let before = Quantity.display(restored, unit: unit)
        if typed.trimmingCharacters(in: .whitespaces).isEmpty { return String(localized: "On hand becomes the amount you type. The backup said \(before).") }
        guard let amount = Quantity.parseInput(typed) else { return String(localized: "Enter a number, for example 5 or 2.5.") }
        return String(localized: "On hand becomes \(Quantity.display(amount, unit: unit)). The backup said \(before).")
    }

    /// What reversing an entry does to the stock, said before it is done.
    static func reversal(of entry: String, quantity: String, unit: String) -> String {
        let kept = String(localized: "A new entry undoes “\(entry)”, and both stay in the history.")
        guard let value = Quantity.decimal(quantity), value != 0 else { return kept }
        let amount = Quantity.display("\(value.magnitude)", unit: unit)
        return (value > 0 ? String(localized: "On hand goes down by \(amount).") : String(localized: "On hand goes up by \(amount).")) + " " + kept
    }

    static func removed(_ name: String, stillElsewhere: Bool) -> String {
        stillElsewhere
            ? String(localized: "\(name) no longer has access here. They keep their access at the other location.")
            : String(localized: "Access removed for \(name)")
    }
}
