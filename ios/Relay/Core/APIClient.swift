import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Where the app's server lives. Debug builds default to the local development stack. Acceptance
/// and Release builds have none until a hosted one is approved and written into ios/Config.
enum AppConfig {
    static var apiBaseURL: URL? {
        #if DEBUG
        if let value = ProcessInfo.processInfo.environment["RELAY_API_BASE_URL"], let url = URL(string: value) {
            return url
        }
        if let value = UserDefaults.standard.string(forKey: "debug.apiBaseURL"), !value.isEmpty, let url = URL(string: value) {
            return url
        }
        return (Bundle.main.object(forInfoDictionaryKey: "RelayAPIBaseURL") as? String).flatMap { URL(string: $0) }
        #else
        return ServerAddress.published(Bundle.main.object(forInfoDictionaryKey: "RelayAPIBaseURL") as? String)
        #endif
    }

    static var isUITesting: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.environment["RELAY_UI_TESTING"] == "1"
        #else
        return false
        #endif
    }
}

/// A failure the person can act on. Server messages are already written for staff.
enum APIError: Error, Equatable {
    /// The server refused the request and said why.
    case server(status: Int, code: String, message: String, reasons: [String], retryAfterSeconds: Int?)
    /// The request may or may not have reached the server.
    case unreachable
    /// The server answered with something this build cannot read.
    case unreadable(String)
    case notConfigured

    var code: String? {
        if case let .server(_, code, _, _, _) = self { return code }
        return nil
    }

    var status: Int? {
        if case let .server(status, _, _, _, _) = self { return status }
        return nil
    }

    var isConflict: Bool { status == 409 }

    /// Refusals that mean the thing acted on moved underneath this device: someone got there first,
    /// or it was changed elsewhere. Other refusals with the same status ("that email is already in
    /// use", "this code expired") are about what was entered and must not be described this way.
    var changedElsewhere: Bool {
        guard isConflict, let code else { return false }
        return code.hasSuffix("_VERSION_CONFLICT") || APIError.movedOnCodes.contains(code)
    }

    private static let movedOnCodes: Set<String> = [
        "AUTHORITY_EPOCH_MISMATCH", "TASK_ALREADY_STARTED", "ALREADY_HANDED_OFF", "RUN_CLOSED", "ATTEMPT_CLOSED", "ATTEMPT_NOT_CURRENT",
        "ATTEMPT_NOT_QUEUED", "EXCEPTION_ALREADY_RESOLVED", "COUNT_CLOSED", "COUNT_ALREADY_FINALIZED", "ALREADY_CORRECTED",
        "ALREADY_RECONCILED", "RECOVERY_CLOSED", "JOB_NOT_FAILED",
    ]

    /// The heading shown above the server's own explanation.
    var title: String {
        if changedElsewhere { return String(localized: "This changed on another device") }
        if isWrongSecret { return String(localized: "That didn’t match") }
        if code == "HANDOFF_BLOCKED" { return String(localized: "Can’t hand off yet") }
        if status == 403 { return String(localized: "Not allowed") }
        if case .unreachable = self { return String(localized: "Not sent") }
        return String(localized: "Couldn’t do that")
    }
    var isSessionEnded: Bool { status == 401 }
    /// The request never got an answer: no network, or the server is down.
    var isUnreachable: Bool {
        if case .unreachable = self { return true }
        return false
    }
    /// A wrong password or PIN. It shares its status with an ended session, but it is a refusal of
    /// what was typed: the person must be told, or the field just empties with no explanation.
    var isWrongSecret: Bool { status == 401 && (code == "INVALID_PIN" || code == "INVALID_CREDENTIALS") }
    /// This person's account is gone. Asked again after a lost answer, it means that deleting it worked.
    var isAccountDeleted: Bool { status == 401 && code == "ACCOUNT_DELETED" }
    /// The device was locked: the session is over and the tickets are put away.
    var isLocked: Bool { status == 423 && !needsPin }
    /// The kitchen screen was left alone. The session goes on and the tickets stay; this one action
    /// waits until somebody enters their PIN.
    var needsPin: Bool { status == 423 && code == "PIN_REQUIRED" }
    /// Too many wrong tries: how long to wait before the next one.
    var retryAfterSeconds: Int? {
        if case let .server(_, _, _, _, seconds) = self { return seconds }
        return nil
    }

