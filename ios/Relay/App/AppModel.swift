import Foundation
import os
import SwiftUI

/// The location a person is working in, with exactly the access the server granted them there.
struct Workspace: Equatable {
    let businessId: String
    let businessName: String
    let role: String
    let isDemo: Bool
    let location: SessionOverview.Location
    let deviceMode: String?
    let deviceLabel: String?
    let userName: String

    var locationId: String { location.id }
    var timeZone: TimeZone { TimeZone(identifier: location.timezone) ?? .current }
    func can(_ permission: String) -> Bool { location.permissions.contains(permission) }
    func canAny(_ permissions: [String]) -> Bool { permissions.contains(where: can) }
    var isSharedDevice: Bool { deviceMode != nil }
}

/// Session, device pairing and routing between the app's top-level states.
@MainActor
final class AppModel: ObservableObject {
    enum Phase: Equatable {
        case launching
        /// A release build with no approved server environment.
        case notConfigured
        case unreachable
        case signedOut
        /// This device is paired with a restaurant and waiting for a staff PIN.
        case deviceLocked
        case ready
    }

    @Published private(set) var phase: Phase = .launching
    @Published private(set) var session: SessionOverview?
    @Published private(set) var deviceContext: DeviceContext?
    @Published private(set) var meta: ServerMeta?
    @Published private(set) var live: LiveStore?
    @Published private(set) var selectedLocationId: String?
    /// Made with the account or by using the one before; on screen until its owner says it is saved.
    @Published private(set) var recoveryCode: String?
    /// When the code was made that its owner last said is written down.
    @Published private var confirmedCode: Date?
    /// Shown on the sign-in or unlock screen after access ends (revoked, locked, signed out elsewhere).
    @Published var notice: String?

    let api: APIClient?
    /// A restaurant that was created while the session that lists it could not be loaded. Trying
    /// again with the same details opens it, and does not create a second one.
    private var madeButNotOpened: (details: JSONValue, locationId: String)?
    private var openingRestaurant = false
    /// A PIN is being checked over a board that stays on screen. The server ends the session before it
    /// as soon as the PIN is right, and may say so before its answer is here.
    private var changingHands = false
    private var endedMeanwhile: APIError?
    /// The open session belongs to whoever entered their PIN last, and the name on screen to the person
    /// before: the server has not said yet who it is. Meanwhile nobody acts.
    private var nameless = false

    private static let sessionKey = "session-token"
    private static let deviceKey = "device-token"

    init(api: APIClient? = AppConfig.apiBaseURL.map { APIClient(baseURL: $0) }) {
        self.api = api
        #if DEBUG
        if ProcessInfo.processInfo.environment["RELAY_UI_RESET"] == "1" {
            Keychain.set(nil, for: Self.sessionKey)
            Keychain.set(nil, for: Self.deviceKey)
            UserDefaults.standard.removeObject(forKey: "selectedLocationId")
        }
        #endif
    }

    var environmentLabel: String? { session?.environment.label ?? meta?.environment.label }
    var isPaired: Bool { api?.deviceToken != nil }

    var workspace: Workspace? {
        guard let session else { return nil }
        for business in session.businesses {
            for location in business.locations where location.id == selectedLocationId {
                return Workspace(businessId: business.id, businessName: business.name, role: business.role, isDemo: business.isDemo, location: location,
                                 deviceMode: session.device?.mode, deviceLabel: session.device?.label, userName: session.user.displayName)
            }
        }
        return nil
    }

    // MARK: Launch

    /// Connects and works out which screen to show. `quietly` keeps the current screen up while
    /// trying, for the automatic retries behind the "Can't reach the server" screen.
    func start(quietly: Bool = false) async {
        guard let api else {
            phase = .notConfigured
            return
        }
        api.sessionToken = Keychain.get(Self.sessionKey)
        api.deviceToken = Keychain.get(Self.deviceKey)
        selectedLocationId = UserDefaults.standard.string(forKey: "selectedLocationId")
        if !quietly { phase = .launching }
        do {
            meta = try await api.get("/meta", credential: .none)
        } catch {
            phase = .unreachable
            return
        }
        if api.sessionToken != nil {
            do {
                try await loadSession()
                return
            } catch let error as APIError where error.isSessionEnded || error.isLocked {
                setSessionToken(nil)
            } catch {
                phase = .unreachable
                return
            }
        }
        await showSignedOutOrLocked()
    }

