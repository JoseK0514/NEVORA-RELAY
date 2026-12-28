import Foundation

// Shapes returned by the API. Every quantity arrives as a decimal string and stays exact.
// These types carry no restaurant rules; the server decides what is allowed and what happens.

struct TokenResponse: Decodable {
    let token: String
    let expiresAt: Date
}

/// A sign-in that comes with the owner's next recovery code. The server does not show that code again.
struct TokenAndCode: Decodable {
    let token: String
    let recoveryCode: String
}

/// A sign-in made with an emailed code. Only a new password comes with a recovery code, and only an owner's.
struct TokenAndMaybeCode: Decodable {
    let token: String
    let recoveryCode: String?
}

struct PasswordChanged: Decodable {
    /// An owner's next recovery code: a new password ends the one before. A manager has none.
    let recoveryCode: String?
}

struct CodeSaved: Decodable {
    /// When the code was made. Nil when it is no longer the newest one.
    let createdAt: Date?
}

struct RecoveryCode: Decodable {
    let recoveryCode: String
    let createdAt: Date
}

struct RedeemResponse: Decodable {
    let token: String?
    let requiresDevice: Bool
    let role: String
    let displayName: String
}

struct EnrollResponse: Decodable {
    struct Device: Decodable {
        let id: String
        let label: String
        let mode: String
    }
    let deviceToken: String
    let device: Device
    let locationName: String
    let businessName: String
}

struct CreatedBusiness: Decodable {
    let businessId: String
    let locationId: String
}

struct OpenedDemo: Decodable {
    let businessId: String
    let locationId: String
    /// False when it was already there and is only being opened again.
    let created: Bool
}

struct ServerMeta: Decodable {
    struct Environment: Decodable {
        let name: String
        let label: String
        let synthetic: Bool
    }
    struct Provider: Decodable {
        let name: String
        let label: String
        let real: Bool
    }
    let apiVersion: Int
    let environment: Environment
    let provider: Provider
    let developmentControls: Bool
    let minimumPasswordLength: Int
    /// Absent from an older server, which sends no mail.
    let email: Email?

    struct Email: Decodable {
        let available: Bool
    }
    /// How long "Keep me signed in" lasts. Absent from an older server, which does not offer it.
    let trustedDeviceDays: Int?
    /// Without it, everything that needs a message is left out.
    var sendsEmail: Bool { email?.available == true }
    var allowsSignUp: Bool { environment.name != "acceptance" }
}

/// The server made the practice kitchen with names that people do not see.
enum PracticeKitchen {
    static func shown(_ name: String) -> String {
        switch name {
        case "Demo restaurant": return String(localized: "Relay Kitchen")
        case "Sample kitchen": return String(localized: "Main kitchen")
        case "Simulated POS", "Sample orders": return String(localized: "Practice POS")
        default: return name
        }
    }

    /// A sentence of the server about a problem. What a technician would want to know after the colon
    /// is left out where it names the practice POS, and amounts read as they do everywhere else.
    static func sentence(_ said: String) -> String {
        if let short = said.wholeMatch(of: #/(.+) is over-committed: reserved demand exceeds on-hand by (\d+(?:\.\d+)?)\./#) {
            return String(localized: "Open orders need \(Quantity.display(String(short.2))) more \(String(short.1)) than you have.")
        }
        let internals = #/(?i)simulat|simulad|synthetic/#
        if said.contains(internals) {
            if let colon = said.range(of: ": "), !said[..<colon.lowerBound].contains(internals) { return String(said[..<colon.lowerBound]) + "." }
            return String(localized: "The POS could not be reached. Try again.")
        }
        return said.replacing(#/-?\d+\.\d{6}\b/#) { Quantity.display(String($0.output)) }
    }

    /// Who a practice order is for.
    static func guest(_ name: String) -> String {
        switch name {
        case "Sample guest": return "Maria"
        case "Sample driver": return "Luis"
        default: return name
        }
    }
}

struct SessionOverview: Decodable {
    struct User: Decodable {
        let id: String
        let displayName: String
        let email: String?
        /// When the owner's way back in without the password was made. Nil without one, on a shared
        /// device, and from an older server.
        let recoveryCodeCreatedAt: Date?
        /// Whether its owner said that the code is written down. One that was made may never have been
        /// seen. Nil for somebody who cannot have a code, such as a manager.
        let recoveryCodeSaved: Bool?
        /// Whether a code sent to the address has come back. Nil on a shared device and from an older server.
        let emailConfirmed: Bool?
        /// False for an account that signs in with emailed codes only. Nil on a shared device and from an older server.
        let hasPassword: Bool?
    }
    struct Device: Decodable {
        let id: String
        let label: String
        let mode: String
        let locationId: String
        let stationIds: [String]
    }
    struct Location: Decodable, Identifiable, Hashable {
        let id: String
        private let givenName: String
        let timezone: String
        let serviceDayCutoff: String
        /// Minutes a ticket may take before it counts as late. Absent from an older server.
        let targetTicketMinutes: Int?
        let authorityEpoch: Int
        let status: String
        let permissions: [String]
        let stationIds: [String]?