    private static let locationClosedCode = "LOCATION_CLOSED"
    /// Still signed in, but this place is no longer open to this person. Only the live store says so.
    var isLocationClosed: Bool { code == APIError.locationClosedCode }
    /// Nothing more can be read of this place with this session.
    var endsAccess: Bool { isSessionEnded || isLocked || isLocationClosed }

    private static func ended(_ status: Int, _ code: String) -> APIError {
        .server(status: status, code: code, message: status == 423 ? String(localized: "This device was locked.") : String(localized: "Your access on this device has ended."),
                reasons: [], retryAfterSeconds: nil)
    }

    static var locationClosed: APIError { ended(404, locationClosedCode) }

    /// The same request as the server's, made by the app itself while it does not know who is there.
    static var pinRequired: APIError {
        .server(status: 423, code: "PIN_REQUIRED", message: String(localized: "Enter your PIN to continue."), reasons: [], retryAfterSeconds: nil)
    }

    /// Why a location's event stream did not open.
    static func streamRefused(status: Int) -> APIError {
        switch status {
        case 404: return locationClosed
        case 423: return ended(status, "SESSION_LOCKED")
        default: return ended(status, "STREAM_REFUSED")
        }
    }

    /// The error that the last event of a stream stands for, when the server ends it. Nil for any other event.
    static func streamEnded(by event: String) -> APIError? {
        switch event {
        case "session.revoked": return ended(401, "SESSION_REVOKED")
        case "session.locked": return ended(423, "SESSION_LOCKED")
        case "location.closed": return locationClosed
        default: return nil
        }
    }

    /// Refusals a cook or the pass meets while working a ticket, worded here so they read in the
    /// device's language. Every other refusal is shown in the server's own words.
    private var kitchenWording: String? {
        guard let code else { return nil }
        switch code {
        case "ORDER_VERSION_CONFLICT", "RUN_VERSION_CONFLICT", "ATTEMPT_VERSION_CONFLICT", "ATTEMPT_NOT_CURRENT", "ATTEMPT_NOT_QUEUED", "ATTEMPT_CLOSED",
             "TASK_ALREADY_STARTED", "TASK_ALREADY_READY", "TASK_NOT_READY":
            return String(localized: "Someone changed this on another device first. Check the ticket and try again.")
        case "TASK_NOT_STARTED": return String(localized: "Start it before marking it ready.")
        case "UNDO_WINDOW_CLOSED": return String(localized: "Start can only be undone for 30 seconds. If it won’t be served, report a mistake.")
        case "UNDO_OTHER_STATION_STARTED": return String(localized: "Another station has already started this one, so Start can’t be undone.")
        case "UNDO_NOT_YOURS": return String(localized: "Only the person who tapped Start can undo it.")
        case "UNDO_NOT_AVAILABLE": return String(localized: "There is no Start to undo here.")
        case "UNDO_ORDER_CHANGED": return String(localized: "The order changed after it was handed off, so this can’t be undone. Check the change on the ticket.")
        case "PIN_REQUIRED" where status == 423: return String(localized: "Enter your PIN to continue.")
        case "RATE_LIMITED": return retryAfterSeconds.map(Self.tooManyTries)
        case "ALREADY_HANDED_OFF": return String(localized: "This order was already handed off.")
        case "RUN_CLOSED": return String(localized: "This order was already handed off or canceled.")
        case "HANDOFF_BLOCKED": return String(localized: "This order is not ready to hand off yet.")
        case "NOTHING_TO_REMAKE": return String(localized: "This one has not been started, so there is nothing to remake.")
        case "STATION_NOT_ASSIGNED": return String(localized: "This belongs to a station you are not assigned to.")
        case "ORDER_IN_RECOVERY": return String(localized: "This order is on hold until a manager checks it.")
        case "INVALID_PIN" where status == 401: return String(localized: "That PIN didn’t match. Try again.")
        case "NOT_A_DEMO_RESTAURANT": return String(localized: "You can only send these orders in the practice kitchen.")
        case "SAMPLE_ORDERS_FULL": return String(localized: "The kitchen has 12 open orders. Finish one, then send another.")
        case "DEMO_HAS_ONE_LOCATION": return String(localized: "The practice kitchen has one location. Add locations in your own restaurant.")
        case "DEMO_RESTAURANT": return String(localized: "The practice kitchen works without a POS. Connect one in your own restaurant.")
        case "DEMO_NOT_READY": return String(localized: "The practice kitchen is still getting ready. Try again.")
        default: return nil
        }
    }