    private func showSignedOutOrLocked() async {
        guard let api else { return }
        session = nil
        if api.deviceToken != nil {
            do {
                deviceContext = try await api.get("/auth/device", credential: .device)
                phase = .deviceLocked
                return
            } catch let error as APIError where error.status == 401 || error.status == 404 {
                // The pairing was revoked by a manager.
                setDeviceToken(nil)
                deviceContext = nil
                notice = String(localized: "This device is no longer paired with the restaurant. Ask a manager for a new pairing code.")
            } catch {
                phase = .unreachable
                return
            }
        }
        phase = .signedOut
    }

    /// `opening` is a restaurant this person just made or opened. It is chosen only once the session
    /// that lists it has loaded, so a failure leaves them where they were.
    private func loadSession(opening: String? = nil) async throws {
        guard let api else { throw APIError.notConfigured }
        let token = api.sessionToken
        let overview: SessionOverview = try await api.get("/session")
        // Somebody entered their PIN meanwhile: this is about the person before them.
        guard token == api.sessionToken else { return }
        enter(overview, opening: opening)
    }

    private func enter(_ overview: SessionOverview, opening: String? = nil) {
        let inDemo = workspace?.isDemo
        session = overview
        select(locationId: overview.location(opening: opening, current: selectedLocationId, inDemo: inDemo))
        nameless = false
        live?.noteSomebody()
        if overview.pinRequired == true { live?.noteLeftAlone() }
        notice = nil
        phase = .ready
    }

    /// The location being followed is no longer open to this person, who is still signed in: they
    /// were removed from it, or the demo was started over somewhere else. Go where they still may.
    private func leaveClosed(_ closed: LiveStore) async {
        guard let api else { return }
        var pause = 1.0
        while live === closed {
            // Whoever starts the demo over here is taken to the new one by that.
            if !openingRestaurant {
                do {
                    let overview: SessionOverview = try await api.get("/session")
                    guard live === closed else { return }
                    enter(overview)
                    guard live === closed else { return }
                    // The server still lists it: follow it again, though not at once.
                    try? await Task.sleep(for: .seconds(10))
                    if live === closed { closed.start() }
                    return
                } catch let error as APIError where error.isSessionEnded || error.isLocked {
                    if live === closed { accessLost(error) }
                    return
                } catch {
                    // Not reached: the screen says that it is reconnecting, and this tries again.
                }
            }
            try? await Task.sleep(for: .seconds(pause))
            pause = min(pause * 2, 10)
        }
    }

    private func liveEnded(_ error: APIError) {
        // A shared device belongs to one location, so there it asks for a PIN again.
        if error.isLocationClosed, session?.device == nil, let live {
            Task { await leaveClosed(live) }
        } else {
            sessionLost(error, token: api?.sessionToken)
        }
    }

    /// Re-reads access after something changed it (a new restaurant, an updated grant).
    func reloadSession() async {
        let token = api?.sessionToken
        do {
            try await loadSession()
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            sessionLost(error, token: token)
        } catch {
            // Keep the current session on a transient failure.
        }
    }

    func select(locationId: String?) {
        if locationId != selectedLocationId || live == nil || live?.locationId != locationId {
            // Nothing from one location or business is carried into another.
            live?.clear()
            live = nil
            selectedLocationId = locationId
            UserDefaults.standard.set(locationId, forKey: "selectedLocationId")
            if let locationId, let api {
                let store = LiveStore(api: api, locationId: locationId) { [weak self] error in self?.liveEnded(error) }
                live = store
                store.start()
            }
        }
    }

    // MARK: Signing in and out

