import Foundation
import SwiftUI

/// Live state for one location: a board snapshot plus the event stream that follows it.
///
/// The store never computes kitchen state. An event only says "something changed"; the store then
/// reloads the server's snapshot. If continuity cannot be proven (a gap, an expired cursor, a new
/// authority after recovery) it discards what it has and reloads.
@MainActor
final class LiveStore: ObservableObject {
    enum Connection: Equatable {
        case connecting
        case live
        /// The stream dropped, or it reported a change and the board cannot be read. What is on
        /// screen is the last known state.
        case reconnecting
    }

    @Published private(set) var board: Board?
    @Published private(set) var boardError: String?
    /// False when this person's access does not include the kitchen board.
    @Published private(set) var boardAvailable = true
    @Published private(set) var connection: Connection = .connecting { didSet { connectionChanged() } }
    /// True once the live connection has been missing for a moment. Screens show their notice from
    /// this, so opening a screen or a blip of a second never makes the page jump.
    @Published private(set) var interrupted = false
    @Published private(set) var lastSyncedAt: Date?
    /// The last time somebody asked for the board it could not be read, and what is on screen is what
    /// was there before. The next answer that is shown clears it.
    @Published private(set) var refreshFailed = false
    /// How far the server's clock is ahead of this device's, measured when the board last loaded.
    /// Deadlines the server sets (the time left to undo a Start) are read against its clock.
    @Published private(set) var serverClockOffset: TimeInterval = 0
    /// Increases whenever the server reports any change; screens watch it to refresh themselves.
    @Published private(set) var changeCount = 0
    @Published var authorityNotice: String?
    /// Nobody has used this kitchen screen for a while. Its tickets stay and keep coming, and acting
    /// takes a PIN. The server decides; this is what it last said.
    @Published private(set) var leftAlone = false
    /// A PIN was accepted and the board goes on with that session, but whose it is is not known yet.
    /// Until then nobody is here, whatever the server says about the session.
    private var nobody = false

    let locationId: String
    private let api: APIClient
    private let onAccessLost: (APIError) -> Void
    private let streamSession: URLSession
    private var runner: Task<Void, Never>?
    private var noticeTimer: Task<Void, Never>?
    /// The last position the stream told this client. Only the stream moves it.
    private var streamCursor: String?
    private var needsSnapshot = true
    /// Reads the board again after a change until it is on screen.
    private let reads = BoardReads()
    @Published private(set) var streamOpen = false

    init(api: APIClient, locationId: String, onAccessLost: @escaping (APIError) -> Void) {
        self.api = api
        self.locationId = locationId
        self.onAccessLost = onAccessLost
        let configuration = URLSessionConfiguration.ephemeral
        // The server sends a heartbeat every few seconds; silence this long means the stream is dead.
        configuration.timeoutIntervalForRequest = 25
        configuration.timeoutIntervalForResource = 60 * 60 * 12
        configuration.urlCache = nil
        streamSession = URLSession(configuration: configuration)
        reads.read = { [weak self] in try await self?.loadSnapshot(adoptCursor: false, gently: true) }
        reads.failed = { [weak self] error in self?.readFailed(error) ?? false }
    }

    var isStale: Bool { connection != .live }

    func start() {
        guard runner == nil else { return }
        connectionChanged()
        runner = Task { [weak self] in
            guard let self else { return }
            await self.run()
        }
    }

    /// Stops the stream (app in background, access lost, or leaving the location).
    func stop() {
        runner?.cancel()
        runner = nil
        reads.stop()
        streamOpen = false
        if connection == .live { connection = .reconnecting }
        noticeTimer?.cancel()
        noticeTimer = nil
    }

    /// The session ended or was locked, or this place was closed to the person: there is nothing left
    /// to follow here. Until the app has moved on, the screen says that it is not up to date.
    private func ended(_ error: APIError) {
        runner?.cancel()
        runner = nil
        reads.stop()
        streamOpen = false
        connection = .reconnecting
        onAccessLost(error)
    }

    /// Live means that the stream is up and that what it reported is on screen, or is being read.
    private func showConnection() {
        guard streamOpen else { return }
        let now: Connection = reads.failing ? .reconnecting : .live
        if connection != now { connection = now }
    }