    /// "Too many wrong tries. Try again in 30 sec." Whole minutes are rounded up.
    static func tooManyTries(seconds: Int) -> String {
        let wait = Format.duration(seconds: seconds < 60 ? max(1, seconds) : (seconds + 59) / 60 * 60)
        return String(localized: "Too many wrong tries. Try again in \(wait).")
    }

    var message: String {
        switch self {
        case let .server(_, _, message, _, _):
            return kitchenWording ?? PracticeKitchen.sentence(message)
        case .unreachable:
            return String(localized: "Can’t reach the server. Check the connection and try again.")
        case .unreadable:
            return String(localized: "The server sent something this version of the app can’t read. Update the app or try again.")
        case .notConfigured:
            return String(localized: "This build isn’t connected to a server.")
        }
    }

    /// The same refusal has the same code for Start and for Hand off, and not the same words.
    func message(for command: String) -> String {
        guard command == "kitchen.undoHandoff" else { return message }
        switch code {
        case "UNDO_WINDOW_CLOSED": return String(localized: "Hand off can only be undone for 30 seconds. If something is missing, open a replacement.")
        case "UNDO_NOT_YOURS": return String(localized: "Only the person who tapped Hand off can undo it.")
        case "UNDO_NOT_AVAILABLE": return String(localized: "This order is not handed off, so there is nothing to undo.")
        default: return message
        }
    }
}

extension Error {
    /// Text suitable for showing to staff.
    var userMessage: String {
        if let api = self as? APIError { return api.message }
        if self is CancellationError { return "" }
        return String(localized: "Something went wrong. Try again.")
    }
}

private struct ErrorEnvelope: Decodable {
    struct Body: Decodable {
        let code: String
        let message: String
        let reasons: [String]?
        let retryAfterSeconds: Int?
    }
    let error: Body
}

enum RelayJSON {
    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let text = try container.decode(String.self)
            if let date = parseDate(text) { return date }
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unrecognized date \(text)")
        }
        return decoder
    }()

    static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }()

    static func parseDate(_ text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFraction.date(from: text) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: text)
    }
}

enum Credential {
    case none
    case session
    case device
}

/// Typed access to the RELAY API. Holds no restaurant rules: it sends requests and decodes answers.
final class APIClient: @unchecked Sendable {
    let baseURL: URL
    private let urlSession: URLSession
    private let lock = NSLock()
    private var _sessionToken: String?
    private var _deviceToken: String?

