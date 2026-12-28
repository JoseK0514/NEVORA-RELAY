import Foundation

/// Exact quantities. Values arrive as decimal strings and are never converted through floating point.
enum Quantity {
    private static let posix = Locale(identifier: "en_US_POSIX")

    static func decimal(_ text: String?) -> Decimal? {
        guard let text, !text.isEmpty else { return nil }
        return Decimal(string: text, locale: posix)
    }

    /// Locale-aware display. Weights and volumes keep three places ("4.850 kg"); counts drop
    /// trailing zeros ("9 each").
    static func display(_ text: String?, unit: String? = nil, locale: Locale = .current) -> String {
        guard let value = decimal(text) else { return text ?? "—" }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .decimal
        let measured = unit.map(isMeasured) ?? false
        formatter.minimumFractionDigits = measured ? 3 : 0
        formatter.maximumFractionDigits = measured ? 3 : 3
        let number = formatter.string(from: value as NSDecimalNumber) ?? "\(value)"
        guard let unit, !unit.isEmpty else { return number }
        return "\(number) \(unitLabel(unit))"
    }

    /// A signed change such as "−0.150 kg" or "+1 each".
    static func signed(_ text: String?, unit: String? = nil, locale: Locale = .current) -> String {
        guard let value = decimal(text) else { return text ?? "—" }
        let magnitude = display("\(value.magnitude)", unit: unit, locale: locale)
        if value == 0 { return magnitude }
        return (value < 0 ? "−" : "+") + magnitude
    }

    static func isMeasured(_ unit: String) -> Bool {
        ["kg", "g", "lb", "oz", "l", "ml", "L"].contains(unit)
    }

    static func unitLabel(_ unit: String) -> String {
        switch unit {
        case "l": "L"
        case "each": String(localized: "each")
        default: unit
        }
    }

    /// Where stock is bought by the pound, a new ingredient starts in pounds.
    static func usualWeight(_ locale: Locale = .current) -> String {
        locale.measurementSystem == .us || ["US", "PR", "VI", "GU", "AS", "MP"].contains(locale.region?.identifier ?? "") ? "lb" : "kg"
    }

    /// The units an ingredient can be tracked in.
    static let trackingUnits = weights + volumes + ["each"]
    private static let weights = ["kg", "g", "lb", "oz"]
    private static let volumes = ["l", "ml"]

    /// What an amount of an ingredient can be entered in: its own unit first, then its pack sizes,
    /// then the other weights or volumes. The server converts; stock stays in the ingredient's unit.
    static func entryUnits(for baseUnit: String, packs: [String] = []) -> [String] {
        let related = [weights, volumes].first { $0.contains(baseUnit) } ?? []
        var units: [String] = []
        for unit in [baseUnit] + packs + related where !unit.isEmpty && !units.contains(unit) { units.append(unit) }
        return units
    }

    /// A stored quantity as editable text in the person's locale, without grouping separators.
    static func inputText(_ text: String, locale: Locale = .current) -> String {
        guard let value = decimal(text) else { return text }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .decimal
        formatter.usesGroupingSeparator = false
        formatter.maximumFractionDigits = 6
        return formatter.string(from: value as NSDecimalNumber) ?? text
    }

    /// Turns what a person typed (in their locale) into the plain decimal string the API accepts.
    static func parseInput(_ text: String, locale: Locale = .current) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return nil }
        let separator = locale.decimalSeparator ?? "."
        var normalized = trimmed
        if let grouping = locale.groupingSeparator, !grouping.isEmpty, grouping != separator, normalized.contains(grouping) {
            // "1,000.5" is a thousand and a half; "4,8" where the comma groups thousands is a slip.
            // Reading it as 48 would record ten times the stock, so it is refused, never guessed.
            var parts = normalized.components(separatedBy: separator)
            let groups = parts[0].components(separatedBy: grouping)
            guard (1 ... 3).contains(groups[0].count), !groups[0].hasPrefix("0"), groups.dropFirst().allSatisfy({ $0.count == 3 }) else { return nil }
            // What could mean two amounts is refused too: "0,150" is a decimal comma, and "4,850" is
            // four thousand to one person and under five to another, with nothing to say which.
            if groups.count == 2, parts.count == 1, [",", "."].contains(grouping) { return nil }
            parts[0] = groups.joined()
            normalized = parts.joined(separator: separator)
        }
        normalized = normalized.replacingOccurrences(of: separator, with: ".")
        guard normalized.range(of: #"^\d{1,12}(\.\d{1,6})?$"#, options: .regularExpression) != nil else { return nil }
        return normalized
    }

    /// Not a number yet, but on the way to one: "2." before "2.5", or ".5".
    static func isUnfinished(_ text: String, locale: Locale = .current) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        return parseInput(trimmed, locale: locale) == nil && parseInput("0\(trimmed)0", locale: locale) != nil
    }

    /// To say so under the field: something was typed, it is no number, and it is not becoming one.
    static func isWrong(_ text: String) -> Bool {
        !text.isEmpty && parseInput(text) == nil && !isUnfinished(text)
    }
}