        private enum CodingKeys: String, CodingKey {
            case id, timezone, serviceDayCutoff, targetTicketMinutes, authorityEpoch, status, permissions, stationIds
            case givenName = "name"
        }

        var name: String { PracticeKitchen.shown(givenName) }
    }
    struct Business: Decodable, Identifiable {
        let id: String
        private let givenName: String
        let synthetic: Bool
        /// The practice kitchen, with orders of its own. Absent from an older server.
        let demo: Bool?
        let role: String
        let membershipId: String
        let locations: [Location]

        private enum CodingKeys: String, CodingKey {
            case id, synthetic, demo, role, membershipId, locations
            case givenName = "name"
        }

        var name: String { PracticeKitchen.shown(givenName) }
        var isDemo: Bool { demo == true }
    }
    struct Environment: Decodable {
        let name: String
        let label: String
        let synthetic: Bool
    }
    let user: User
    let sessionKind: String
    let expiresAt: Date
    let device: Device?
    let businesses: [Business]
    /// Cooks or works the pass somewhere, which is done on a paired kitchen screen. Absent from an older server.
    let kitchenStaff: Bool?
    let environment: Environment
    let idleLockSeconds: Int
    /// The kitchen screen was left alone: its tickets can be read, and acting takes a PIN. Absent
    /// from an older server, which locked the device instead.
    let pinRequired: Bool?
    /// Until when this device stays signed in, when its owner chose that. Nil otherwise.
    let trustedUntil: Date?

    /// A location of this name that the server lists and `known` does not: the one just added, when
    /// the answer to adding it was lost on the way.
    func added(named name: String, to businessId: String, since known: SessionOverview?) -> String? {
        let before = Set((known?.businesses ?? []).flatMap(\.locations).map(\.id))
        let wanted = name.trimmingCharacters(in: .whitespaces).lowercased()
        return businesses.first { $0.id == businessId }?.locations.first { !before.contains($0.id) && $0.name.lowercased() == wanted }?.id
    }

    /// The location to show: the one a shared device belongs to, the one asked for (`opening`), or
    /// the one that was open. If that is gone, another one, or nil when there is none. `inDemo` says
    /// whether the one that was open is the demo: a lesson in the demo must not go on in a real kitchen.
    func location(opening: String?, current: String?, inDemo: Bool?) -> String? {
        let all = businesses.flatMap { business in business.locations.map { (id: $0.id, demo: business.isDemo) } }
        for wanted in [device?.locationId, opening, current] {
            if let wanted, all.contains(where: { $0.id == wanted }) { return wanted }
        }
        return (all.first { $0.demo == inDemo } ?? all.first)?.id
    }
}

struct DeviceContext: Decodable {
    struct Device: Decodable {
        let id: String
        let label: String
        let mode: String
        let stationIds: [String]
        let status: String
    }
    struct Staff: Decodable, Identifiable, Hashable {
        let membershipId: String
        let displayName: String
        let role: String
        var id: String { membershipId }
    }
    let device: Device
    private let givenBusinessName: String
    private let givenLocationName: String
    let stations: [StationRef]
    let staff: [Staff]
    /// People whose own PIN may remove this device's pairing from its lock screen.
    let canUnpair: [Staff]

    private enum CodingKeys: String, CodingKey {
        case device, stations, staff, canUnpair
        case givenBusinessName = "businessName", givenLocationName = "locationName"
    }

    var businessName: String { PracticeKitchen.shown(givenBusinessName) }
    var locationName: String { PracticeKitchen.shown(givenLocationName) }
}

struct StationRef: Decodable, Identifiable, Hashable {
    let id: String
    let label: String
}

struct AuthorityRef: Decodable, Equatable {
    let epoch: Int
    let status: String?
}

struct CommandReceipt: Decodable {
    let commandId: String
    let type: String
    let status: String
    let replayed: Bool
    let authority: AuthorityRef
    let committedAt: Date
    let eventCursor: String?
    let result: JSONValue

