import Foundation
import os
import SwiftUI
import UIKit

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
    /// The practice kitchen has no POS to connect.
    var showsPOS: Bool { !isDemo && canAny(["pos.manage", "diagnostics.view"]) }
    /// From the owner's own sign-in only, and never in the practice kitchen, which has one location.
    var mayAddLocation: Bool { role == "owner" && !isDemo && !isSharedDevice }
    var seesKitchen: Bool { canAny(["kitchen.view", "expedite.view", "kitchen.work"]) }
    var seesProblems: Bool { canAny(["exceptions.manage", "expedite.view", "diagnostics.view"]) }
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
    @Published var codeReceiptMissing = false
    /// Shown on the sign-in or unlock screen after access ends (revoked, locked, signed out elsewhere).
    @Published var notice: String?
    /// The notice confirms something the person did, and is not a warning.
    @Published private(set) var noticeIsGood = false
    /// "Keep me signed in on this iPhone": chosen on the sign-in screen, for the sign-in that follows.
    @Published var keepSignedIn = false

    let api: APIClient?
    /// Face ID before Relay shows anything, for whoever turned it on.
    let appLock: AppLock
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
    /// The account is being deleted. Its session ends with it, which is then no news.
    private var deletingAccount = false

    private static let sessionKey = "session-token"
    private static let deviceKey = "device-token"

    init(api: APIClient? = AppConfig.apiBaseURL.map { APIClient(baseURL: $0) }, appLock: AppLock? = nil) {
        self.api = api
        self.appLock = appLock ?? AppLock.onThisDevice()
        #if DEBUG
        if ProcessInfo.processInfo.environment["RELAY_UI_RESET"] == "1" {
            Keychain.set(nil, for: Self.sessionKey)
            Keychain.set(nil, for: Self.deviceKey)
            UserDefaults.standard.removeObject(forKey: "selectedLocationId")
            self.appLock.forget()
        }
        #endif
        // Before anything can be shown.
        self.appLock.started(signedIn: Keychain.get(Self.sessionKey) != nil, paired: Keychain.get(Self.deviceKey) != nil)
    }

    var minimumPasswordLength: Int { meta?.minimumPasswordLength ?? 10 }
    /// Without mail, everything that needs it is left out.
    var sendsEmail: Bool { meta?.sendsEmail == true }
    /// An account made with emailed codes has none until its owner creates one.
    var hasPassword: Bool { session?.user.hasPassword != false }
    /// A code only goes to an address that is known to be theirs.
    var canProveByEmail: Bool { sendsEmail && session?.user.emailConfirmed == true }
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
        #if RELAY_SAMPLES || DEBUG
        // A signed-out trial user can practice entirely offline. Never replace a
        // saved sign-in or a paired device with the account picker.
        if SampleAccount.enabled, api.sessionToken == nil, api.deviceToken == nil {
            phase = .signedOut
            return
        }
        #endif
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
                if error.isAccountDeleted {
                    accountIsGone()
                    return
                }
                setSessionToken(nil)
                appLock.sessionEnded()
            } catch {
                phase = .unreachable
                return
            }
        }
        await showSignedOutOrLocked()
    }

    /// Who may unlock this device may have changed since it was read. Somebody can be entering a PIN
    /// meanwhile: once that has let them in, this answer says nothing any more.
    private func readPairingAgain() async {
        guard let api else { return }
        do {
            let context: DeviceContext = try await api.get("/auth/device", credential: .device)
            if phase == .deviceLocked { deviceContext = context }
        } catch let error as APIError where error.status == 401 || error.status == 404 {
            if phase == .deviceLocked { await showSignedOutOrLocked() }
        } catch {
            // What was read before still opens it: a moment without the server must not take the PIN pad away.
            if phase == .deviceLocked, deviceContext == nil { phase = .unreachable }
        }
    }

    #if RELAY_SAMPLES || DEBUG
    func prepareManualSignIn() async {
        guard SampleAccount.enabled, phase == .signedOut, let api, meta == nil else { return }
        let result: ServerMeta? = try? await api.get("/meta", credential: .none)
        if !Task.isCancelled, phase == .signedOut { meta = result }
    }
    #endif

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
                noticeIsGood = false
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
    private func loadSession(opening: String? = nil, leaving: @MainActor () async -> Void = {}) async throws {
        guard let api else { throw APIError.notConfigured }
        let token = api.sessionToken
        let overview: SessionOverview = try await api.get("/session")
        // Somebody entered their PIN meanwhile: this is about the person before them.
        guard token == api.sessionToken else { return }
        await leaving()
        guard token == api.sessionToken else { return }
        enter(overview, opening: opening)
    }

    private func enter(_ overview: SessionOverview, opening: String? = nil) {
        let inDemo = workspace?.isDemo
        session = overview
        appLock.belongs(to: overview.user.id, paired: isPaired || overview.device != nil)
        select(locationId: overview.location(opening: opening, current: selectedLocationId, inDemo: inDemo))
        nameless = false
        live?.noteSomebody()
        if overview.pinRequired == true { live?.noteLeftAlone() }
        notice = nil
        keepSignedIn = false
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
            KeptAnswers.forget()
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

    /// What every sign-in says about this device: "iPhone" or "iPad", so that the person finds it in
    /// their list, and whether they chose to stay signed in. Never the name they gave the device.
    private func signingIn(_ fields: [String: JSONValue]) -> JSONValue {
        var body = fields
        body["deviceLabel"] = .string(UIDevice.current.model)
        if keepSignedIn, !isPaired { body["remember"] = true }
        return .object(body)
    }

    /// A request made before there is a session, with its refusal in the words of its form.
    private func ask<T: Decodable & Sendable>(_ path: String, _ body: JSONValue, _ form: AccessForm) async throws -> T {
        guard let api else { throw APIError.notConfigured }
        do {
            return try await api.post(path, body: body, credential: .none)
        } catch let error as APIError {
            throw error.worded(for: form)
        }
    }

    func signIn(email: String, password: String) async throws {
        let token: TokenResponse = try await ask("/auth/signin", signingIn(["email": .string(email), "password": .string(password)]), .signIn)
        try await enter(with: token.token)
    }

    func signUp(name: String, email: String, password: String) async throws {
        let answer: TokenAndCode = try await ask("/auth/signup", signingIn(["displayName": .string(name), "email": .string(email), "password": .string(password)]), .signUp)
        await showCode(answer)
    }

    /// For an owner who forgot the password: a new one, with their email and the code they saved.
    func recover(email: String, code: String, password: String) async throws {
        let answer: TokenAndCode = try await ask("/auth/recovery-code/use", signingIn(["email": .string(email), "code": .string(code), "password": .string(password)]), .recovery)
        await showCode(answer)
    }

    // MARK: Codes by email

    func askForSignInCode(email: String) async throws -> EmailChallenge { try await ask("/auth/email-code", ["email": .string(email)], .emailCode) }

    func signIn(challenge: String, code: String) async throws {
        let token: TokenResponse = try await ask("/auth/email-code/use", signingIn(["challengeId": .string(challenge), "code": .string(code)]), .emailCode)
        try await enter(with: token.token)
    }

    func askForSignUpCode(name: String, email: String) async throws -> EmailChallenge {
        try await ask("/auth/signup/code", ["displayName": .string(name), "email": .string(email)], .signUp)
    }

    func signUp(challenge: String, code: String) async throws {
        let answer: TokenAndCode = try await ask("/auth/signup/code/use", signingIn(["challengeId": .string(challenge), "code": .string(code)]), .emailCode)
        await showCode(answer)
    }

    func askForPasswordCode(email: String) async throws -> EmailChallenge { try await ask("/auth/password/email", ["email": .string(email)], .emailCode) }

    func newPassword(_ password: String, challenge: String, code: String) async throws {
        let answer: TokenAndMaybeCode = try await ask("/auth/password/email/use", signingIn(["challengeId": .string(challenge), "code": .string(code), "password": .string(password)]), .emailCode)
        if let recoveryCode = answer.recoveryCode {
            await showCode(TokenAndCode(token: answer.token, recoveryCode: recoveryCode))
        } else {
            try await enter(with: answer.token)
        }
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
        let sessionToken = api.sessionToken
        Task {
            do {
                let answer: CodeSaved = try await api.post("/auth/recovery-code/saved", body: ["code": .string(code)])
                guard api.sessionToken == sessionToken else { return }
                codeReceiptMissing = false
                if let createdAt = answer.createdAt { confirmedCode = createdAt }
            } catch {
                // The code remains valid. Do not keep its plaintext for a later attempt.
                guard api.sessionToken == sessionToken else { return }
                codeReceiptMissing = true
            }
            if phase == .ready { await reloadSession() }
        }
    }

    /// When the code was made that its owner has written down. Nil when there is none.
    var savedRecoveryCode: Date? {
        guard let user = session?.user, let made = user.recoveryCodeCreatedAt else { return nil }
        // The session may have been asked for before the code was confirmed, and answered after.
        return user.recoveryCodeSaved == true || made == confirmedCode ? made : nil
    }

    /// Accepts an invitation. Kitchen staff get no session here: they unlock a paired device with their PIN.
    /// `newPassword` is for someone who worked here before and forgot theirs.
    func redeemInvitation(code: String, password: String, pin: String?, newPassword: Bool = false) async throws -> RedeemResponse {
        var body: [String: JSONValue] = ["code": .string(code), "password": .string(password)]
        if let pin, !pin.isEmpty { body["pin"] = .string(pin) }
        if newPassword { body["newPassword"] = .bool(true) }
        let response: RedeemResponse = try await ask("/auth/invitations/redeem", signingIn(body), .invitation)
        if let token = response.token { try await enter(with: token) }
        return response
    }

    /// Uses the code the owner handed over to choose a new password, and signs in with it.
    func resetPassword(code: String, password: String) async throws {
        let token: TokenResponse = try await ask("/auth/password/reset", signingIn(["code": .string(code), "password": .string(password)]), .passwordCode)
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

    // MARK: The person's own account

    /// A request about the account of whoever is signed in, with its refusal in their language.
    private func account<T: Decodable & Sendable>(_ path: String, _ body: JSONValue = .object([:]), _ form: AccessForm = .account) async throws -> T {
        try await asMyself(form) { try await $0.post(path, body: body) }
    }

    private func asMyself<T>(_ form: AccessForm = .account, _ send: (APIClient) async throws -> T) async throws -> T {
        guard let api else { throw APIError.notConfigured }
        let token = api.sessionToken
        do {
            return try await send(api)
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            sessionLost(error, token: token)
            throw error
        } catch let error as APIError {
            throw error.worded(for: form)
        }
    }

    /// A new recovery code in place of the one before. It is shown once.
    func createRecoveryCode(_ proof: Proof) async throws -> String {
        let body: JSONValue
        if case let .password(password) = proof { body = ["password": .string(password)] } else { body = ["proof": proof.json] }
        let made: RecoveryCode = try await account("/auth/recovery-code", body)
        return made.recoveryCode
    }

    /// This sign-in stays; every other one of this account ends. An owner's recovery code ends too, and
    /// the next one is the answer.
    func changePassword(current: String, new: String) async throws -> String? {
        let changed: PasswordChanged = try await account("/auth/password", ["currentPassword": .string(current), "newPassword": .string(new)], .password)
        return changed.recoveryCode
    }

    /// The first password of an account that signs in with emailed codes.
    func createPassword(_ new: String, proof: Proof) async throws -> String? {
        let changed: PasswordChanged = try await account("/auth/password/create", ["newPassword": .string(new), "proof": proof.json], .password)
        return changed.recoveryCode
    }

    /// Proves the address the account has.
    func askToConfirmEmail() async throws -> EmailChallenge { try await account("/auth/email/confirm") }
    func askToChangeEmail(to email: String, proof: Proof) async throws -> EmailChallenge { try await account("/auth/email/change", ["email": .string(email), "proof": proof.json]) }
    func askForProofCode() async throws -> EmailChallenge { try await account("/auth/proof-code") }

    /// The code that came back confirms the address it was sent to.
    func confirmEmail(challenge: String, code: String) async throws {
        let _: EmailConfirmed = try await account("/auth/email/confirm/use", ["challengeId": .string(challenge), "code": .string(code)], .emailCode)
        await reloadSession()
    }

    func signIns() async throws -> SignInList { try await asMyself { try await $0.get("/auth/sessions") } }

    func endSignIn(_ id: String) async throws { let _: SignInsEnded = try await account("/auth/sessions/end", ["sessionId": .string(id)]) }

    /// Every other sign-in of this person ends. Paired kitchen devices are not sign-ins of a person.
    func endOtherSignIns() async throws -> Int {
        let answer: SignInsEnded = try await account("/auth/sessions/end-others")
        return answer.ended
    }

    func deletionPreview() async throws -> DeletionPreview { try await asMyself { try await $0.get("/auth/account/deletion") } }

    /// Deletes the account, once. The board stops first: the session ends with the account, and that
    /// must not be told as if somebody had taken the access away.
    func deleteAccount(proof: Proof, restaurants: JSONValue) async throws {
        guard let api else { throw APIError.notConfigured }
        guard !deletingAccount else { throw CancellationError() }
        deletingAccount = true
        live?.stop()
        do {
            try await AccountDeletion.carryOut {
                let _: AccountDeleted = try await api.post("/auth/account/delete", body: ["proof": proof.json, "restaurants": restaurants])
            }
        } catch {
            deletingAccount = false
            let refusal = error as? APIError
            if let refusal, refusal.isSessionEnded || refusal.isLocked { accessLost(refusal) } else { live?.start() }
            guard let refusal else { throw error }
            if refusal.isUnreachable {
                throw APIError.server(status: 503, code: "NO_ANSWER", message: String(localized: "Relay didn’t answer, so your account may already be deleted. Try again once you’re connected."),
                                      reasons: [], retryAfterSeconds: nil)
            }
            throw refusal.worded(for: .account)
        }
        deletingAccount = false
        accountIsGone()
    }

    /// Nothing of the account stays on this device: not the sign-in, the place, the Face ID choice or a
    /// file that was exported.
    private func accountIsGone() {
        let exported = (try? FileManager.default.contentsOfDirectory(at: FileManager.default.temporaryDirectory, includingPropertiesForKeys: nil)) ?? []
        for file in exported where file.pathExtension == "csv" { try? FileManager.default.removeItem(at: file) }
        appLock.forget()
        recoveryCode = nil
        confirmedCode = nil
        codeReceiptMissing = false
        leaveSession(message: String(localized: "Your account was deleted."), good: true)
    }

    /// `leaving` runs once it is made and before it is shown: a sheet closes there, over the place it was opened from.
    func createRestaurant(businessName: String, locationName: String, timezone: String, cutoff: String, leaving: @escaping @MainActor () async -> Void = {}) async throws {
        let details: JSONValue = [
            "businessName": .string(businessName), "locationName": .string(locationName), "timezone": .string(timezone), "serviceDayCutoff": .string(cutoff),
        ]
        try await openRestaurant {
            if let made = self.madeButNotOpened, made.details == details { return made.locationId }
            let created: CreatedBusiness = try await $0.post("/businesses", body: details)
            self.madeButNotOpened = (details, created.locationId)
            return created.locationId
        } leaving: {
            await leaving()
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

    private func openRestaurant(_ make: (APIClient) async throws -> String, leaving: @MainActor () async -> Void = {}) async throws {
        guard let api else { throw APIError.notConfigured }
        openingRestaurant = true
        defer { openingRestaurant = false }
        do {
            let locationId = try await make(api)
            try await loadSession(opening: locationId, leaving: leaving)
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            accessLost(error)
            throw error
        }
    }

    /// What a code opens. Nil from a server that can't tell yet: then the person says it.
    func kindOfCode(_ code: String) async throws -> CodeKind? {
        do {
            let answer: CodeKindAnswer = try await ask("/auth/code/kind", ["code": .string(code)], .pairing)
            return answer.kind
        } catch let error as APIError where error.status == 404 {
            return nil
        }
    }

    func pairDevice(code: String) async throws {
        let response: EnrollResponse = try await ask("/auth/devices/enroll", ["code": .string(code)], .pairing)
        // A paired device belongs to the restaurant: any personal sign-in on it ends.
        if api?.sessionToken != nil { await endSessionOnServer() }
        setSessionToken(nil)
        setDeviceToken(response.deviceToken)
        appLock.forget()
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
        await leave(telling: "/auth/lock")
    }

    func signOut() async {
        appLock.forget()
        recoveryCode = nil
        confirmedCode = nil
        codeReceiptMissing = false
        await leave(telling: "/auth/signout")
    }

    /// The screen is cleared first, whatever the connection does, and then the server is told.
    private func leave(telling path: String) async {
        guard let api else { return }
        let goodbye = api.sessionToken == nil ? nil : api.request("POST", path, body: Data("{}".utf8))
        leaveSession(message: nil)
        if let goodbye { _ = try? await api.send(goodbye) }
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
        guard token == api?.sessionToken, !deletingAccount else { return }
        if changingHands { endedMeanwhile = error } else { accessLost(error) }
    }

    /// Called from anywhere a request reports that this session ended or was locked.
    func accessLost(_ error: APIError) {
        guard phase == .ready, !deletingAccount else { return }
        if error.isAccountDeleted { return accountIsGone() }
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

    private func leaveSession(message: String?, good: Bool = false) {
        // Drop everything scoped to the person and place before showing anything else.
        KeptAnswers.forget()
        live?.clear()
        live = nil
        session = nil
        madeButNotOpened = nil
        nameless = false
        keepSignedIn = false
        appLock.sessionEnded()
        selectedLocationId = nil
        UserDefaults.standard.removeObject(forKey: "selectedLocationId")
        setSessionToken(nil)
        notice = message
        noticeIsGood = good
        if deviceContext != nil, api?.deviceToken != nil {
            // What the locked screen needs is here already, so nothing is shown in between.
            phase = .deviceLocked
            Task { await readPairingAgain() }
        } else if api != nil, api?.deviceToken == nil {
            phase = .signedOut
        } else {
            phase = .launching
            Task { await showSignedOutOrLocked() }
        }
    }

    private func setSessionToken(_ token: String?) {
        // Another person may have entered their PIN: they see what they may see, read again.
        if token != api?.sessionToken { KeptAnswers.forget() }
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

    func get<T: Decodable & Sendable>(_ path: String, query: [String: String?] = [:]) async throws -> T {
        guard let api, let locationId = selectedLocationId else { throw APIError.notConfigured }
        let token = api.sessionToken
        do {
            return try await api.get("/locations/\(locationId)\(path)", query: query)
        } catch let error as APIError where error.isSessionEnded || error.isLocked {
            sessionLost(error, token: token)
            throw error
        }
    }

    func post<T: Decodable & Sendable>(_ path: String, body: JSONValue = .object([:])) async throws -> T {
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