/// A change was sent and no answer came, three times over. It may be saved or not, so it is neither
/// "not sent" nor something to simply try again: a delivery entered twice would count twice.
struct UnansweredWrite: Error, Equatable {
    var title: String { String(localized: "We can’t tell if this was saved") }
    var message: String { String(localized: "The connection was lost before the answer came. When it is back, check what was saved before you do it again.") }
}

/// Whether a request that got no answer can have arrived. With no network, or no server listening, it
/// never left the device: that is "not sent", and must not be reported as something that may be saved.
final class Delivery: @unchecked Sendable {
    @TaskLocal static var current: Delivery?
    private(set) var possible = false

    /// Called by the API client for the request that is being sent in this task.
    static func failed(_ error: Error) {
        let neverSent: Set<URLError.Code> = [.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .dataNotAllowed,
                                             .internationalRoamingOff, .callIsActive, .secureConnectionFailed]
        if let code = (error as? URLError)?.code, neverSent.contains(code) { return }
        current?.possible = true
    }

    var error: Error { possible ? UnansweredWrite() : APIError.unreachable }
}

enum Format {
    /// Clock time in the restaurant's time zone, e.g. "5:42 PM".
    static func time(_ date: Date, timeZone: TimeZone? = nil) -> String {
        var style = Date.FormatStyle(date: .omitted, time: .shortened)
        if let timeZone { style.timeZone = timeZone }
        return date.formatted(style)
    }