    /// One-time codes (pairing, invitations) are returned to the first caller only.
    var shownOnceCode: String? { result["shownOnce"]?["code"]?.stringValue }
}

// MARK: - Live kitchen

struct Board: Decodable {
    let cursor: String
    let authority: AuthorityRef
    let serverTime: Date
    /// Minutes a ticket may take before it counts as late. Absent from an older server.
    let targetTicketMinutes: Int?
    let wholeKitchen: Bool
    /// The screen was left alone: tickets keep coming, and acting takes a PIN.
    let pinRequired: Bool?
    let stations: [StationRef]
    let orders: [BoardOrder]
}

struct BoardOrder: Decodable, Identifiable, Equatable {
    struct Run: Decodable, Equatable {
        let id: String
        let generation: Int
        let kind: String
        let state: String
        let version: Int
        let reason: String?
        /// Until when, by the server's clock, the person reading may take their Hand off back.
        /// Nil when they may not: someone else tapped it, time is up, or the order changed since.
        let undoHandoffUntil: Date?
    }
    struct Change: Decodable, Identifiable, Equatable {
        let id: String
        let kind: String
        let summary: String
        /// The facts behind `summary`, so the notice can be worded in the device's language.
        let itemName: String?
        let newModifiers: [Portion.Modifier]?
        let newNote: String?
        let attemptId: String?
        let orderLineId: String?
        let sourceRevisionNo: Int
        let createdAt: Date
        let allowedDecisions: [String]
        /// After the food left the kitchen: each line that is not as it was then. Nil from an older server.
        var lines: [Line]? = nil

        struct Line: Decodable, Equatable, Identifiable {
            let orderLineId: String
            let itemName: String
            /// added, changed, more, fewer or removed
            let change: String
            let quantity: String
            let leftKitchen: String
            let modifiers: [Portion.Modifier]
            let note: String?
            var id: String { orderLineId }
        }
    }
    struct HeldLine: Decodable, Equatable, Identifiable {
        let orderLineId: String
        let name: String
        let heldQuantity: String
        let hold: String
        let scheduledFor: Date?
        var id: String { orderLineId }
    }
    struct BlockedLine: Decodable, Equatable, Identifiable {
        let orderLineId: String
        let name: String
        let reason: String
        let quantity: String
        var id: String { orderLineId }
    }
    struct Handoff: Decodable, Equatable {
        let generation: Int
        let kind: String
        let committedAt: Date
        let by: String?
        /// A manager closed a ticket nobody had tapped. Nobody handed it off.
        let closedByManager: Bool?
    }

    let id: String
    let displayReference: String
    let serviceType: String
    let tableRef: String?
    let pickupRef: String?
    let version: Int
    let kitchenState: String
    let commercialState: String
    let placedAt: Date
    let firstReleasedAt: Date?
    let revisionNo: Int
    let run: Run?
    let readiness: String
    /// Set while the order is quarantined after a recovery and a manager has to reconcile it.
    let recoveryRequired: Bool?
    let blockedReasons: [String]
    let changes: [Change]
    var portions: [Portion]
    let heldLines: [HeldLine]
    let blockedLines: [BlockedLine]
    let handoffs: [Handoff]
}

struct Portion: Decodable, Identifiable, Equatable {
    struct Modifier: Decodable, Equatable {
        let name: String
        let quantity: String
    }
    struct Task: Decodable, Identifiable, Equatable {
        let id: String
        let stationId: String
        let stationLabel: String
        let state: String
        let startedAt: Date?
        let readyAt: Date?
        let startedBy: String?
        let mine: Bool
        /// Until when, by the server's clock, the person reading may take this Start back.
        /// Nil when they may not: someone else started it, time is up, or another station began.
        let undoStartUntil: Date?
        /// The same for Ready, which goes back with kitchen.recallTask.
        let undoReadyUntil: Date?
    }
    /// What the order asks for now, when this portion is or was made another way.
    struct OrderNow: Decodable, Equatable {
        let itemName: String
        let modifiers: [Modifier]
        let note: String?
    }

    let attemptId: String
    let orderLineId: String
    let portionNo: Int
    let attemptNumber: Int
    let version: Int
    let state: String
    let quantity: String
    let itemName: String
    let variationName: String?
    let modifiers: [Modifier]
    let note: String?
    let coverage: String
    let isRemake: Bool
    let remakeReason: String?
    let hasOpenChange: Bool
    let startedAt: Date?
    let readyAt: Date?
    var tasks: [Task]
    var orderNow: OrderNow? = nil