    func signIn(email: String, password: String) async throws {
        guard let api else { throw APIError.notConfigured }
        let token: TokenResponse = try await api.post("/auth/signin", body: ["email": .string(email), "password": .string(password)], credential: .none)
        setSessionToken(token.token)
        try await loadSession()
    }

    func signUp(name: String, email: String, password: String) async throws {
        guard let api else { throw APIError.notConfigured }
        let answer: TokenAndCode = try await api.post("/auth/signup", body: ["displayName": .string(name), "email": .string(email), "password": .string(password)], credential: .none)
        await showCode(answer)
    }

    /// For an owner who forgot the password: a new one, with their email and the code they saved.
    func recover(email: String, code: String, password: String) async throws {
        guard let api else { throw APIError.notConfigured }
        let answer: TokenAndCode
        do {
            answer = try await api.post("/auth/recovery-code/use", body: ["email": .string(email), "code": .string(code), "password": .string(password)], credential: .none)
        } catch let error as APIError {
            throw error.worded(for: .recovery)
        }
        await showCode(answer)
    }

    /// The recovery code is never sent again, so it is shown before anything else, whatever happens
    /// to the connection meanwhile. What comes after it loads behind it.
    private func showCode(_ answer: TokenAndCode) async {
        setSessionToken(answer.token)
        recoveryCode = answer.recoveryCode
        phase = .launching
        do {
            try await loadSession()
        } catch {
            phase = .unreachable
        }
    }

    /// The code on screen is written down.
    func recoveryCodeSaved() {
        guard let code = recoveryCode else { return }
        recoveryCode = nil
        confirmRecoveryCode(code)
    }

    /// Tells the server that its owner has this code. When that does not arrive, Setup goes on
    /// reminding them.
    func confirmRecoveryCode(_ code: String) {
        guard let api else { return }
        Task {
            let answer: CodeSaved? = try? await api.post("/auth/recovery-code/saved", body: ["code": .string(code)])
            if let createdAt = answer?.createdAt { confirmedCode = createdAt }
            if phase == .ready { await reloadSession() }
        }
    }

    /// When the code was made that its owner has written down. Nil when there is none.
    var savedRecoveryCode: Date? {
        guard let user = session?.user, let made = user.recoveryCodeCreatedAt else { return nil }
        // The session may have been asked for before the code was confirmed, and answered after.
        return user.recoveryCodeSaved == true || made == confirmedCode ? made : nil
    }

    /// A new recovery code in place of the one before. It is shown once.
    func createRecoveryCode(password: String) async throws -> String {
        guard let api else { throw APIError.notConfigured }
        let made: RecoveryCode
        do {
            made = try await api.post("/auth/recovery-code", body: ["password": .string(password)])
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            accessLost(error)
            throw error
        } catch let error as APIError {
            throw error.worded(for: .password)
        }
        return made.recoveryCode
    }

    /// Accepts an invitation. Kitchen staff get no session here: they unlock a paired device with their PIN.
    /// `newPassword` is for someone who worked here before and forgot theirs.
    func redeemInvitation(code: String, password: String, pin: String?, newPassword: Bool = false) async throws -> RedeemResponse {
        guard let api else { throw APIError.notConfigured }
        var body: [String: JSONValue] = ["code": .string(code), "password": .string(password)]
        if let pin, !pin.isEmpty { body["pin"] = .string(pin) }
        if newPassword { body["newPassword"] = .bool(true) }
        let response: RedeemResponse
        do {
            response = try await api.post("/auth/invitations/redeem", body: .object(body), credential: .none)
        } catch let error as APIError {
            throw error.worded(for: .invitation)
        }
        if let token = response.token { try await enter(with: token) }
        return response
    }

    /// Uses the code the owner handed over to choose a new password, and signs in with it.
    func resetPassword(code: String, password: String) async throws {
        guard let api else { throw APIError.notConfigured }
        let token: TokenResponse
        do {
            token = try await api.post("/auth/password/reset", body: ["code": .string(code), "password": .string(password)], credential: .none)
        } catch let error as APIError {
            throw error.worded(for: .passwordCode)
        }
        try await enter(with: token.token)
    }