    init(baseURL: URL, urlSession: URLSession? = nil) {
        self.baseURL = baseURL
        if let urlSession {
            self.urlSession = urlSession
        } else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 15
            // Nothing from the API is written to a shared disk cache.
            configuration.urlCache = nil
            configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
            self.urlSession = URLSession(configuration: configuration)
        }
    }

    var sessionToken: String? {
        get { lock.lock(); defer { lock.unlock() }; return _sessionToken }
        set { lock.lock(); _sessionToken = newValue; lock.unlock() }
    }

    var deviceToken: String? {
        get { lock.lock(); defer { lock.unlock() }; return _deviceToken }
        set { lock.lock(); _deviceToken = newValue; lock.unlock() }
    }

    func url(_ path: String, query: [String: String?] = [:]) -> URL {
        var components = URLComponents(url: baseURL.appendingPathComponent("api/v1" + path), resolvingAgainstBaseURL: false)!
        let items = query.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }
        if !items.isEmpty { components.queryItems = items.sorted { $0.name < $1.name } }
        return components.url!
    }

    func request(_ method: String, _ path: String, query: [String: String?] = [:], body: Data? = nil, credential: Credential = .session) -> URLRequest {
        var request = URLRequest(url: url(path, query: query))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        // The sentences the server writes come in the language the app is shown in, whatever the device lists first.
        request.setValue(Bundle.main.preferredLocalizations.first ?? "en", forHTTPHeaderField: "Accept-Language")
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        switch credential {
        case .none:
            break
        case .session:
            if let token = sessionToken { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        case .device:
            if let token = deviceToken { request.setValue(token, forHTTPHeaderField: "X-Relay-Device") }
        }
        return request
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await urlSession.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            Delivery.failed(error)
            throw APIError.unreachable
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.unreadable("no HTTP response") }
        guard (200 ..< 300).contains(http.statusCode) else {
            if let envelope = try? RelayJSON.decoder.decode(ErrorEnvelope.self, from: data) {
                throw APIError.server(status: http.statusCode, code: envelope.error.code, message: envelope.error.message,
                                      reasons: envelope.error.reasons ?? [], retryAfterSeconds: envelope.error.retryAfterSeconds)
            }
            throw APIError.server(status: http.statusCode, code: "HTTP_\(http.statusCode)",
                                  message: String(localized: "The server couldn’t complete that. Try again."), reasons: [], retryAfterSeconds: nil)
        }
        return (data, http)
    }

    func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try RelayJSON.decoder.decode(type, from: data)
        } catch {
            throw APIError.unreadable(String(describing: error))
        }
    }

    func get<T: Decodable>(_ path: String, query: [String: String?] = [:], credential: Credential = .session) async throws -> T {
        let (data, _) = try await send(request("GET", path, query: query, credential: credential))
        return try decode(T.self, from: data)
    }

    func post<T: Decodable>(_ path: String, body: JSONValue = .object([:]), credential: Credential = .session) async throws -> T {
        let encoded = try RelayJSON.encoder.encode(body)
        let (data, _) = try await send(request("POST", path, body: encoded, credential: credential))
        return try decode(T.self, from: data)
    }

    /// Raw download used for exports: the file bytes and the name the server suggests.
    func download(_ path: String, query: [String: String?] = [:]) async throws -> (data: Data, filename: String) {
        var request = request("GET", path, query: query)
        request.setValue("text/csv", forHTTPHeaderField: "Accept")
        let (data, http) = try await send(request)
        let disposition = http.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let name = disposition.components(separatedBy: "filename=").last?.trimmingCharacters(in: CharacterSet(charactersIn: "\" ")) ?? "relay-export.csv"
        return (data, name)
    }
}

/// A JSON value for command payloads and for loosely-typed parts of responses.
enum JSONValue: Codable, Equatable, Sendable {
    case string(String)
    case int(Int)
    case double(Double)
    case bool(Bool)
    case null
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int.self) {
            self = .int(value)
        } else if let value = try? container.decode(Double.self) {
            self = .double(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .string(value): try container.encode(value)
        case let .int(value): try container.encode(value)
        case let .double(value): try container.encode(value)
        case let .bool(value): try container.encode(value)
        case .null: try container.encodeNil()
        case let .array(value): try container.encode(value)
        case let .object(value): try container.encode(value)
        }
    }

    subscript(key: String) -> JSONValue? {
        if case let .object(dictionary) = self { return dictionary[key] }
        return nil
    }

    var stringValue: String? {
        if case let .string(value) = self { return value }
        return nil
    }

    var intValue: Int? {
        if case let .int(value) = self { return value }
        return nil
    }

    var boolValue: Bool? {
        if case let .bool(value) = self { return value }
        return nil
    }

    var arrayValue: [JSONValue]? {
        if case let .array(value) = self { return value }
        return nil
    }
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, ExpressibleByBooleanLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral, ExpressibleByNilLiteral {
    init(stringLiteral value: String) { self = .string(value) }
    init(integerLiteral value: Int) { self = .int(value) }
    init(booleanLiteral value: Bool) { self = .bool(value) }
    init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last })) }
    init(nilLiteral: ()) { self = .null }
}