    var id: String { attemptId }
}

// MARK: - Owner and manager

struct SetupProgress: Decodable {
    struct Step: Decodable, Identifiable {
        let key: String
        let title: String
        let done: Bool
        let detail: String
        var id: String { key }
    }
    /// Setup comes in two parts: the kitchen first, stock afterwards.
    struct Part: Decodable, Identifiable {
        let key: String
        let title: String
        let steps: [Step]
        let done: Bool
        var id: String { key }
    }
    /// How many menu items have a recipe, out of all of them.
    struct Coverage: Decodable, Equatable {
        let tracked: Int
        let total: Int
    }
    let parts: [Part]
    /// Every step of both parts, in order.
    let steps: [Step]
    /// True once every step of the kitchen part is done, whatever the state of stock.
    let kitchenLive: Bool
    let complete: Bool
    let nextStep: String?
    let completedCount: Int
    let coverage: Coverage
}

/// The owner's day: six numbers and the list behind each.
struct Today: Decodable {
    struct Numbers: Decodable, Equatable {
        let ordersCompleted: Int
        /// Nil until an order has been handed off today.
        let averageTicketSeconds: Int?
        let lateOrders: Int
        let remakes: Int
        let runningLow: Int
        let wasted: Int
    }
    struct Attention: Decodable {
        struct POS: Decodable {
            let status: String
            let displayName: String
        }
        /// Open and past the target at this moment. Absent from an older server.
        let lateNow: Int?
        /// Still open from an earlier day. Absent from an older server.
        let oldTickets: Int?
        let needsDecision: Int
        let openExceptions: Int
        let unclassifiedPortions: Int
        let inRecovery: Bool
        let pos: POS?
    }
    /// One trip through the kitchen: from reaching it to handoff, or to now while still open.
    struct Ticket: Decodable, Identifiable {
        let runId: String
        let orderId: String
        let displayReference: String
        let serviceType: String
        let tableRef: String?
        let pickupRef: String?
        let replacement: Bool
        let openedAt: Date
        let handedOffAt: Date?
        /// Nil for a ticket a manager closed: nobody knows when it left the kitchen.
        let seconds: Int?
        let late: Bool
        /// Absent from an older server.
        let closedByManager: Bool?
        var id: String { runId }
    }
    /// A ticket nobody finished, still open from an earlier day. It is not part of today's numbers.
    struct OldTicket: Decodable, Identifiable {
        let runId: String
        let orderId: String
        let displayReference: String
        let serviceType: String
        let tableRef: String?
        let pickupRef: String?
        let openedAt: Date
        var id: String { runId }
    }
    struct Remake: Decodable, Identifiable {
        let attemptId: String
        let orderId: String
        let displayReference: String
        let itemName: String?
        let reason: String?
        let at: Date
        var id: String { attemptId }
    }
    struct LowItem: Decodable, Identifiable {
        let ingredientId: String
        let name: String
        let baseUnit: String
        let onHand: String
        let available: String
        let lowStockThreshold: String?
        let status: String
        var id: String { ingredientId }
    }
    struct WasteItem: Decodable, Identifiable {
        let id: String
        /// "prepared" for food that was made and thrown away, "ingredient" for stock thrown away unused.
        let kind: String
        let name: String?
        let quantity: String
        let unit: String?
        let reason: String?
        let at: Date
        let by: String?
        let orderId: String?
        let displayReference: String?
        let ingredientId: String?
    }

    let serviceDay: String
    let targetTicketMinutes: Int
    let numbers: Numbers
    let attention: Attention
    let tickets: [Ticket]
    /// Absent from an older server.
    let oldTickets: [OldTicket]?
    let remakes: [Remake]
    let low: [LowItem]
    let waste: [WasteItem]
    /// How many menu items have a recipe, so selling them changes stock.
    let coverage: SetupProgress.Coverage
}

struct Overview: Decodable {
    struct Kitchen: Decodable {
        let cooking: Int
        let ready: Int
        let held: Int
        let needsDecision: Int
        let handedOffToday: Int
        let ordersToday: Int
        let oldestOpenAt: Date?
    }
    struct Station: Decodable, Identifiable {
        let id: String
        let label: String
        let queued: Int
        let preparing: Int
        let oldestAt: Date?
    }
    struct Inventory: Decodable {
        let negative: Int
        let low: Int
        let incompleteCoverage: Int
    }
    struct ExceptionSummary: Decodable {
        struct Item: Decodable, Identifiable {
            let id: String
            let type: String
            private let said: String
            let orderId: String?
            let createdAt: Date

            private enum CodingKeys: String, CodingKey {
                case id, type, orderId, createdAt
                case said = "summary"
            }