    /// The code that gave this sign-in works once, so a connection that drops right after it must not
    /// send the person back to the code: the "Can't reach the server" screen carries on from here.
    private func enter(with token: String) async throws {
        setSessionToken(token)
        do {
            try await loadSession()
        } catch let error as APIError where error.isUnreachable || (error.status ?? 0) >= 500 {
            phase = .unreachable
        }
    }

    /// This sign-in stays; every other one of this account ends. An owner's recovery code ends too, and
    /// the next one is the answer.
    func changePassword(current: String, new: String) async throws -> String? {
        guard let api else { throw APIError.notConfigured }
        do {
            let changed: PasswordChanged = try await api.post("/auth/password", body: ["currentPassword": .string(current), "newPassword": .string(new)])
            return changed.recoveryCode
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            accessLost(error)
            throw error
        } catch let error as APIError {
            throw error.worded(for: .password)
        }
    }

    func createRestaurant(businessName: String, locationName: String, timezone: String, cutoff: String) async throws {
        let details: JSONValue = [
            "businessName": .string(businessName), "locationName": .string(locationName), "timezone": .string(timezone), "serviceDayCutoff": .string(cutoff),
        ]
        try await openRestaurant {
            if let made = self.madeButNotOpened, made.details == details { return made.locationId }
            let created: CreatedBusiness = try await $0.post("/businesses", body: details)
            self.madeButNotOpened = (details, created.locationId)
            return created.locationId
        }
        madeButNotOpened = nil
    }

    /// Adds a location to the restaurant that is open, and opens it.
    func createLocation(name: String, timezone: String, cutoff: String) async throws {
        guard let businessId = workspace?.businessId else { throw APIError.notConfigured }
        let known = session
        let details: JSONValue = ["locationName": .string(name), "timezone": .string(timezone), "serviceDayCutoff": .string(cutoff)]
        try await openRestaurant {
            if let made = self.madeButNotOpened, made.details == details { return made.locationId }
            do {
                let created: CreatedBusiness = try await $0.post("/businesses/\(businessId)/locations", body: details)
                self.madeButNotOpened = (details, created.locationId)
                return created.locationId
            } catch let error as APIError where error.code == "LOCATION_EXISTS" {
                // It may be the one just asked for, when the answer to that was lost on the way.
                let overview: SessionOverview = try await $0.get("/session")
                guard let made = overview.added(named: name, to: businessId, since: known) else { throw error }
                return made
            }
        }
        madeButNotOpened = nil
    }

    /// Opens this person's demo restaurant, making it the first time. Starting over replaces it.
    func openDemo(startOver: Bool = false) async throws {
        try await openRestaurant {
            let demo: OpenedDemo = try await $0.post("/demo-restaurant", body: ["timezone": .string(TimeZone.current.identifier), "startOver": .bool(startOver)])
            return demo.locationId
        }
    }

    private func openRestaurant(_ make: (APIClient) async throws -> String) async throws {
        guard let api else { throw APIError.notConfigured }
        openingRestaurant = true
        defer { openingRestaurant = false }
        do {
            let locationId = try await make(api)
            try await loadSession(opening: locationId)
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            accessLost(error)
            throw error
        }
    }

    func pairDevice(code: String) async throws {
        guard let api else { throw APIError.notConfigured }
        let response: EnrollResponse = try await api.post("/auth/devices/enroll", body: ["code": .string(code)], credential: .none)
        // A paired device belongs to the restaurant: any personal sign-in on it ends.
        if api.sessionToken != nil { await endSessionOnServer() }
        setSessionToken(nil)
        setDeviceToken(response.deviceToken)
        notice = nil
        await showSignedOutOrLocked()
    }

    /// The people who may enter a PIN here. The lock screen has them already; a board that was left
    /// alone asks when it needs them.
    func loadStaff() async throws {
        guard let api else { throw APIError.notConfigured }
        deviceContext = try await api.get("/auth/device", credential: .device)
    }

