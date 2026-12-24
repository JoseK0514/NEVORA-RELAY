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
        unit == "l" ? "L" : unit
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
        if let grouping = locale.groupingSeparator, grouping != separator {
            normalized = normalized.replacingOccurrences(of: grouping, with: "")
        }
        normalized = normalized.replacingOccurrences(of: separator, with: ".")
        guard normalized.range(of: #"^\d{1,12}(\.\d{1,6})?$"#, options: .regularExpression) != nil else { return nil }
        return normalized
    }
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

    /// A service day ("2026-12-24") shown as a calendar date without shifting across time zones.
    static func serviceDay(_ text: String) -> String {
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = TimeZone(identifier: "UTC")
        parser.dateFormat = "yyyy-MM-dd"
        guard let date = parser.date(from: text) else { return text }
        var style = Date.FormatStyle(date: .complete, time: .omitted)
        style.timeZone = TimeZone(identifier: "UTC")!
        return date.formatted(style)
    }

    /// Elapsed time for a ticket: "45 sec", "12 min", "1 hr 5 min".
    static func elapsed(since start: Date, now: Date = Date()) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(start)))
        if seconds < 60 { return String(localized: "\(seconds) sec") }
        let minutes = seconds / 60
        if minutes < 60 { return String(localized: "\(minutes) min") }
        return String(localized: "\(minutes / 60) hr \(minutes % 60) min")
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
        case "kitchen": return String(localized: "Kitchen")
        case "expediter": return String(localized: "Expediter")
        case "support": return String(localized: "Support")
        default: return value.capitalized
        }
    }

    static func humanize(_ value: String) -> String {
        let text = value.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: ".", with: " · ")
        return text.prefix(1).uppercased() + text.dropFirst()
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