            var summary: String { PracticeKitchen.sentence(said) }
        }
        let open: Int
        let latest: [Item]
    }
    struct Integration: Decodable {
        let connectionId: String
        let status: String
        let displayName: String
        let lastEventAt: Date?
        let lastAppliedAt: Date?
        let lastError: String?
    }
    let serviceDay: String
    let kitchen: Kitchen
    let stations: [Station]
    let inventory: Inventory
    let exceptions: ExceptionSummary
    let integration: Integration?
    let authority: AuthorityRef
}

struct OrderList: Decodable {
    struct Row: Decodable, Identifiable, Hashable {
        let id: String
        let displayReference: String
        let serviceType: String
        let tableRef: String?
        let pickupRef: String?
        let kitchenState: String
        let commercialState: String
        let paymentState: String
        let placedAt: Date
        let serviceDay: String
        let runs: Int
        /// How many of the runs are replacements. Absent from an older server, where every run after
        /// the first was one.
        let replacements: Int?
        let openChanges: Int
        let summary: String
        var replacementsSent: Int { replacements ?? runs - 1 }
    }
    let orders: [Row]
    let nextBefore: String?
}

struct OrderDetail: Decodable {
    struct Header: Decodable {
        let id: String
        let displayReference: String
        let externalOrderId: String
        let serviceType: String
        let tableRef: String?
        let pickupRef: String?
        let kitchenState: String
        let commercialState: String
        let paymentState: String
        let placedAt: Date
        let serviceDay: String
        let revisionNo: Int
        let version: Int
        let recoveryRequired: Bool
    }
    struct LineModifier: Decodable {
        let name: String?
        let quantity: String?
    }
    struct Line: Decodable, Identifiable {
        let id: String
        let name: String
        let orderedQuantity: String
        let releasedQuantity: String
        let hold: String
        let scheduledFor: Date?
        let canceled: Bool
        let modifiers: [LineModifier]?
        let note: String?
        let blockedReason: String?
    }
    struct RecipeRef: Decodable {
        let name: String?
        let versionNumber: Int?
    }
    struct Component: Decodable {
        let ingredientName: String?
        let baseUnit: String?
        let total: String?
    }
    struct Task: Decodable, Identifiable {
        let id: String
        let stationId: String
        let stationLabel: String
        let state: String
        let startedAt: Date?
        let startedBy: String?
        let readyAt: Date?
        let readyBy: String?
    }
    struct Reservation: Decodable {
        let ingredient: String
        let baseUnit: String
        let initialQuantity: String
        let remainingQuantity: String
        let state: String
    }
    struct Movement: Decodable, Identifiable {
        let id: String
        let ingredientId: String
        let ingredient: String
        let baseUnit: String
        let quantity: String
        let kind: String
        let onHandAfter: String
        let sequence: Int
        let occurredAt: Date
        let actor: String?
    }
    struct Disposition: Decodable {
        let classification: String
        let quantity: String
        let reason: String?
        let actor: String?
    }
    struct Attempt: Decodable, Identifiable {
        let id: String
        let orderLineId: String
        let portionNo: Int
        let attemptNumber: Int
        let current: Bool
        let state: String
        let version: Int
        let quantity: String
        let itemName: String
        let modifiers: [LineModifier]?
        let note: String?
        let recipe: RecipeRef?
        let components: [Component]?
        let coverage: String
        let consumed: Bool
        let remakeOfId: String?
        let remakeReason: String?
        let disposition: String?
        let canceledReason: String?
        let startedAt: Date?
        let readyAt: Date?
        let tasks: [Task]
        let reservations: [Reservation]
        let movements: [Movement]
        let dispositionRecord: Disposition?
    }
    struct Run: Decodable, Identifiable {
        let id: String
        let generation: Int
        let kind: String
        let state: String
        let version: Int
        let reason: String?
        let openedAt: Date
        let openedBy: String?
        /// Time in the kitchen, from reaching it to handoff (or to now while still open). Absent
        /// for a run that never reached the kitchen, and from an older server.
        let handedOffAt: Date?
        let seconds: Int?
        let late: Bool?
        /// Whether this person may close it now: late, still open, and theirs to decide.
        /// This and the two below are absent from an older server.
        let canClose: Bool?
        /// "cooked" or "not_cooked" once a manager closed it, and who did.
        let closedOutcome: String?
        let closedBy: String?
        let attempts: [Attempt]
    }
    struct Decision: Decodable {
        let decision: String
        let disposition: String?
        let reason: String
        let actor: String?
        let status: String
        let at: Date
    }
    struct Change: Decodable, Identifiable {
        let id: String
        let kind: String
        let summary: String
        let status: String
        let attemptId: String?
        let sourceRevisionNo: Int
        let createdAt: Date
        let closedAt: Date?
        let decisions: [Decision]
    }
    struct Handoff: Decodable, Identifiable {
        let id: String
        let generation: Int
        /// Absent from an older server, where every handoff after the first was a replacement.
        let kind: String?
        let committedAt: Date
        let actor: String?
    }
    struct TimelineEntry: Decodable, Identifiable {
        let at: Date
        let kind: String
        let text: String
        let actor: String?
        let refId: String?
        var id: String { "\(kind)-\(refId ?? "")-\(at.timeIntervalSince1970)-\(text)" }
    }