    /// Opens a session with a person's PIN: from the lock screen, or over a board that was left alone,
    /// which then stays on screen and goes on with the new session.
    func unlock(membershipId: String, pin: String) async throws {
        guard let api else { throw APIError.notConfigured }
        if phase == .ready, let live { return try await changeHands(on: live, membershipId: membershipId, pin: pin) }
        // Each step is timed in the device's log, without names or secrets, so a slow unlock can
        // be traced to the step that was slow.
        Self.access.notice("Unlock: asking the server")
        let token: TokenResponse = try await api.post("/auth/device/unlock", body: ["membershipId": .string(membershipId), "pin": .string(pin)], credential: .device)
        Self.access.notice("Unlock: accepted")
        setSessionToken(token.token)
        Self.access.notice("Unlock: session saved")
        try await loadSession()
        Self.access.notice("Unlock: open")
    }

    private func changeHands(on board: LiveStore, membershipId: String, pin: String) async throws {
        guard let api, !changingHands else { throw CancellationError() }
        changingHands = true
        do {
            let token: TokenResponse = try await api.post("/auth/device/unlock", body: ["membershipId": .string(membershipId), "pin": .string(pin)], credential: .device)
            setSessionToken(token.token)
        } catch {
            // Not accepted, and the session before it is over too: there is no board to go back to.
            let ended = endedMeanwhile
            changingHands = false
            endedMeanwhile = nil
            if let ended { accessLost(ended) }
            throw error
        }
        // From here on, what is said about an ended session is about the new one. The board lets go of
        // the session before it in the same step.
        changingHands = false
        endedMeanwhile = nil
        nameless = true
        let theirs = api.sessionToken
        let reading = Task { await board.carryOn() }
        // The name, what they may do and the right to act come together. When the server cannot say who
        // it is, the PIN stays on screen with the reason, and the board goes on asking for one.
        do {
            let overview: SessionOverview = try await WhoIsHere.read { try await api.get("/session") }
            guard api.sessionToken == theirs, live === board else { throw CancellationError() }
            enter(overview)
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            sessionLost(error, token: theirs)
            throw error
        }
        await reading.value
    }

    private static let access = Logger(subsystem: "com.nevora.relay", category: "access")

    /// Locks a shared device so the next person must enter their own PIN.
    func lock() async {
        guard let api else { return }
        let _: JSONValue? = try? await api.post("/auth/lock")
        leaveSession(message: nil)
    }

    func signOut() async {
        await endSessionOnServer()
        leaveSession(message: nil)
    }

    /// Removes the pairing from this device's lock screen. The server checks the PIN belongs to
    /// someone who manages devices and removes the device from its own list, so nothing is left
    /// showing as paired. A manager can also remove it from the Devices screen.
    func removePairing(membershipId: String, pin: String) async throws {
        guard let api else { throw APIError.notConfigured }
        do {
            let _: JSONValue = try await api.post("/auth/device/unpair", body: ["membershipId": .string(membershipId), "pin": .string(pin)], credential: .device)
        } catch let error as APIError where error.code == "DEVICE_REVOKED" || error.code == "DEVICE_NOT_PAIRED" {
            // A manager already removed this device: the server has nothing left to forget.
        }
        setDeviceToken(nil)
        deviceContext = nil
        leaveSession(message: nil)
    }

    private func endSessionOnServer() async {
        guard let api, api.sessionToken != nil else { return }
        let _: JSONValue? = try? await api.post("/auth/signout")
    }

    /// A request sent with `token` was told that its session ended or was locked. When a PIN has
    /// replaced that session since, it says nothing about the one that is open now.
    private func sessionLost(_ error: APIError, token: String?) {
        guard token == api?.sessionToken else { return }
        if changingHands { endedMeanwhile = error } else { accessLost(error) }
    }