    private func connectionChanged() {
        if connection == .live {
            noticeTimer?.cancel()
            noticeTimer = nil
            if interrupted { interrupted = false }
        } else if noticeTimer == nil, !interrupted {
            noticeTimer = Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled, let self else { return }
                self.noticeTimer = nil
                if self.connection != .live { self.interrupted = true }
            }
        }
    }

    /// The server asked for a PIN, or said that it will.
    func noteLeftAlone() {
        if !leftAlone { leftAlone = true }
    }

    /// The app knows whose session the board goes on with. They can act.
    func noteSomebody() {
        guard nobody else { return }
        nobody = false
        if leftAlone { leftAlone = false }
    }

    /// Somebody entered their PIN: the same board goes on with their session. What is on screen stays
    /// until the first answer to that session replaces it, and answers still on their way to the one
    /// before it are not shown. It asks for a PIN until `noteSomebody`. Returns once the board was
    /// read, or could not be.
    func carryOn() async {
        runner?.cancel()
        runner = nil
        streamOpen = false
        reads.stop()
        reads.discard()
        nobody = true
        noteLeftAlone()
        start()
        // Their stations may be others, which no event reports. Asked for again until it is there.
        reads.need()
        await refresh()
    }

    /// Forget everything held for this location.
    func clear() {
        stop()
        reads.forget()
        board = nil
        streamCursor = nil
        needsSnapshot = true
        lastSyncedAt = nil
        refreshFailed = false
    }

    /// Manual refresh (pull to refresh, retry buttons).
    func refresh() async {
        do {
            try await loadSnapshot(adoptCursor: false)
        } catch is CancellationError {
            // Whoever asked has gone.
        } catch {
            if board == nil {
                boardError = error.userMessage
            } else if (error as? APIError)?.endsAccess != true {
                refreshFailed = true
                // Asked for again until it is there, so the notice does not wait for the next event.
                reads.need()
            }
        }
    }

    private func run() async {
        var delay = 1.0
        while !Task.isCancelled {
            do {
                if needsSnapshot { try await loadSnapshot(adoptCursor: true) }
                try await consume { delay = 1.0 }
            } catch is CancellationError {
                return
            } catch let error as APIError where error.endsAccess {
                if Task.isCancelled { return }
                ended(error)
                return
            } catch let error as APIError {
                if board == nil, boardAvailable { boardError = error.message }
            } catch {
                // A dropped connection or timeout: fall through and reconnect.
            }
            if Task.isCancelled { return }
            streamOpen = false
            connection = .reconnecting
            try? await Task.sleep(for: .seconds(delay))
            delay = min(delay * 2, 10)
        }
    }

    /// `gently`: not while a finger is on the screen, so nothing changes under a tap on its way.
    private func loadSnapshot(adoptCursor: Bool, gently: Bool = false) async throws {
        let turn = reads.ask()
        do {
            let fresh: Board = try await api.get("/locations/\(locationId)/board")
            let received = Date()
            if gently {
                await Hands.shared.lifted()
                try Task.checkCancellation()
            }
            if reads.show(turn) {
                board = fresh
                boardError = nil
                if refreshFailed { refreshFailed = false }
                boardAvailable = true
                lastSyncedAt = received
                serverClockOffset = fresh.serverTime.timeIntervalSince(received)
                let asks = nobody || fresh.pinRequired == true
                if leftAlone != asks { leftAlone = asks }
                showConnection()
            }
            if adoptCursor {
                streamCursor = fresh.cursor
                needsSnapshot = false
            }
        } catch let error as APIError where error.status == 404 {
            throw APIError.locationClosed
        } catch let error as APIError where error.status == 403 {
            // No kitchen access: the stream still reports changes for the screens this person can see.
            if reads.show(turn) {
                reads.forget()
                boardAvailable = false
                board = nil
                showConnection()
            }
            if adoptCursor {
                streamCursor = nil
                needsSnapshot = false
            }
        }
    }

    private func consume(onOpen: () -> Void) async throws {
        var request = api.request("GET", "/locations/\(locationId)/events", query: ["cursor": streamCursor])
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let bytes: URLSession.AsyncBytes
        let response: URLResponse
        do {
            (bytes, response) = try await streamSession.bytes(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw APIError.unreachable
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.unreachable }
        guard http.statusCode == 200 else {
            throw APIError.streamRefused(status: http.statusCode)
        }
        var parser = ServerEventParser()
        for try await byte in bytes {
            guard let event = parser.feed(byte) else { continue }
            // What was still on its way to a session that has been replaced says nothing about this one.
            try Task.checkCancellation()
            if event.name == "stream.open" { onOpen() }
            try handle(event)
        }
    }

    private func handle(_ event: ServerEvent) throws {
        if let end = APIError.streamEnded(by: event.name) { throw end }
        let payload = (try? RelayJSON.decoder.decode(StreamPayload.self, from: Data(event.data.utf8)))
        switch event.name {
        case "stream.open":
            streamOpen = true
            showConnection()
            if let cursor = payload?.cursor { streamCursor = cursor }
            reads.resume()
        case "heartbeat":
            showConnection()
        case "session.idle":
            // Not an ending: the stream stays open and the tickets keep coming. The board is read again
            // for what it no longer offers, such as Undo.
            noteLeftAlone()
            scheduleRefresh()
        case "cursor.advance":
            accept(payload)
        case "reset.required":
            // The server could not replay from our position. Drop what we have and reload.
            streamCursor = payload?.cursor ?? streamCursor
            scheduleRefresh()
            changeCount += 1
        case "authority.changed":
            streamCursor = payload?.cursor ?? streamCursor
            authorityNotice = String(localized: "This location was recovered from a backup. Review open orders and stock before continuing.")
            reads.discard()
            board = nil
            scheduleRefresh()
            changeCount += 1
        default:
            guard accept(payload) else { return }
            changeCount += 1
            scheduleRefresh()
        }
    }

    /// Moves the stream position, proving continuity. Returns false for an event already seen.
    @discardableResult
    private func accept(_ payload: StreamPayload?) -> Bool {
        guard let cursorText = payload?.cursor, let incoming = StreamCursor(cursorText) else { return true }
        if let knownText = streamCursor, let known = StreamCursor(knownText) {
            // Duplicate after a reconnect: already applied.
            if incoming.epoch == known.epoch, incoming.sequence <= known.sequence { return false }
            // The event does not follow the last one we were told about: something was missed.
            if let previous = payload?.previousCursor, previous != knownText {
                streamCursor = cursorText
                changeCount += 1
                scheduleRefresh()
                return false
            }
        }
        streamCursor = cursorText
        return true
    }

    private func scheduleRefresh() {
        guard boardAvailable else { return }
        reads.need()
    }

    /// Answers whether to try again.
    private func readFailed(_ error: Error) -> Bool {
        if let error = error as? APIError, error.endsAccess {
            ended(error)
            return false
        }
        if board == nil { boardError = error.userMessage }
        showConnection()
        return true
    }
}