    let order: Header
    let lines: [Line]
    let runs: [Run]
    let changes: [Change]
    let handoffs: [Handoff]
    let timeline: [TimelineEntry]
}

struct InventoryList: Decodable {
    struct Ingredient: Decodable, Identifiable, Hashable {
        let id: String
        let name: String
        let baseUnit: String
        let dimension: String
        let onHand: String
        let reserved: String
        let available: String
        let lowStockThreshold: String?
        let status: String
        let quarantined: Bool
        let openCountId: String?
        let lastMovementAt: Date?
        let estimated: Bool
    }
    struct MissingCoverage: Decodable, Identifiable {
        let menuItemId: String
        let name: String
        let missingRecipe: Bool
        let unrouted: Bool
        var id: String { menuItemId }
    }
    let ingredients: [Ingredient]
    let missingCoverage: [MissingCoverage]
}

struct IngredientDetail: Decodable {
    struct Ingredient: Decodable {
        let id: String
        let name: String
        let baseUnit: String
        let dimension: String
        let lowStockThreshold: String?
        let active: Bool
        let onHand: String
        let reserved: String
        let available: String
        let status: String
        let quarantined: Bool
        let estimated: Bool
        /// Used by tickets and recorded as waste since the service day began. Absent from an older server.
        let usedToday: String?
        let wastedToday: String?
    }
    struct Conversion: Decodable, Identifiable {
        let id: String
        let fromUnit: String
        let kind: String
        let basePerUnit: String
        let version: Int
    }
    struct Reservation: Decodable, Identifiable {
        let id: String
        let quantity: String
        let attemptId: String
        let orderId: String
        let orderReference: String
        let itemName: String?
        let portionNo: Int
    }
    struct Movement: Decodable, Identifiable {
        let id: String
        let kind: String
        let quantity: String
        let onHandAfter: String
        let sequence: Int
        let occurredAt: Date
        let reason: String?
        let enteredQuantity: String?
        let enteredUnit: String?
        let actor: String?
        let device: String?
        let orderId: String?
        let orderReference: String?
        let attemptId: String?
        let attemptNumber: Int?
        let portionNo: Int?
        let itemName: String?
        let correctsMovementId: String?
        let correctedByMovementId: String?
    }
    struct Count: Decodable, Identifiable {
        let id: String
        let status: String
        let cutoffSequence: Int
        let expectedAtCutoff: String
        let observedQuantity: String?
        let timing: String?
        let adjustment: String?
        let statusReason: String?
        let openedBy: String?
        let finalizedBy: String?
        let finalizedAt: Date?
    }
    struct RecipeUse: Decodable, Identifiable {
        let id: String
        let name: String
    }
    let ingredient: Ingredient
    let conversions: [Conversion]
    let reservations: [Reservation]
    let movements: [Movement]
    let nextBeforeSequence: Int?
    let counts: [Count]
    let usedByRecipes: [RecipeUse]

    /// What the row in the stock list already says, so the page is there as soon as the row is tapped.
    /// Nil when a count is open: that is a whole section the row knows nothing about.
    init?(_ row: InventoryList.Ingredient) {
        guard row.openCountId == nil else { return nil }
        ingredient = Ingredient(id: row.id, name: row.name, baseUnit: row.baseUnit, dimension: row.dimension, lowStockThreshold: row.lowStockThreshold,
                                active: true, onHand: row.onHand, reserved: row.reserved, available: row.available, status: row.status,
                                quarantined: row.quarantined, estimated: row.estimated, usedToday: nil, wastedToday: nil)
        conversions = []
        reservations = []
        movements = []
        nextBeforeSequence = nil
        counts = []
        usedByRecipes = []
    }
}

struct RecipeList: Decodable {
    struct Component: Decodable {
        let ingredientId: String
        let ingredient: String
        let baseUnit: String
        let baseQuantity: String
        let enteredQuantity: String
        let enteredUnit: String
    }
    struct ModifierRule: Decodable {
        let externalModifierId: String
        let effect: String
        let ingredientId: String?
        let ingredient: String?
        let baseUnit: String?
        let deltaBaseQuantity: String?
        let modifierName: String?
    }
    struct MenuItemRef: Decodable {
        let menuItemId: String
        let name: String
    }
    struct Recipe: Decodable, Identifiable {
        let id: String
        let name: String
        let currentVersionId: String?
        let versionNumber: Int?
        let versions: Int
        let publishedAt: Date?
        let publishedBy: String?
        let components: [Component]
        let modifierRules: [ModifierRule]
        let menuItems: [MenuItemRef]
    }
    let recipes: [Recipe]
}

struct RecipeVersions: Decodable {
    struct Component: Decodable {
        let ingredient: String
        let baseUnit: String
        let baseQuantity: String
    }
    struct Version: Decodable, Identifiable {
        let id: String
        let versionNumber: Int
        let current: Bool
        let publishedAt: Date
        let publishedBy: String?
        let components: [Component]
        let openTickets: Int
    }
    let versions: [Version]