    /// Called from anywhere a request reports that this session ended or was locked.
    func accessLost(_ error: APIError) {
        guard phase == .ready else { return }
        let message: String
        if error.isLocked {
            message = String(localized: "This device was locked. Enter your PIN to continue.")
        } else if isPaired {
            message = String(localized: "Your session on this device ended. Enter your PIN to continue.")
        } else {
            message = String(localized: "Your access ended. Sign in again to continue.")
        }
        leaveSession(message: message)
    }

    private func leaveSession(message: String?) {
        // Drop everything scoped to the person and place before showing anything else.
        live?.clear()
        live = nil
        session = nil
        madeButNotOpened = nil
        nameless = false
        selectedLocationId = nil
        UserDefaults.standard.removeObject(forKey: "selectedLocationId")
        setSessionToken(nil)
        notice = message
        phase = .launching
        Task { await showSignedOutOrLocked() }
    }

    private func setSessionToken(_ token: String?) {
        api?.sessionToken = token
        Keychain.set(token, for: Self.sessionKey)
    }

    private func setDeviceToken(_ token: String?) {
        api?.deviceToken = token
        Keychain.set(token, for: Self.deviceKey)
    }

    // MARK: Foreground and background

    func enteredBackground() {
        live?.stop()
    }

    func becameActive() async {
        guard phase == .ready else {
            if phase == .unreachable { await start() }
            return
        }
        // Access may have changed while the app was away.
        await reloadSession()
        live?.start()
        await live?.refresh()
    }

    // MARK: Requests scoped to the current location

    func get<T: Decodable>(_ path: String, query: [String: String?] = [:]) async throws -> T {
        guard let api, let locationId = selectedLocationId else { throw APIError.notConfigured }
        let token = api.sessionToken
        do {
            return try await api.get("/locations/\(locationId)\(path)", query: query)
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            sessionLost(error, token: token)
            throw error
        }
    }

    func post<T: Decodable>(_ path: String, body: JSONValue = .object([:])) async throws -> T {
        guard let api, let locationId = selectedLocationId else { throw APIError.notConfigured }
        let token = api.sessionToken
        do {
            return try await api.post("/locations/\(locationId)\(path)", body: body)
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            sessionLost(error, token: token)
            throw error
        }
    }

    func download(_ path: String, query: [String: String?] = [:]) async throws -> URL {
        guard let api, let locationId = selectedLocationId else { throw APIError.notConfigured }
        let file = try await api.download("/locations/\(locationId)\(path)", query: query)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(file.filename)
        try file.data.write(to: url, options: [.atomic, .completeFileProtection])
        return url
    }

    /// Sends one command. The same command ID is reused for every retry, so a lost response can
    /// never apply the action twice: the server returns the original outcome.
    @discardableResult
    func command(_ type: String, _ payload: JSONValue) async throws -> CommandReceipt {
        guard let api, let locationId = selectedLocationId else { throw APIError.notConfigured }
        guard !nameless else { throw APIError.pinRequired }
        let commandId = UUID().uuidString.lowercased()
        let body: JSONValue = ["commandId": .string(commandId), "type": .string(type), "payload": payload]
        var attempt = 0
        let delivery = Delivery()
        while true {
            let token = api.sessionToken
            do {
                let receipt: CommandReceipt = try await Delivery.$current.withValue(delivery) { try await api.post("/locations/\(locationId)/commands", body: body) }
                return receipt
            } catch APIError.unreachable {
                attempt += 1
                // The answer was lost, or the request never arrived. Ask what happened before sending again.
                if let known: CommandReceipt = try? await api.get("/locations/\(locationId)/commands/\(commandId)") {
                    return known
                }
                if attempt >= 3 { throw delivery.error }
                try await Task.sleep(for: .seconds(Double(attempt)))
            } catch let error as APIError where error.needsPin {
                // The board stays. Whoever tapped is asked for their PIN over it.
                if token == api.sessionToken { live?.noteLeftAlone() }
                throw error
            } catch let error as APIError where error.isSessionEnded || error.isLocked {
                sessionLost(error, token: token)
                throw error
            }
        }
    }
}