    static func dateTime(_ date: Date, timeZone: TimeZone? = nil) -> String {
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened)
        if let timeZone { style.timeZone = timeZone }
        return date.formatted(style)
    }

    /// The time alone for today, the date and time for any other day, in the restaurant's time zone.
    /// A list that covers several days must not show two different days as the same "5:42 PM".
    static func dayAwareTime(_ date: Date, timeZone: TimeZone, now: Date = Date()) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.isDate(date, inSameDayAs: now) ? time(date, timeZone: timeZone) : dateTime(date, timeZone: timeZone)
    }

    /// Names the restaurant's time zone for someone whose device shows another time, and says nothing
    /// to everybody else. What counts is the time on the clock at that moment, not the zone's name.
    static func zoneNote(_ timeZone: TimeZone, device: TimeZone = .current, at moment: Date = Date(), locale: Locale = .current) -> String? {
        guard timeZone.secondsFromGMT(for: moment) != device.secondsFromGMT(for: moment) else { return nil }
        return String(localized: "Times are the restaurant’s: \(zoneName(timeZone, locale: locale)).")
    }

    /// "Eastern Time", or the place when the zone has no such name.
    static func zoneName(_ timeZone: TimeZone, locale: Locale = .current) -> String {
        timeZone.localizedName(for: .generic, locale: locale) ?? timeZone.identifier.replacingOccurrences(of: "_", with: " ")
    }

    /// “New York”, from “America/New_York”: how a person says it.
    static func zoneCity(_ identifier: String) -> String {
        (identifier.split(separator: "/").last.map(String.init) ?? identifier).replacingOccurrences(of: "_", with: " ")
    }

    /// "06:00" as a clock time in the reader's own format, e.g. "6:00 AM".
    static func clockTime(_ text: String) -> String {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        guard parts.count >= 2, let utc = TimeZone(identifier: "UTC") else { return text }
        return time(Date(timeIntervalSince1970: TimeInterval(parts[0] * 3600 + parts[1] * 60)), timeZone: utc)
    }

    /// A service day ("2026-12-24") shown as a calendar date without shifting across time zones.
    /// The year is said only when it is another one, so the day keeps to one line on a phone.
    static func serviceDay(_ text: String, now: Date = Date()) -> String {
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = TimeZone(identifier: "UTC")
        parser.dateFormat = "yyyy-MM-dd"
        guard let date = parser.date(from: text) else { return text }
        var style = Date.FormatStyle().weekday(.wide).month(.wide).day()
        if !text.hasPrefix(String(parser.string(from: now).prefix(4))) { style = style.year() }
        style.timeZone = TimeZone(identifier: "UTC")!
        return date.formatted(style)
    }

    /// How long something took: "45 sec", "8 min", "1 hr 5 min".
    static func duration(seconds: Int) -> String {
        elapsed(since: Date(timeIntervalSince1970: 0), now: Date(timeIntervalSince1970: TimeInterval(max(0, seconds))))
    }

    /// Elapsed time for a ticket: "45 sec", "12 min", "1 hr 5 min".
    static func elapsed(since start: Date, now: Date = Date()) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(start)))
        if seconds < 60 { return String(localized: "\(seconds) sec") }
        let minutes = seconds / 60
        if minutes < 60 { return String(localized: "\(minutes) min") }
        return String(localized: "\(minutes / 60) hr \(minutes % 60) min")
    }

    /// An email address for the screen. When it does not fit on one line, iOS cuts it like a word and
    /// adds a hyphen that is not in the address. This marks where it may continue on the next line
    /// instead, with a character that has no width: after the @, before a dot, and anywhere in a long
    /// part. Only for showing: what is read aloud, compared or sent is the address itself.
    static func email(_ address: String) -> String {
        let mayBreak = "\u{200B}"
        return address.split(separator: "@", omittingEmptySubsequences: false).map { side in
            side.split(separator: ".", omittingEmptySubsequences: false)
                .map { $0.count > 10 ? $0.map(String.init).joined(separator: mayBreak) : String($0) }
                .joined(separator: mayBreak + ".")
        }.joined(separator: "@" + mayBreak)
    }

    static func serviceType(_ value: String) -> String {
        switch value {
        case "dine_in": return String(localized: "Dine in")
        case "takeout": return String(localized: "Takeout")
        case "delivery": return String(localized: "Delivery")
        default: return value.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    static func role(_ value: String) -> String {
        switch value {
        case "owner": return String(localized: "Owner")
        case "manager": return String(localized: "Manager")
        case "kitchen": return String(localized: "Cook")
        case "expediter": return String(localized: "Pass")
        case "support": return String(localized: "Support")
        default: return value.capitalized
        }
    }

    static func humanize(_ value: String) -> String {
        let text = value.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: ".", with: " · ")
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    /// Who did something: a person's name as it is, and a word for what the POS sent by itself.
    static func actor(_ name: String) -> String {
        switch name {
        case "POS intake": return String(localized: "POS intake")
        case "Deleted account": return String(localized: "Deleted account")
        default: return name
        }
    }

    /// How an order stands with the POS.
    static func posState(_ state: String) -> String {
        switch state {
        case "open": return String(localized: "Open")
        case "completed": return String(localized: "Completed")
        case "canceled": return String(localized: "Canceled")
        default: return humanize(state)
        }
    }

    /// The sale and its payment. "Open" alone is said of an exception elsewhere, and Spanish needs to know of what.
    static func sale(_ state: String, payment: String) -> String {
        let paid: String
        switch payment {
        case "unpaid": paid = String(localized: "Unpaid")
        case "paid": paid = String(localized: "Paid")
        case "partially_refunded": paid = String(localized: "Partially refunded")
        case "refunded": paid = String(localized: "Refunded")
        default: paid = humanize(payment)
        }
        return state == "open" ? String(localized: "Open · \(paid)") : "\(posState(state)) · \(paid)"
    }

    /// Stock held for a portion: still held, used, or let go.
    static func reservation(_ state: String) -> String {
        switch state {
        case "active": return String(localized: "Active")
        case "consumed": return String(localized: "Consumed")
        case "released": return String(localized: "Released")
        default: return humanize(state)
        }
    }

    /// What moved the stock.
    static func movement(_ kind: String) -> String {
        switch kind {
        case "consumption": return String(localized: "Used for a ticket")
        case "receipt": return String(localized: "Received")
        case "spoilage": return String(localized: "Waste")
        case "opening": return String(localized: "Opening amount")
        case "count_adjustment": return String(localized: "Count adjustment")
        case "correction": return String(localized: "Correction")
        case "recovery_adjustment": return String(localized: "Recovery adjustment")
        default: return humanize(kind)
        }
    }

    /// Why the kitchen cannot start an item. The server sends a short name for the reason.
    static func blockedReason(_ reason: String) -> String {
        reason == "unrouted" ? String(localized: "No station is set for this item") : humanize(reason)
    }

    /// An audit entry in plain words. The server stores short action names ("inventory.count.finalized");
    /// owners read what happened. An action this build does not know falls back to its name.
    static func auditAction(_ action: String) -> String {
        switch action {
        case "access.device.enrolled": return String(localized: "Device paired")
        case "access.device.revoked": return String(localized: "Device removed")
        case "access.enrollment.created": return String(localized: "Pairing code created")
        case "access.grant.updated": return String(localized: "Access changed")
        case "access.invitation.created": return String(localized: "Invitation created")
        case "access.invitation.redeemed": return String(localized: "Invitation accepted")
        case "access.invitation.revoked": return String(localized: "Invitation canceled")
        case "access.member.revoked": return String(localized: "Access removed")
        case "access.member.left": return String(localized: "Left the team")
        case "access.email.changed": return String(localized: "Email changed")
        case "access.password.created": return String(localized: "Password created")
        case "access.password.reset_by_email": return String(localized: "New password chosen by email")
        case "access.sessions.ended": return String(localized: "Signed out other devices")
        case "business.handed_over": return String(localized: "Restaurant handed over")
        case "business.closed": return String(localized: "Restaurant closed")
        case "access.password_reset.created": return String(localized: "Password code created")
        case "access.password_reset.used": return String(localized: "Password changed with a code")
        case "access.recovery_code.created": return String(localized: "Recovery code created")
        case "access.recovery_code.used": return String(localized: "Password changed with a recovery code")
        case "access.pin.set": return String(localized: "PIN changed")
        case "business.created": return String(localized: "Restaurant created")
        case "config.location.updated": return String(localized: "Location settings changed")
        case "config.menu_category.routed": return String(localized: "Category routing changed")
        case "config.menu_item.mapped": return String(localized: "Menu item routing changed")
        case "config.recipe.published": return String(localized: "Recipe published")
        case "config.station.created": return String(localized: "Station added")
        case "config.station.updated": return String(localized: "Station changed")
        case "config.station.work_moved": return String(localized: "Station’s work moved")
        case "exception.resolved": return String(localized: "Problem closed")
        case "exception.item_routed": return String(localized: "Item sent to its station")
        case "export.created": return String(localized: "Export created")
        case "inventory.conversion.set": return String(localized: "Pack size saved")
        case "inventory.count.finalized": return String(localized: "Stock count finalized")
        case "inventory.count.needs_recount": return String(localized: "Stock count marked for recount")
        case "inventory.count.opened": return String(localized: "Stock count started")
        case "inventory.count.recorded": return String(localized: "Counted amount entered")
        case "inventory.count.voided": return String(localized: "Stock count discarded")
        case "inventory.ingredient.created": return String(localized: "Ingredient added")
        case "inventory.ingredient.updated": return String(localized: "Ingredient changed")
        case "inventory.movement.corrected": return String(localized: "Stock entry reversed")
        case "inventory.received": return String(localized: "Stock received")
        case "inventory.spoilage.recorded": return String(localized: "Spoilage recorded")
        case "kitchen.change.resolved": return String(localized: "Changed item decided")
        case "kitchen.handoff.committed": return String(localized: "Order handed off")
        case "kitchen.handoff.undone": return String(localized: "Handoff undone")
        case "kitchen.remake.requested": return String(localized: "Remake ordered")
        case "kitchen.replacement_run.opened": return String(localized: "Replacement sent to the kitchen")
        case "kitchen.task.ready": return String(localized: "Portion marked ready")
        case "kitchen.task.recalled": return String(localized: "Portion marked not ready")
        case "kitchen.task.start_undone": return String(localized: "Start undone")
        case "kitchen.task.started": return String(localized: "Portion started")
        case "kitchen.ticket.closed": return String(localized: "Ticket closed by a manager")
        case "location.created": return String(localized: "Location added")
        case "order.revision.applied": return String(localized: "Order updated from the POS")
        case "orders.reprocessed": return String(localized: "Order tried again")
        case "pos.connected": return String(localized: "POS connected")
        case "pos.disconnected": return String(localized: "POS disconnected")
        case "demo.order.sent": return String(localized: "Practice order sent")
        case "demo.ended": return String(localized: "Practice kitchen closed")
        case "pos.job.failed", "demo.review.parked": return String(localized: "POS update failed")
        case "pos.job.reprocessed": return String(localized: "POS update applied")
        case "pos.job.retried": return String(localized: "Failed POS work retried")
        case "pos.location.mapped": return String(localized: "POS location chosen")
        case "pos.menu.imported": return String(localized: "Menu updated from the POS")
        case "pos.reconcile.requested": return String(localized: "Check for missed tickets requested")
        case "recovery.started": return String(localized: "Recovery started")
        case "recovery.decision.recorded": return String(localized: "Recovery item reviewed")
        case "recovery.resumed": return String(localized: "Service resumed after recovery")
        default: return humanize(action)
        }
    }

    /// What the POS sent, and what happened to it, in plain words.
    static func posEvent(_ type: String) -> String {
        switch type {
        case "order.created": return String(localized: "New order")
        case "order.updated": return String(localized: "Order changed")
        default: return humanize(type)
        }
    }

    static func posOutcome(_ value: String) -> String {
        switch value.lowercased() {
        case "applied": return String(localized: "Applied")
        case "duplicate": return String(localized: "Repeat delivery, ignored")
        case "stale": return String(localized: "Out of date, ignored")
        case "failed": return String(localized: "Failed")
        case "pending", "received": return String(localized: "Waiting")
        default: return humanize(value.lowercased())
        }
    }
}

/// One server-sent event.
struct ServerEvent: Equatable {
    let name: String
    let id: String?
    let data: String
}

/// Incremental parser for a text/event-stream body. Feed it bytes as they arrive.
struct ServerEventParser {
    private var line: [UInt8] = []
    private var name = "message"
    private var id: String?
    private var data: [String] = []

    mutating func feed(_ byte: UInt8) -> ServerEvent? {
        if byte != 0x0A {
            line.append(byte)
            return nil
        }
        if line.last == 0x0D { line.removeLast() }
        let text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        if text.isEmpty {
            defer {
                name = "message"
                id = nil
                data = []
            }
            guard !data.isEmpty else { return nil }
            return ServerEvent(name: name, id: id, data: data.joined(separator: "\n"))
        }
        if text.hasPrefix(":") { return nil }
        let field: String
        var value: String
        if let colon = text.firstIndex(of: ":") {
            field = String(text[..<colon])
            value = String(text[text.index(after: colon)...])
            if value.hasPrefix(" ") { value.removeFirst() }
        } else {
            field = text
            value = ""
        }
        switch field {
        case "event": name = value
        case "data": data.append(value)
        case "id": id = value
        default: break
        }
        return nil
    }

    mutating func feed(_ bytes: [UInt8]) -> [ServerEvent] {
        var events: [ServerEvent] = []
        for byte in bytes {
            if let event = feed(byte) { events.append(event) }
        }
        return events
    }
}

/// A list that is read in pages, newest first, while its first page keeps refreshing.
enum Pages {
    /// The first page as it is now, then the rows read before that come after it. A row that new ones
    /// pushed off the first page stays in the list; one that is missing although it would still have
    /// its place there has left the list. `more` says whether anything comes after the first page.
    static func join<Row: Identifiable>(_ first: [Row], more: Bool, older: [Row], at time: (Row) -> Date) -> [Row] {
        guard more, let last = first.last.map(time) else { return first }
        var listed = Set(first.map(\.id))
        return first + older.filter { time($0) <= last && listed.insert($0.id).inserted }
    }
}