    /// The version in use, which the recipe itself already tells. The earlier ones follow it.
    init?(currentOf recipe: RecipeList.Recipe) {
        guard let id = recipe.currentVersionId, let number = recipe.versionNumber, let at = recipe.publishedAt else { return nil }
        let components = recipe.components.map { Component(ingredient: $0.ingredient, baseUnit: $0.baseUnit, baseQuantity: $0.baseQuantity) }
        versions = [Version(id: id, versionNumber: number, current: true, publishedAt: at, publishedBy: recipe.publishedBy, components: components, openTickets: 0)]
    }
}

struct MenuCatalog: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let externalItemId: String
        let name: String
        let variationName: String?
        let quantityKind: String
        let recipeId: String?
        let recipeName: String?
        let stationIds: [String]
        let ready: Bool
        /// The category the POS files the item under, if it has one.
        let category: String?
    }
    /// A POS category and how far its items are routed.
    struct Category: Decodable, Identifiable {
        /// Nil for the items the POS files under no category.
        let name: String?
        let items: Int
        let routed: Int
        /// The stations every item in the category shares; nil when its items differ.
        let stationIds: [String]?
        var id: String { name ?? "\u{0}none" }
    }
    struct Modifier: Decodable, Identifiable {
        let id: String
        let externalModifierId: String
        let name: String
        let groupName: String?
    }
    let items: [Item]
    let modifiers: [Modifier]
    let stations: [StationRef]
    let categories: [Category]
}

struct Team: Decodable {
    struct Member: Decodable, Identifiable {
        let membershipId: String
        let displayName: String
        /// Nil for a manager who only looks after the kitchen and pass staff.
        let email: String?
        let role: String
        let hasPin: Bool
        let permissions: [String]?
        let stationIds: [String]?
        let reason: String?
        let expiresAt: Date?
        let expired: Bool
        let isYou: Bool
        /// What the signed-in person may do for this one. Absent from an older server.
        let canSetPin: Bool?
        let canRemove: Bool?
        let canResetPassword: Bool?
        var id: String { membershipId }
    }
    struct Invitation: Decodable, Identifiable {
        let id: String
        let displayName: String
        let email: String
        let role: String
        let expiresAt: Date
        let reason: String?
        let accessEndsAt: Date?
        let createdBy: String
    }
    /// What the signed-in person may grant for each role. Decided by the server.
    struct RoleOption: Decodable {
        let role: String
        let defaults: [String]
        let allowed: [String]
    }
    /// False for a manager who may only set PINs for, and remove, the people listed. Absent from an
    /// older server, where only someone who manages everyone could open Team.
    let canManageAll: Bool?
    let members: [Member]
    let invitations: [Invitation]
    let roles: [RoleOption]
    let stations: [StationRef]
}

struct DeviceList: Decodable {
    struct Device: Decodable, Identifiable {
        let id: String
        let label: String
        let mode: String
        let stationIds: [String]
        let status: String
        let enrolledAt: Date
        let enrolledBy: String
        let lastSeenAt: Date?
        let revokedAt: Date?
        let unlockedBy: String?
    }
    struct Pending: Decodable, Identifiable {
        let id: String
        let label: String
        let mode: String
        let expiresAt: Date
    }
    let devices: [Device]
    let pendingEnrollments: [Pending]
    let stations: [StationRef]
}

struct IntegrationStatus: Decodable {
    struct Connection: Decodable {
        let id: String
        let provider: String
        let displayName: String
        let status: String
        let externalLocationId: String?
        let externalLocationName: String?
        let lastEventAt: Date?
        let lastAppliedAt: Date?
        let lastReconciledAt: Date?
        let lastError: String?
        let verifiedAt: Date?
    }
    struct Capabilities: Decodable {
        let displayName: String
        let supportLevel: String
        let reconciliation: String?
        let fulfillmentWriteBack: Bool
        let limitations: [String]
    }
    struct Intake: Decodable {
        let applied: Int
        let duplicate: Int
        let stale: Int
        let failed: Int
        let pending: Int
    }
    struct Event: Decodable, Identifiable {
        let id: String
        let providerEventId: String
        let eventType: String
        let externalOrderId: String?
        let state: String
        let outcome: String?
        let receivedAt: Date
    }
    struct FailedWork: Decodable, Identifiable {
        let id: String
        let type: String
        let state: String
        let attempts: Int
        let maxAttempts: Int
        let lastError: String?
        let createdAt: Date
    }
    let connection: Connection?
    let capabilities: Capabilities?
    let intake: Intake?
    let recentEvents: [Event]
    let failedWork: [FailedWork]
}

/// The POS provider's own locations, for choosing which one this kitchen serves.
struct ProviderLocations: Decodable {
    struct Location: Decodable, Identifiable {
        let externalLocationId: String
        let name: String
        var id: String { externalLocationId }
    }
    let connectionId: String?
    let mappedLocationId: String?
    let locations: [Location]
}

struct ExceptionList: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let type: String
        let summary: String
        let orderId: String?
        let orderReference: String?
        let sourceType: String?
        let sourceId: String?
        /// Absent on older servers. Never infer successful delivery from a retry receipt.
        let jobState: String?
        /// The dish it is about. An item the menu does not have yet has a name and no `menuItemId`.
        /// Absent from an older server.
        let itemName: String?
        let menuItemId: String?
        let recipeId: String?
        let status: String
        let resolution: String?
        let resolutionNote: String?
        let resolvedBy: String?
        let resolvedAt: Date?
        let createdAt: Date
    }
    let exceptions: [Item]
}

struct AuditLog: Decodable {
    struct Event: Decodable, Identifiable {
        let id: String
        let action: String
        let objectType: String
        let actor: String
        let device: String?
        let reason: String?
        let at: Date
    }
    let events: [Event]
    let nextBefore: String?
}

struct DailyReview: Decodable {
    struct Window: Decodable {
        let startAt: Date
        let endAt: Date
        let timezone: String
        let cutoff: String
    }
    struct Kitchen: Decodable {
        let orders: Int
        let canceledOrders: Int
        let handoffs: Int
        let replacementRuns: Int
        let remakes: Int
        let portionsStarted: Int
        let averagePrepSeconds: Int?
    }
    struct Exceptions: Decodable {
        let opened: Int
        let stillOpen: Int
    }
    struct Usage: Decodable, Identifiable {
        let ingredientId: String
        let name: String
        let baseUnit: String
        let consumed: String
        let received: String
        let spoiled: String
        let adjusted: String
        var id: String { ingredientId }
    }
    struct PreparedFood: Decodable {
        struct Disposition: Decodable {
            let classification: String
            let portions: Int
        }
        let dispositions: [Disposition]
        let unclassified: Int
    }
    let serviceDay: String
    let isToday: Bool
    let window: Window
    let kitchen: Kitchen
    let exceptions: Exceptions
    let usage: [Usage]
    let preparedFood: PreparedFood
}

struct RecoveryStatus: Decodable {
    struct Case: Decodable {
        let id: String
        let status: String
        let oldEpoch: Int
        let newEpoch: Int
        let openedAt: Date
    }
    struct Order: Decodable, Identifiable {
        let id: String
        let displayReference: String
        let kitchenState: String
    }
    struct Balance: Decodable, Identifiable {
        let ingredientId: String
        let name: String
        let baseUnit: String
        let onHand: String
        let reserved: String
        var id: String { ingredientId }
    }
    struct Decision: Decodable {
        let subjectType: String
        let subjectId: String
        let decision: String
        let note: String
        let actor: String?
        let at: Date
    }
    let recoveryCase: Case?
    let orders: [Order]
    let balances: [Balance]
    let decisions: [Decision]?

    enum CodingKeys: String, CodingKey {
        case recoveryCase = "case"
        case orders
        case balances
        case decisions
    }
}

// MARK: - Stream

struct StreamPayload: Decodable {
    let cursor: String?
    let previousCursor: String?
    let orderId: String?
    let reason: String?
    let authority: AuthorityRef?
    let epoch: Int?
}

/// A position in a location's event stream: "<location>:<epoch>:<sequence>".
struct StreamCursor: Equatable {
    let locationId: String
    let epoch: Int
    let sequence: Int

    init?(_ text: String) {
        let parts = text.split(separator: ":")
        guard parts.count == 3, let epoch = Int(parts[1]), let sequence = Int(parts[2]) else { return nil }
        locationId = String(parts[0])
        self.epoch = epoch
        self.sequence = sequence
    }
}
