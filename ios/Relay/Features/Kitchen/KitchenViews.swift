import SwiftUI

enum BoardMode {
    case station, expediter
}

/// Full-screen kitchen work for a paired station or pass device.
struct KitchenShell: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    let workspace: Workspace
    let mode: BoardMode
    @State private var confirmSignOut = false
    @State private var showsWho = false

    var body: some View {
        NavigationStack {
            BoardScreen(workspace: workspace, mode: mode)
                .navigationTitle(place)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) { who }
                    ToolbarItem(placement: .topBarLeading) {
                        if workspace.isSharedDevice {
                            Button {
                                Task { await model.lock() }
                            } label: {
                                Label("Lock", systemImage: "lock.fill").labelStyle(.titleAndIcon)
                            }
                            .accessibilityIdentifier("lock-device")
                        } else {
                            Button("Sign out") { confirmSignOut = true }
                        }
                    }
                }
                .confirmationDialog("Sign out of the kitchen board?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                    Button("Sign out", role: .destructive) { Task { await model.signOut() } }
                    Button("Stay signed in", role: .cancel) {}
                } message: {
                    Text("Tickets stop showing on this device until someone signs in again.")
                }
        }
    }

    /// The pairing knows them before the first tickets are here.
    private var stations: [String] { (live.board?.stations ?? model.deviceContext?.stations ?? []).map(\.label) }

    /// What the screen is for: the first thing somebody walking up to it reads.
    private var place: String {
        switch mode {
        case .expediter: return String(localized: "Pass")
        case .station: return stations.isEmpty ? String(localized: "Station") : stations.joined(separator: " + ")
        }
    }

    /// The place, and under it whose session this is. The bar has room for a few words only, so a tap
    /// shows both in full, and VoiceOver reads them in full.
    private var who: some View {
        Button { showsWho = true } label: {
            VStack(spacing: 0) {
                Text(place).font(.headline)
                Text(workspace.userName).font(.footnote).foregroundStyle(Color.quiet)
            }
            .lineLimit(1)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // A bar does not grow with the text. Held down, it is shown large, as everything in a bar is.
        .dynamicTypeSize(...DynamicTypeSize.large)
        .accessibilityShowsLargeContentViewer { Text(verbatim: "\(place) · \(workspace.userName)") }
        .accessibilityLabel(Text(verbatim: "\(place), \(workspace.userName)"))
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint(Text("Shows the station and the name in full"))
        .accessibilityIdentifier("who-is-here")
        .popover(isPresented: $showsWho) {
            ViewThatFits(in: .vertical) {
                whoInFull
                ScrollView { whoInFull }
            }
            .presentationCompactAdaptation(.popover)
        }
    }

    private var whoInFull: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(mode == .station && !stations.isEmpty ? stations : [place], id: \.self) { name in
                Text(name).font(.headline).accessibilityAddTraits(.isHeader)
            }
            Label(workspace.userName, systemImage: "person.fill")
                .spoken(as: workspace.userName)
                .accessibilityIdentifier("who-full-name")
            Button("Done") { showsWho = false }
                .buttonStyle(.bordered)
                .controlSize(.large)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding()
        .frame(minWidth: 220, maxWidth: 340, alignment: .leading)
    }
}

/// What a cook does with the portions of a row. Taking a Ready back and "Not ready" are the same
/// command; only the first is confirmed in words, as an undo is.
enum KitchenStep {
    case start, ready, undoStart, undoReady, notReady

    var command: String {
        switch self {
        case .start: return "kitchen.startTask"
        case .ready: return "kitchen.readyTask"
        case .undoStart: return "kitchen.undoStart"
        case .undoReady, .notReady: return "kitchen.recallTask"
        }
    }
}

/// The live board. Everything on it is the server's current state; actions go to the server and
/// the board changes only when the server confirms.
struct BoardScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    @StateObject private var gate = PinGate()
    let workspace: Workspace
    let mode: BoardMode
    @State private var sheet: BoardSheet?
    /// Handed-off tickets stay available for replacements but out of the way of live work.
    @State private var showsHandedOff = false
    @State private var arrivals = Arrivals()
    @State private var newTicketCue = 0
    @AppStorage(NewTicketSound.settingKey) private var soundIsOn = true
    /// The board is in front, not behind another tab.
    @State private var isShown = false
    /// Read for what goes away by itself: a "New" mark, and the time a Hand off can be undone.
    @State private var clock = Date()
    /// Where the open tickets stand. It changes only while nobody is touching the screen.
    @State private var places: [KitchenWork.Place] = []
    /// Why the tickets may be old, once it was calm enough to say so.
    @State private var shownOldBoard: KitchenWork.OldBoard?
    @State private var shownNotice: String?
    @State private var retrying = false
    /// The rows that somebody opened, by ticket. Kept here because a ticket scrolled out of sight
    /// forgets what it holds itself, and its rows would be closed when it comes back.
    @State private var openRows: [String: Set<String>] = [:]
    /// The preparation whose total was tapped; its tickets are outlined until it is tapped again.
    @State private var highlighted: String?
    /// The portions of a row that one tap is still being sent for, as they stood when it was tapped.
    @State private var sending: [String: Portion.Task] = [:]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme

    enum BoardSheet: Identifiable {
        case decision(BoardOrder, BoardOrder.Change, String)
        /// One tap says what went wrong with a portion and sends its remake.
        case mistake(BoardOrder, Portion)
        /// The full remake form, for a reason or an outcome the one-tap choices do not cover.
        case remake(BoardOrder, Portion)
        case replacement(BoardOrder)

        var id: String {
            switch self {
            case let .decision(_, change, decision): return "decision-\(change.id)-\(decision)"
            case let .mistake(_, portion): return "mistake-\(portion.id)"
            case let .remake(_, portion): return "remake-\(portion.id)"
            case let .replacement(order): return "replacement-\(order.id)"
            }
        }
    }

    var body: some View {
        watched
            .sheet(item: $sheet) { sheetContent($0) }
            .actionFeedback(runner, felt: false)
            .pinGate(gate)
            .safeAreaInset(edge: .bottom, spacing: 0) { pinLine }
    }

    /// The board, and what happens on it by itself.
    private var watched: some View {
        Group {
            if let board = live.board {
                content(board)
                    .environment(\.ticketTargetMinutes, board.targetTicketMinutes ?? KitchenWork.defaultTargetMinutes)
            } else if !live.boardAvailable {
                ContentUnavailableView("No kitchen access", systemImage: "lock.fill", description: Text("Your role doesn’t include the kitchen board.").foregroundStyle(Color.quiet))
            } else if let error = live.boardError {
                ErrorState(message: error) { Task { await live.refresh() } }
            } else {
                LoadingState(label: String(localized: "Loading tickets…"))
            }
        }
        .background(Color(.systemGroupedBackground))
        .background(TouchWatcher().accessibilityHidden(true))
        .safeAreaInset(edge: .top, spacing: 0) { statusBar }
        // A see-through bar takes the colour of its words from what lies under it: a green Ready made
        // the station, the name and the clock white on a pale bar. In a kitchen they stay as they are.
        .toolbarBackground(barColor, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .toolbarColorScheme(colorScheme, for: .navigationBar)
        .onChange(of: liveOrders, initial: true) { _, now in places = KitchenWork.places(before: places, now: now) }
        .task(id: liveOrders.map(\.id)) { await settleTickets() }
        .task(id: "\(String(describing: oldBoard)) \(live.authorityNotice ?? "")") { await showNotices() }
        // Set anew each time a board is shown.
        .onChange(of: live.lastSyncedAt, initial: true) { _, _ in noteTickets() }
        .task(id: nextEnd) { await waitForNextEnd() }
        .onAppear {
            isShown = true
            ScreenAwake.hold()
        }
        .onDisappear {
            isShown = false
            ScreenAwake.release()
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { NewTicketSoundSwitch() }
        }
        .sensoryFeedback(.impact(weight: .heavy), trigger: newTicketCue)
    }

    @ViewBuilder private func sheetContent(_ item: BoardSheet) -> some View {
        switch item {
        case let .decision(order, change, decision):
            DecisionSheet(order: order, change: change, decision: decision, done: { runner.confirm($0) })
        case let .mistake(order, portion):
            MistakeSheet(order: order, portion: portion, atPass: mode == .expediter,
                         other: { sheet = .remake(order, portion) },
                         done: { runner.confirm($0) })
        case let .remake(order, portion):
            RemakeSheet(order: order, portion: portion, done: { runner.confirm($0) })
        case let .replacement(order):
            ReplacementSheet(order: order,
                             opening: { arrivals.opening(replacementFor: $0, at: Date()) },
                             refused: { arrivals.refused(replacementFor: $0) },
                             done: { runner.confirm($0) })
        }
    }

    /// Says that the next step takes a PIN. It lies under the tickets, so none of them moves, and it is
    /// quiet: nothing is wrong and nobody has to do anything.
    @ViewBuilder private var pinLine: some View {
        ZStack {
            if live.leftAlone, live.board != nil {
                Label("The next step asks for a PIN", systemImage: "lock.fill")
                    .font(.subheadline)
                    .foregroundStyle(Color.quiet)
                    .frame(maxWidth: .infinity, minHeight: 32)
                    .padding(.horizontal)
                    .padding(.vertical, 4)
                    .background(.bar)
                    .transition(.opacity)
                    // One thing to read out: the lock says nothing that the words do not.
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("The next step asks for a PIN")
                    .accessibilityAddTraits(.isStaticText)
                    .accessibilityIdentifier("pin-line")
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: live.leftAlone)
    }

    private var serverNow: Date { clock.addingTimeInterval(live.serverClockOffset) }

    /// When something on the board goes away by itself, by this device's clock.
    private var nextEnd: Date? {
        let undo = mode == .expediter ? (live.board?.orders ?? []).compactMap { order -> Date? in
            guard KitchenWork.canUndoHandoff(order, serverNow: serverNow) else { return nil }
            return order.run?.undoHandoffUntil?.addingTimeInterval(-live.serverClockOffset)
        } : []
        return ([arrivals.nextEnd(after: clock)].compactMap { $0 } + undo).min()
    }

    private func waitForNextEnd() async {
        guard let end = nextEnd else { return }
        do { try await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow))) } catch { return }
        // Just past it, so that no rounding leaves it standing.
        clock = max(Date(), end.addingTimeInterval(0.05))
    }

    private var liveOrders: [BoardOrder] { live.board.map(visibleOrders) ?? [] }

    /// Every ticket takes its proper place at the first calm moment, and not before one that left
    /// has been seen leaving. They glide there; without motion they change at once.
    private func settleTickets() async {
        guard places.map(\.id) != liveOrders.map(\.id) || places.contains(where: \.gone) else { return }
        do { try await Hands.shared.calm(quiet: 0.9, atLeast: 0.26) } catch { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { places = KitchenWork.settled(liveOrders) }
    }

    /// The notice stands above the tickets and moves them down, so it too waits for a calm moment,
    /// though never long: a cook has to know that the tickets are old.
    private func showNotices() async {
        guard shownOldBoard != oldBoard || shownNotice != live.authorityNotice else { return }
        do { try await Hands.shared.calm(quiet: 0.9, atMost: 2) } catch { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            shownOldBoard = oldBoard
            shownNotice = live.authorityNotice
        }
    }

    private var oldBoard: KitchenWork.OldBoard? {
        KitchenWork.oldBoard(interrupted: live.interrupted, streamOpen: live.streamOpen, refreshFailed: live.refreshFailed)
    }

    /// The connection is there and the tickets could not be read again. They stay, with their time.
    private var refreshText: String {
        guard live.board != nil, let at = live.lastSyncedAt else { return String(localized: "The tickets couldn’t be refreshed.") }
        return String(localized: "The tickets couldn’t be refreshed. They were last updated at \(Format.time(at, timeZone: workspace.timeZone)).")
    }

    private func retry() {
        guard !retrying else { return }
        retrying = true
        Task {
            await live.refresh()
            retrying = false
        }
    }

    /// While the link is down the tickets on screen are old, and the banner says how old.
    private var connectionText: String {
        if live.board == nil { return String(localized: "Connecting to the kitchen…") }
        if let at = live.lastSyncedAt {
            let time = Format.time(at, timeZone: workspace.timeZone)
            return String(localized: "Reconnecting. These tickets were last updated at \(time).")
        }
        return String(localized: "Reconnecting. Showing the last known tickets; they may be out of date.")
    }

    /// What this station still has to finish, added up over every open ticket.
    private var totals: [KitchenWork.Total] {
        guard mode == .station, let board = live.board else { return [] }
        return KitchenWork.totals(visibleOrders(board))
    }

    /// Every ticket on this station is finished and waits for the pass.
    private var nothingLeft: Bool {
        guard mode == .station, let board = live.board else { return false }
        return totals.isEmpty && !visibleOrders(board).isEmpty
    }

    /// The station's bar holds the totals and stands apart from the tickets. The pass has none, and the
    /// owner sees its large title on the same ground as the tickets.
    private var barColor: Color { mode == .station ? Color(.systemBackground) : Color(.systemGroupedBackground) }

    /// Shown only while there is something to say; an empty bar would still draw its background.
    @ViewBuilder private var statusBar: some View {
        let totals = self.totals
        let hasNotice = shownOldBoard != nil || shownNotice != nil
        if hasNotice || !totals.isEmpty || nothingLeft {
            VStack(spacing: 6) {
                if hasNotice {
                    VStack(spacing: 6) {
                        switch shownOldBoard {
                        case .reconnecting?:
                            Banner(text: connectionText, tone: .warning)
                                .accessibilityIdentifier("connection-banner")
                        case .notRefreshed?:
                            Banner(text: refreshText, tone: .warning,
                                   actionTitle: retrying ? String(localized: "Trying…") : String(localized: "Retry"), action: retry)
                                .accessibilityIdentifier("refresh-banner")
                        case nil:
                            EmptyView()
                        }
                        if let notice = shownNotice {
                            Banner(text: notice, tone: .critical, actionTitle: String(localized: "OK")) {
                                live.authorityNotice = nil
                                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { shownNotice = nil }
                            }
                        }
                    }
                    .padding(.horizontal)
                }
                if !totals.isEmpty {
                    TotalsStrip(totals: totals, highlighted: $highlighted)
                } else if nothingLeft {
                    // In the place of the totals, so the tickets do not move up when the last one is done.
                    Label("Nothing left to make", systemImage: "checkmark.circle")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.quiet)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal)
                        .accessibilityIdentifier("totals-clear")
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(barColor)
            .overlay(alignment: .bottom) { Divider() }
            .onChange(of: totals.map(\.key)) { _, keys in
                // A total that reached zero has no tickets left to point at.
                if let key = highlighted, !keys.contains(key) { highlighted = nil }
            }
        }
    }

    @ViewBuilder private func content(_ board: Board) -> some View {
        let orders = visibleOrders(board)
        let done = mode == .expediter ? KitchenWork.passTickets(board.orders, serverNow: serverNow).done : []
        // The last ticket fades where it stands before the words take its place.
        if orders.isEmpty, done.isEmpty, places.isEmpty {
            ContentUnavailableView {
                Label(mode == .station ? "No tickets for this station" : "Nothing at the pass", systemImage: "checkmark.circle")
            } description: {
                Text("New tickets appear here by themselves.").foregroundStyle(Color.quiet)
            }
            .accessibilityIdentifier("board-empty")
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if mode == .expediter {
                        if !orders.contains(where: { $0.readiness != "handed_off" }) {
                            Label("Nothing waiting at the pass", systemImage: "checkmark.circle")
                                .foregroundStyle(Color.quiet)
                                .accessibilityIdentifier("board-clear")
                        } else {
                            PassSummary(orders: orders)
                        }
                    }
                    grid(KitchenWork.places(before: places, now: orders))
                    if !done.isEmpty {
                        Button {
                            showsHandedOff.toggle()
                        } label: {
                            Label(showsHandedOff ? String(localized: "Hide handed off (\(done.count))") : String(localized: "Show handed off (\(done.count))"),
                                  systemImage: showsHandedOff ? "chevron.up" : "chevron.down")
                                .frame(minHeight: 30)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityValue(showsHandedOff ? Text("Expanded") : Text("Collapsed"))
                        .accessibilityHint(Text("Handed-off tickets stay here for replacements"))
                        .accessibilityIdentifier("handed-off-toggle")
                        if showsHandedOff { grid(KitchenWork.settled(done)) }
                    }
                }
                .padding()
                // Room to bring the last ticket's buttons above a confirmation.
                .padding(.bottom, 56)
            }
            .refreshable { await live.refresh() }
            .onScrollPhaseChange { _, phase in Hands.shared.scrolling = phase != .idle }
            // A page that goes away in the middle of a flick never says that it came to rest.
            .onDisappear { Hands.shared.scrolling = false }
        }
    }

    private func grid(_ places: [KitchenWork.Place]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 330, maximum: 560), spacing: 14, alignment: .top)], spacing: 14) {
            ForEach(places) { place in
                ticket(place.order)
                    // A ticket that left keeps its place, faded out, with nothing in it to press.
                    .opacity(place.gone ? 0 : 1)
                    .allowsHitTesting(!place.gone)
                    .accessibilityHidden(place.gone)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: place.gone)
            }
            .transition(.opacity)
        }
    }

    @ViewBuilder private func ticket(_ order: BoardOrder) -> some View {
        switch mode {
        case .station:
            StationTicket(order: KitchenWork.asItStood(order, for: sending), runner: runner,
                          isNew: arrivals.isNew(order, at: clock),
                          highlighted: highlighted.map { KitchenWork.contributes(order, to: $0) } ?? false,
                          canReport: workspace.can("kitchen.work"),
                          serverClockOffset: live.serverClockOffset,
                          open: rows(of: order),
                          act: { tasks, step in whenAllowed(order) { await carryOut(step, order: order, tasks: tasks) } },
                          report: { portion in open(.mistake(order, portion), on: order) })
        case .expediter:
            ExpediterTicket(order: order, workspace: workspace, runner: runner,
                            isNew: arrivals.isNew(order, at: clock),
                            canUndoHandoff: KitchenWork.canUndoHandoff(order, serverNow: serverNow),
                            open: rows(of: order),
                            handoff: { whenAllowed(order) { await handoff(order) } },
                            undoHandoff: { whenAllowed(order) { await undoHandoff(order) } },
                            present: { item in open(item, on: order) })
        }
    }

    private func rows(of order: BoardOrder) -> Binding<Set<String>> {
        Binding(get: { openRows[order.id] ?? [] }, set: { openRows[order.id] = $0.isEmpty ? nil : $0 })
    }

    /// A ticket that has just come is heard, felt and announced, so it is noticed without watching the
    /// screen: once for all that came together. See `Arrivals` for which ones are new.
    private func noteTickets() {
        guard let board = live.board else { return }
        clock = Date()
        let orders = visibleOrders(board)
        let here = Set(orders.map(\.id))
        let added = arrivals.note(orders, done: board.orders.filter { !here.contains($0.id) }, stations: board.stations.map(\.id), at: clock)
        guard !added.isEmpty, isShown else { return }
        newTicketCue += 1
        if soundIsOn { NewTicketSound.shared.play() }
        let words = added.count == 1 ? String(localized: "New ticket \(added[0].displayReference)") : String(localized: "\(added.count) new tickets")
        AccessibilityNotification.Announcement(words).post()
    }

    /// Live work only; handed-off tickets are listed separately at the pass.
    private func visibleOrders(_ board: Board) -> [BoardOrder] {
        switch mode {
        case .expediter:
            return KitchenWork.passTickets(board.orders, serverNow: serverNow).open
        case .station:
            // A station sees only tickets with work it can do now. Held items reach it when the POS
            // releases them; until then they are the pass's to watch, not the cook's.
            // Tickets already handed off leave the station; the pass keeps their history.
            return board.orders.filter { order in
                if order.readiness == "handed_off" { return false }
                return order.portions.contains { $0.tasks.contains { $0.mine } }
            }
        }
    }

    // MARK: Acting

    /// Opens a sheet about a ticket. It is not opened first and refused later: on a screen that was
    /// left alone the PIN comes before anything is typed.
    private func open(_ item: BoardSheet, on order: BoardOrder) {
        guard live.leftAlone else {
            sheet = item
            return
        }
        whenAllowed(order) {
            sheet = item
            return false
        }
    }

    /// Does what was tapped. On a screen that was left alone somebody enters their PIN first, and then
    /// it is done only if the ticket is still as it was when it was tapped. `act` answers true when the
    /// server asked for a PIN, which this device did not know of yet.
    private func whenAllowed(_ saw: BoardOrder, _ act: @escaping @MainActor () async -> Bool) {
        Task { @MainActor in
            var needsPin = live.leftAlone
            if !needsPin { needsPin = await act() }
            while needsPin {
                guard await gate.ask() else { return }
                guard KitchenWork.isAsItWas(now: live.board?.orders.first { $0.id == saw.id }, saw: saw) else {
                    runner.failure = ActionRunner.Failure(
                        title: String(localized: "This ticket has changed"),
                        message: String(localized: "Ticket \(saw.displayReference) is no longer as it was when you tapped it, so that was not sent. Check the ticket and tap again."),
                        reasons: [])
                    return
                }
                needsPin = await act()
            }
        }
    }

    /// What became of the commands that one tap sends.
    @MainActor
    private final class Outcome {
        var done = 0
        var refused: [Error] = []
        var needsPin = false
    }

    /// Every action on a ticket changes the ticket's versions, and the server refuses an action
    /// that carries old ones. So taps on one ticket are sent one after another, each reading the
    /// versions the board holds when its turn comes; taps on different tickets do not wait for
    /// each other.
    private func send(_ command: String, order: BoardOrder, key: String, outcome: Outcome,
                      payload: @escaping @MainActor (BoardOrder, BoardOrder.Run) -> [String: JSONValue]?) async {
        let orderId = order.id
        let committed = await runner.enqueue(lane: orderId, key: key) {
            guard let now = live.board?.orders.first(where: { $0.id == orderId }), let run = now.run, let body = payload(now, run) else {
                // The ticket left the board while this waited its turn: nothing to send.
                await live.refresh()
                throw CancellationError()
            }
            do {
                try await model.command(command, .object(body))
            } catch {
                if (error as? APIError)?.needsPin == true {
                    outcome.needsPin = true
                } else if !(error is CancellationError) {
                    outcome.refused.append(error)
                }
                await live.refresh()
                // Said once for the whole tap, when all of it is over.
                throw CancellationError()
            }
            // Whatever the outcome, show what the server now holds before the next action is sent.
            await live.refresh()
        }
        if committed { outcome.done += 1 }
    }

    /// One step for one or more portions of a row, each sent as its own command.
    private func carryOut(_ step: KitchenStep, order: BoardOrder, tasks: [Portion.Task]) async -> Bool {
        let outcome = Outcome()
        let sent = tasks.map { task in
            Task { @MainActor in
                await send(step.command, order: order, key: task.id, outcome: outcome) { now, run in
                    guard let portion = now.portions.first(where: { $0.tasks.contains { $0.id == task.id } }) else { return nil }
                    return [
                        "taskId": .string(task.id),
                        "expectedOrderVersion": .int(now.version),
                        "expectedRunVersion": .int(run.version),
                        "expectedAttemptVersion": .int(portion.version),
                    ]
                }
            }
        }
        // A row of several changes once, when all of it is over.
        if tasks.count > 1 { sending.merge(tasks.map { ($0.id, $0) }) { _, new in new } }
        await runner.asOne(tasks.map(\.id)) {
            for one in sent { await one.value }
            for task in tasks { sending[task.id] = nil }
        }
        if outcome.done == tasks.count {
            // Taking a step back is what a cook should see confirmed in words, once for the whole row.
            switch step {
            case .undoStart: runner.confirm(String(localized: "Start undone on ticket \(order.displayReference)"))
            case .undoReady: runner.confirm(String(localized: "Ready undone on ticket \(order.displayReference)"))
            case .start, .ready, .notReady: break
            }
        } else {
            say(outcome, of: tasks.count, command: step.command, order: order)
        }
        return outcome.needsPin
    }

    private func handoff(_ order: BoardOrder) async -> Bool {
        await sendRun("kitchen.handoff", order: order, success: String(localized: "Order \(order.displayReference) handed off"))
    }

    private func undoHandoff(_ order: BoardOrder) async -> Bool {
        await sendRun("kitchen.undoHandoff", order: order, success: String(localized: "Hand off undone on ticket \(order.displayReference)"))
    }

    private func sendRun(_ command: String, order: BoardOrder, success: String) async -> Bool {
        let outcome = Outcome()
        await send(command, order: order, key: "handoff-\(order.id)", outcome: outcome) { now, run in
            ["runId": .string(run.id), "expectedOrderVersion": .int(now.version), "expectedRunVersion": .int(run.version)]
        }
        if outcome.done == 1 { runner.confirm(success) } else { say(outcome, of: 1, command: command, order: order) }
        return outcome.needsPin
    }

    /// Says what was refused. When part of a row went through, it says how much: the board shows which.
    private func say(_ outcome: Outcome, of count: Int, command: String, order: BoardOrder) {
        // An ended or locked session is announced by the screen the app moves to.
        let refusals = outcome.refused.filter { ($0 as? APIError).map { !$0.isSessionEnded && !$0.isLocked } ?? true }
        guard let first = refusals.first else { return }
        let error = first as? APIError
        var reasons: [String] = []
        if case let .server(_, _, _, serverReasons, _)? = error { reasons = serverReasons }
        // Sent, and no answer: it may have been done. The board shows it once the connection is back.
        let unanswered = refusals.first { $0 is UnansweredWrite } as? UnansweredWrite
        let words = unanswered?.message ?? error?.message(for: command) ?? first.userMessage
        if outcome.done > 0 {
            let part = String(localized: "Ticket \(order.displayReference): \(outcome.done) of \(count) went through.")
            runner.failure = ActionRunner.Failure(title: String(localized: "Not all of it was sent"), message: part + " " + words, reasons: [], code: error?.code)
        } else {
            runner.failure = ActionRunner.Failure(title: unanswered?.title ?? error?.title ?? String(localized: "Couldn’t do that"), message: words, reasons: reasons, code: error?.code)
        }
    }
}

// MARK: - Shared ticket parts

struct TicketHeader: View {
    let order: BoardOrder
    /// It came a moment ago and nobody has started on it.
    var isNew = false

    var body: some View {
        NameAndMore {
            VStack(alignment: .leading, spacing: 2) {
                // The mark is smaller than the number, so the line is as high with it as without.
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: "#\(order.displayReference)")
                        .font(.title2.weight(.bold))
                        .monospacedDigit()
                        .accessibilityLabel(Text("Ticket \(order.displayReference)"))
                    if isNew {
                        Text("New")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 1)
                            .background(Color.actionFill, in: Capsule())
                            .fixedSize()
                    }
                }
                // Eaten here or packed to go decides how the food is plated, so it is read with the number.
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: Self.serviceSymbol(order.serviceType)).accessibilityHidden(true)
                    Text(serviceLine).fixedSize(horizontal: false, vertical: true)
                }
                .font(.headline)
            }
        } more: {
            if let start = order.firstReleasedAt, order.readiness != "handed_off" {
                ElapsedLabel(since: start, escalates: true, large: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    static func serviceSymbol(_ type: String) -> String {
        switch type {
        case "takeout": return "bag.fill"
        case "delivery": return "car.fill"
        default: return "fork.knife"
        }
    }

    private var serviceLine: String {
        var parts = [Format.serviceType(order.serviceType)]
        if let table = order.tableRef, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup = order.pickupRef, !pickup.isEmpty { parts.append(String(localized: "Pickup \(PracticeKitchen.guest(pickup))")) }
        return parts.joined(separator: " · ")
    }
}

/// Words for the kitchen's fixed choices, so the same choice reads the same on every screen and
/// in every language. What is stored is the English original; this only changes how it is shown.
enum KitchenWords {
    static func modifier(_ modifier: Portion.Modifier) -> String {
        modifier.quantity == "1" ? modifier.name : "\(modifier.name) × \(Quantity.display(modifier.quantity))"
    }

    /// A remake reason as shown on a ticket. Reasons someone typed are shown as typed.
    static func remakeReason(_ reason: String) -> String {
        switch reason {
        case "Dropped": return String(localized: "Dropped")
        case "Made wrong": return String(localized: "Made wrong")
        case "Guest change": return String(localized: "Guest change")
        default: return reason
        }
    }

    /// Why a portion was stopped. The server writes some reasons itself; one that a person typed stays as typed.
    static func stopReason(_ reason: String) -> String {
        switch reason {
        case "Quantity reduced in the POS before cooking started.": return String(localized: "Quantity reduced in the POS before cooking started.")
        case "Removed in the POS before cooking started.": return String(localized: "Removed in the POS before cooking started.")
        case "Closed by a manager: it was cooked.": return String(localized: "Closed by a manager: it was cooked.")
        case "Closed by a manager: it was not cooked.": return String(localized: "Closed by a manager: it was not cooked.")
        default: return remakeReason(reason)
        }
    }

    /// How many of what: "2 Burger".
    static func counted(_ count: Int, _ name: String) -> String {
        "\(count) \(name)"
    }

    /// Everything that tells one preparation from another, in one line: "Burger · No onion".
    static func oneLine(_ portion: Portion) -> String {
        var parts = [portion.displayName]
        parts += portion.modifiers.map(modifier)
        if let note = portion.shownNote { parts.append(note) }
        return parts.joined(separator: " · ")
    }

    /// A row of what is still to make. An allergy that came after the start belongs to it too.
    static func toMake(_ portion: Portion) -> String {
        ([oneLine(portion)] + KitchenWork.lateWarnings(portion)).joined(separator: " · ")
    }

    /// What a portion with an open change waits for, in a few words.
    static func openChange(_ kind: String?, atPass: Bool) -> String {
        switch kind {
        case "line_canceled": return atPass ? String(localized: "Canceled · needs a decision") : String(localized: "Canceled · waiting for the pass")
        case "quantity_reduced": return atPass ? String(localized: "Fewer wanted · needs a decision") : String(localized: "Fewer wanted · waiting for the pass")
        default: return atPass ? String(localized: "Changed · needs a decision") : String(localized: "Changed · waiting for the pass")
        }
    }

    /// The item, the choices and the note the order asks for now, each as its own line.
    static func wanted(_ news: Portion.News) -> [(words: String, warns: Bool)] {
        var lines: [(words: String, warns: Bool)] = []
        if let item = news.item { lines.append((words: item, warns: false)) }
        for wanted in news.wanted { lines.append((words: modifier(wanted), warns: KitchenWork.namesAllergy(wanted.name))) }
        if let note = news.note { lines.append((words: note, warns: KitchenWork.warns(note: note))) }
        return lines.map { line in (words: String(localized: "Now: \(line.words)"), warns: line.warns) }
    }

    /// The same as VoiceOver says it, after the name of the dish.
    static func spokenNews(_ portion: Portion, kind: String?, atPass: Bool) -> String {
        guard portion.hasOpenChange else {
            return KitchenWork.lateWarnings(portion).map { ", " + String(localized: "Made before this change: \($0)") }.joined()
        }
        var parts = [openChange(kind, atPass: atPass)]
        if let news = portion.news {
            parts += wanted(news).map(\.words)
            parts += (news.dropped.map(modifier) + [news.droppedNote].compactMap { $0 }).map { String(localized: "Removed: \($0)") }
        }
        return parts.map { ", " + $0 }.joined()
    }

    /// One line of an order that changed after its food left the kitchen.
    static func lateLine(_ line: BoardOrder.Change.Line) -> String {
        let counted = "\(Quantity.display(line.quantity)) \(line.itemName)"
        switch line.change {
        case "added": return String(localized: "Added: \(counted)")
        case "removed": return String(localized: "Canceled: \(line.itemName)")
        case "more", "fewer": return String(localized: "\(counted) wanted, \(Quantity.display(line.leftKitchen)) made")
        default: return String(localized: "Changed: \(counted)")
        }
    }

    /// A change the POS made after cooking began, from the facts the server sends. An older
    /// server sends only its own sentence, which is then shown as it is.
    static func change(_ change: BoardOrder.Change) -> String {
        if let lines = change.lines, !lines.isEmpty {
            let each = lines.map { line -> String in
                var parts = [lateLine(line)]
                if line.change != "removed" { parts += line.modifiers.map(modifier) + [line.note].compactMap { $0 } }
                return parts.joined(separator: " · ")
            }
            return String(localized: "The order changed after this ticket was done.") + " " + each.joined(separator: ". ") + "."
        }
        guard let item = change.itemName, !item.isEmpty else { return change.summary }
        switch change.kind {
        case "modifier_changed":
            var parts = (change.newModifiers ?? []).map(modifier)
            if let note = change.newNote, !note.isEmpty { parts.append("“\(note)”") }
            if parts.isEmpty { return String(localized: "\(item) changed after cooking started. It now has no modifiers.") }
            return String(localized: "\(item) changed after cooking started. Now: \(parts.joined(separator: ", ")).")
        case "line_canceled":
            return String(localized: "\(item) was canceled in the POS after cooking started.")
        case "quantity_reduced":
            return String(localized: "Fewer \(item) are wanted, and this one is already cooking.")
        default:
            return change.summary
        }
    }
}

/// What makes a dish different, wherever one is chosen or decided about: the ordinary words on one
/// line, and under it, as on a ticket, the ones about an allergy.
struct DishWords: View {
    let modifiers: [Portion.Modifier]
    let note: String?

    private var words: [(String, Bool)] {
        var words: [(String, Bool)] = modifiers.map { (KitchenWords.modifier($0), KitchenWork.namesAllergy($0.name)) }
        if let note = note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty { words.append((note, KitchenWork.warns(note: note))) }
        return words
    }

    var body: some View {
        let ordinary = words.filter { !$0.1 }.map(\.0)
        let warnings = words.filter(\.1).map(\.0)
        if !ordinary.isEmpty {
            Text(ordinary.joined(separator: " · "))
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
        }
        ForEach(Array(warnings.enumerated()), id: \.offset) { _, warning in
            SymbolAndWords(words: warning, symbol: "exclamationmark.triangle.fill", spacing: 6)
                .font(.headline)
                .foregroundStyle(Color.statusCritical)
        }
    }
}

/// What the POS changed after cooking began or after the food left, with what the order asks for now.
struct ChangeWords: View {
    let change: BoardOrder.Change
    /// On a ticket the change is marked; in a sheet that is only about it, it is not.
    var marked = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let lines = change.lines, !lines.isEmpty {
                title(String(localized: "The order changed after this ticket was done."))
                ForEach(lines) { line in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(KitchenWords.lateLine(line))
                            .font(.subheadline.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                        if line.change != "removed" { DishWords(modifiers: line.modifiers, note: line.note) }
                    }
                }
            } else if change.kind == "modifier_changed", let item = change.itemName, !item.isEmpty, !((change.newModifiers ?? []).isEmpty && (change.newNote ?? "").isEmpty) {
                title(String(localized: "\(item) changed after cooking started. Now:"))
                DishWords(modifiers: change.newModifiers ?? [], note: change.newNote)
            } else {
                title(KitchenWords.change(change))
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func title(_ words: String) -> some View {
        if marked {
            SymbolAndWords(words: words, symbol: "pencil.circle.fill").font(.subheadline.weight(.semibold))
        } else {
            Text(words).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// How many, of what, made how. The count leads because it is what a cook reads first.
struct PreparationSummary: View {
    let portion: Portion
    var count = 1
    /// Named when the reader works more than one station on the same ticket.
    var station: String?
    /// The kind of the change that waits for a decision, when one does.
    var changeKind: String?
    /// At the pass a changed item is the reader's own decision; at a station it is someone else's.
    var atPass = false
    /// At the pass: which stations this row still waits for, or that all of it is made.
    var progress: Progress?
    /// At a station: the dish and what makes it different are read from a step away.
    var large = false

    enum Progress {
        case waiting(String)
        case made
    }

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.isAccessibilitySize {
            // The count begins the first line of the dish and is no column of its own: long words need
            // the whole row, or they are broken.
            VStack(alignment: .leading, spacing: 4) {
                stationName
                (Text(verbatim: "\(count) ").font(numberFont).monospacedDigit() + Text(verbatim: portion.displayName).font(dishFont))
                    .fixedSize(horizontal: false, vertical: true)
                details
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                number.frame(minWidth: large ? 32 : 26, alignment: .trailing)
                VStack(alignment: .leading, spacing: 4) {
                    stationName
                    dish
                    details
                }
            }
        }
    }

    private var number: some View {
        Text(verbatim: "\(count)")
            .font(numberFont)
            .monospacedDigit()
    }

    private var numberFont: Font { large ? .title.weight(.bold) : .title2.weight(.bold) }
    private var dishFont: Font { large ? .title.weight(.bold) : .title3.weight(.semibold) }

    private var dish: some View {
        Text(portion.displayName)
            .font(dishFont)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var stationName: some View {
        if let station {
            Text(station)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.quiet)
        }
    }

    @ViewBuilder private var details: some View {
        let news = portion.news
        ForEach(Array(portion.modifiers.enumerated()), id: \.offset) { _, modifier in
            detail(KitchenWords.modifier(modifier), symbol: "arrow.turn.down.right", warns: KitchenWork.namesAllergy(modifier.name),
                   crossedOut: portion.hasOpenChange && news?.dropped.contains(modifier) == true)
        }
        if let note = portion.shownNote {
            detail(note, symbol: "text.bubble.fill", warns: KitchenWork.warns(note: note), crossedOut: portion.hasOpenChange && news?.droppedNote != nil)
        }
        if !portion.hasOpenChange {
            // Kept as it was made, or already gone: nobody may take it for one made with the allergy in mind.
            ForEach(Array(KitchenWork.lateWarnings(portion).enumerated()), id: \.offset) { _, warning in
                detail(String(localized: "Made before this change: \(warning)"), symbol: "", warns: true)
            }
        }
        switch progress {
        case let .waiting(stations)?:
            Label(stations, systemImage: "hourglass")
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
                .fixedSize(horizontal: false, vertical: true)
        case .made?:
            Label("Ready", systemImage: "checkmark.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.statusGood)
        case nil:
            EmptyView()
        }
        if portion.isRemake {
            StatusBadge(text: portion.remakeReason.map { String(localized: "Remake · \(KitchenWords.remakeReason($0))") } ?? String(localized: "Remake"),
                        // Nobody at the pass has to do anything about it.
                        tone: atPass ? .neutral : .warning, symbol: "arrow.counterclockwise")
        }
        if portion.hasOpenChange {
            StatusBadge(text: KitchenWords.openChange(changeKind, atPass: atPass), tone: .warning, symbol: "pencil.circle.fill")
            if let news {
                ForEach(Array(KitchenWords.wanted(news).enumerated()), id: \.offset) { _, line in
                    detail(line.words, symbol: "pencil", warns: line.warns)
                }
            }
        }
    }

    /// What makes this one different. Words about an allergy stand out as strongly as the screen
    /// allows. They are the ticket's own: nothing is added, and their absence is not remarked on.
    private func detail(_ words: String, symbol: String, warns: Bool, crossedOut: Bool = false) -> some View {
        SymbolAndWords(words: words, symbol: warns ? "exclamationmark.triangle.fill" : symbol, joinsEarly: warns)
            // At the two largest sizes "SHELLFISH" is wider than a phone and would be read in two halves.
            .dynamicTypeSize(...(warns ? DynamicTypeSize.accessibility3 : .accessibility5))
            .font(warns ? .title3.weight(.bold) : large ? .title3.weight(.semibold) : .headline)
            .foregroundStyle(warns ? Color.statusCritical : Color.primary)
            .strikethrough(crossedOut)
    }
}

struct HeldLines: View {
    let order: BoardOrder
    let timeZone: TimeZone

    var body: some View {
        ForEach(order.heldLines) { line in
            Label {
                if let time = line.scheduledFor, line.hold == "scheduled" {
                    Text("Scheduled for \(Format.time(time, timeZone: timeZone)) · \(Quantity.display(line.heldQuantity)) \(line.name)")
                } else {
                    Text("Held · \(Quantity.display(line.heldQuantity)) \(line.name)")
                }
            } icon: {
                Image(systemName: "pause.circle.fill")
            }
            .font(.subheadline)
            .foregroundStyle(Color.quiet)
        }
    }
}

/// A row's own line that opens and closes what is under it. It reads as one button.
private struct DisclosureRow<Content: View>: View {
    let isOpen: Bool
    let spoken: String
    let identifier: String
    let toggle: () -> Void
    @ViewBuilder let label: () -> Content

    var body: some View {
        Button(action: toggle) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                label()
                DisclosureArrow(isOpen: isOpen)
            }
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(spoken))
        .accessibilityValue(isOpen ? Text("Expanded") : Text("Collapsed"))
        .accessibilityIdentifier(identifier)
    }
}

private struct DisclosureArrow: View {
    var isOpen = false

    var body: some View {
        Image(systemName: isOpen ? "chevron.up" : "chevron.down")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Color.quiet)
            .accessibilityHidden(true)
    }
}

// MARK: - Totals across open tickets

/// What this station still has to finish, over every open ticket, on one line. It is for reading:
/// tapping a total only outlines the tickets it comes from and marks nothing as done.
struct TotalsStrip: View {
    let totals: [KitchenWork.Total]
    @Binding var highlighted: String?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                Text("To make")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.quiet)
                    .accessibilityAddTraits(.isHeader)
                ForEach(Array(totals.enumerated()), id: \.element.id) { index, total in
                    let chosen = highlighted == total.key
                    let name = KitchenWords.toMake(total.portion)
                    Button {
                        highlighted = chosen ? nil : total.key
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(verbatim: "\(total.count)")
                                .fontWeight(.bold)
                                .monospacedDigit()
                            if KitchenWork.warns(total.portion) {
                                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(chosen ? Color.white : Color.statusCritical)
                            }
                            Text(name)
                        }
                        .font(.subheadline)
                    }
                    .buttonStyle(ChoiceButtonStyle(chosen: chosen))
                    .accessibilityLabel(Text("\(KitchenWords.counted(total.count, name)) to make"))
                    .accessibilityHint(Text("Outlines the tickets with this item"))
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                    .accessibilityIdentifier("total-\(index)")
                }
            }
            .padding(.horizontal)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("totals-strip")
    }
}

// MARK: - Station

/// A ticket as a cook reads it: one row for each different thing to make, with how many and one
/// button. The button acts on every portion in its row, each sent as its own action. Opening a
/// row shows its portions one by one, for the time only one of them is started or went wrong.
struct StationTicket: View {
    let order: BoardOrder
    @ObservedObject var runner: ActionRunner
    var isNew = false
    var highlighted = false
    var canReport = false
    /// How far the server's clock is ahead of this device's; the time left to undo is the server's.
    var serverClockOffset: TimeInterval = 0
    @Binding var open: Set<String>
    /// One step for these portions of a row.
    let act: ([Portion.Task], KitchenStep) -> Void
    let report: (Portion) -> Void
    @State private var fresh = FreshButtons()
    @Environment(\.dynamicTypeSize) private var typeSize

    private var runIsOpen: Bool { order.run?.state == "active" || order.run?.state == "ready" }

    private var layout: FreshButtons.Layout { KitchenWork.stationLayout(order) }

    private func isHeld(_ entries: [KitchenWork.Entry]) -> Bool { fresh.holds(entries.map(\.task.id), in: layout) }

    var body: some View {
        let groups = KitchenWork.stationGroups(order)
        let namesStation = KitchenWork.spansStations(groups)
        VStack(alignment: .leading, spacing: 12) {
            TicketHeader(order: order, isNew: isNew)
            ForEach(groups) { group in
                Divider()
                row(group, namesStation: namesStation)
            }
        }
        .card()
        .overlay {
            if highlighted {
                RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.accentColor, lineWidth: 3)
            }
        }
        .follows(layout, with: $fresh)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ticket-\(order.displayReference)")
    }

    /// A row can be opened when there is something under it: single portions, or a mistake to report.
    private func canOpen(_ group: KitchenWork.StationGroup) -> Bool {
        group.count > 1 || canReportMistake(group)
    }

    private func canReportMistake(_ group: KitchenWork.StationGroup) -> Bool {
        canReport && runIsOpen && group.state != "queued"
    }

    @ViewBuilder private func row(_ group: KitchenWork.StationGroup, namesStation: Bool) -> some View {
        let isOpen = open.contains(group.id)
        let number = group.portion.portionNo
        VStack(alignment: .leading, spacing: 10) {
            // The step is always under the dish and as wide as the ticket. Undo is beside the dish, away
            // from Ready, in a place that is kept for it whether it is offered or not: nothing moves
            // when it comes and goes. It is named when there is room, and its symbol alone when not.
            if typeSize.isAccessibilitySize {
                // Long words need the whole row, so here Undo has a line of its own under the step.
                VStack(alignment: .leading, spacing: 12) {
                    summary(group, namesStation: namesStation, isOpen: isOpen)
                    groupControl(group, takesBack: false)
                    undoLine(group.entries, state: group.state, undoStart: undoIdentifier(group), undoReady: undoReadyIdentifier(group))
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    dish(group, namesStation: namesStation, isOpen: isOpen, undoSymbolOnly: false)
                    dish(group, namesStation: namesStation, isOpen: isOpen, undoSymbolOnly: true)
                }
                groupControl(group, takesBack: true)
            }
            if let others = otherStations(group) {
                Text(others).font(.footnote).foregroundStyle(Color.quiet)
            }
            if isOpen, canOpen(group) {
                VStack(alignment: .leading, spacing: typeSize.isAccessibilitySize ? 16 : 8) {
                    if group.count > 1 {
                        ForEach(group.entries) { portionRow($0) }
                    }
                    if canReportMistake(group) {
                        QuietWordsButton(words: mistakeTitle(group), symbol: "exclamationmark.bubble") { report(group.portion) }
                        .accessibilityIdentifier("mistake-\(order.displayReference)-\(number)")
                    }
                }
                .padding(.leading, typeSize.isAccessibilitySize ? 0 : 36)
            }
        }
        .contextMenu {
            if canReportMistake(group) {
                Button {
                    report(group.portion)
                } label: {
                    Label(mistakeTitle(group), systemImage: "exclamationmark.bubble")
                }
            }
        }
    }

    /// One portion of an opened row: its number, and its own step at the other end of the line. Where
    /// both do not fit, the number is a heading over its step, so it is never cut off and every button
    /// has its portion above it. Which of the two it is does not depend on the step the portion is at.
    private func portionRow(_ entry: KitchenWork.Entry) -> some View {
        let number = Text("Portion \(entry.portion.portionNo)").font(.subheadline)
        let reference = "\(order.displayReference)-\(entry.portion.portionNo)"
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                number.lineLimit(1)
                ZStack(alignment: .trailing) {
                    widestSingleControl
                    singleControl(entry, takesBack: true)
                }
                .fixedSize()
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
            VStack(alignment: .leading, spacing: 8) {
                number.fontWeight(.semibold).fixedSize(horizontal: false, vertical: true)
                singleControl(entry, takesBack: false)
                undoLine([entry], state: entry.task.state, undoStart: "undo-\(reference)", undoReady: "undo-ready-\(reference)")
            }
        }
    }

    /// Every step a single portion can be at, only to keep their place.
    private var widestSingleControl: some View {
        ZStack {
            ActionButton(title: String(localized: "Start"), symbol: "flame.fill", prominent: false) {}
            HStack(spacing: 8) {
                undoFace(symbolOnly: true) {}
                ActionButton(title: String(localized: "Ready"), symbol: "checkmark", prominent: false) {}
            }
            HStack(spacing: 8) {
                notReadyFace {}
                StatusBadge(text: String(localized: "Ready"), tone: .good)
            }
        }
        .hidden()
        .accessibilityHidden(true)
    }

    /// The line under a step for what takes it back. It is as high as the highest thing it can hold,
    /// offered or not, so nothing under it moves when the time to undo is over.
    private func undoLine(_ entries: [KitchenWork.Entry], state: String, undoStart: String, undoReady: String) -> some View {
        ZStack(alignment: .topLeading) {
            Group {
                undoFace(symbolOnly: false) {}
                if entries.count == 1 { notReadyFace {} }
            }
            .hidden()
            .accessibilityHidden(true)
            switch state {
            case "preparing": undoButton(.undoStart, entries, identifier: undoStart, symbolOnly: false)
            case "ready": takeBack(entries, identifier: undoReady, symbolOnly: false, alignment: .topLeading)
            default: EmptyView()
            }
        }
    }

    private func dish(_ group: KitchenWork.StationGroup, namesStation: Bool, isOpen: Bool, undoSymbolOnly: Bool) -> some View {
        HStack(alignment: .top, spacing: 8) {
            summary(group, namesStation: namesStation, isOpen: isOpen)
            Spacer(minLength: 0)
            ZStack(alignment: .topTrailing) {
                undoFace(symbolOnly: undoSymbolOnly) {}.hidden().accessibilityHidden(true)
                if group.state == "preparing" {
                    undoButton(.undoStart, group.entries, identifier: undoIdentifier(group), symbolOnly: undoSymbolOnly)
                }
            }
            .fixedSize()
        }
    }

    private func undoIdentifier(_ group: KitchenWork.StationGroup) -> String {
        "undo-\(group.count > 1 ? "group-" : "")\(order.displayReference)-\(group.portion.portionNo)"
    }

    private func undoReadyIdentifier(_ group: KitchenWork.StationGroup) -> String {
        "undo-ready-\(group.count > 1 ? "group-" : "")\(order.displayReference)-\(group.portion.portionNo)"
    }

    /// The portions of a row are the same food at the same step, so any one of them stands for the
    /// one that went wrong. The words say that the others are left alone.
    private func mistakeTitle(_ group: KitchenWork.StationGroup) -> String {
        group.count > 1 ? String(localized: "Report a mistake with one") : String(localized: "Report a mistake")
    }

    @ViewBuilder private func summary(_ group: KitchenWork.StationGroup, namesStation: Bool, isOpen: Bool) -> some View {
        let content = PreparationSummary(portion: group.portion, count: group.count, station: namesStation ? group.stationLabel : nil,
                                         changeKind: KitchenWork.openChange(group.portion, in: order)?.kind, large: true)
        if canOpen(group) {
            DisclosureRow(isOpen: isOpen, spoken: spoken(group), identifier: "each-\(order.displayReference)-\(group.portion.portionNo)") {
                if isOpen { open.remove(group.id) } else { open.insert(group.id) }
            } label: {
                content
            }
            .accessibilityHint(group.count > 1 ? Text("Shows each portion") : Text("Shows more for this item"))
        } else {
            // As wide and as high as with the arrow it gets once it is started.
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                content
                DisclosureArrow().hidden()
            }
            .frame(minHeight: 44, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(spoken(group)))
        }
    }

    private func spoken(_ group: KitchenWork.StationGroup) -> String {
        var text = KitchenWords.counted(group.count, KitchenWords.oneLine(group.portion))
        if group.portion.isRemake { text += ", " + String(localized: "Remake") }
        return text + KitchenWords.spokenNews(group.portion, kind: KitchenWork.openChange(group.portion, in: order)?.kind, atPass: false)
    }

    /// What another station has finished on the same food, so a cook knows it is waiting on them.
    private func otherStations(_ group: KitchenWork.StationGroup) -> String? {
        var labels: [String] = []
        var ready: [String: Int] = [:]
        for entry in group.entries {
            for task in entry.portion.tasks where !task.mine && task.state == "ready" {
                if ready[task.stationLabel] == nil { labels.append(task.stationLabel) }
                ready[task.stationLabel, default: 0] += 1
            }
        }
        guard !labels.isEmpty else { return nil }
        return labels.map { label in
            let done = ready[label] ?? 0
            return done == group.count ? String(localized: "\(label) ready") : String(localized: "\(label) ready: \(done) of \(group.count)")
        }.joined(separator: " · ")
    }

    /// One button for the whole row, as wide as the ticket. A row of one keeps the single portion's own
    /// identifier. `takesBack`: what undoes a Ready stands beside it, and not on the line under it.
    @ViewBuilder private func groupControl(_ group: KitchenWork.StationGroup, takesBack: Bool) -> some View {
        let name = group.portion.displayName
        let number = group.portion.portionNo
        let scope = group.count > 1 ? "group-" : ""
        let pending = group.entries.contains { runner.isPending($0.task.id) }
        switch group.state {
        case "queued":
            ActionButton(title: String(localized: "Start"), symbol: "flame.fill", pending: pending, large: true) {
                act(group.entries.map(\.task), .start)
            }
            .accessibilityLabel(Text("Start \(KitchenWords.counted(group.count, name))"))
            .accessibilityIdentifier("start-\(scope)\(order.displayReference)-\(number)")
            .held(isHeld(group.entries))
        case "preparing":
            ActionButton(title: String(localized: "Ready"), symbol: "checkmark", fill: .readyFill, pending: pending, large: true) {
                act(group.entries.map(\.task), .ready)
            }
            .accessibilityLabel(Text("Mark \(KitchenWords.counted(group.count, name)) ready"))
            .accessibilityIdentifier("ready-\(scope)\(order.displayReference)-\(number)")
            .held(isHeld(group.entries))
        case "ready":
            // For a short time the whole row is taken back at once. After that a row of several is
            // undone portion by portion, from the opened row. It stands where the button stood and is
            // as high, so what is under it stays where it is.
            ZStack {
                ActionButton(title: String(localized: "Ready"), symbol: "checkmark", large: true) {}.hidden().accessibilityHidden(true)
                HStack(spacing: 8) {
                    StatusBadge(text: String(localized: "Ready"), tone: .good)
                        .accessibilityIdentifier("done-\(scope)\(order.displayReference)-\(number)")
                    Spacer(minLength: 0)
                    if takesBack { takeBack(group.entries, identifier: undoReadyIdentifier(group), symbolOnly: false) }
                }
            }
        default:
            StatusBadge(text: Format.humanize(group.state), tone: .neutral)
        }
    }

    /// The same step for one portion of an opened row, with what takes it back beside it, or without.
    @ViewBuilder private func singleControl(_ entry: KitchenWork.Entry, takesBack: Bool) -> some View {
        let name = entry.portion.displayName
        let number = entry.portion.portionNo
        switch entry.task.state {
        case "queued":
            ActionButton(title: String(localized: "Start"), symbol: "flame.fill", prominent: false, pending: runner.isPending(entry.task.id)) {
                act([entry.task], .start)
            }
            .accessibilityLabel(Text("Start \(name), portion \(number)"))
            .accessibilityIdentifier("start-\(order.displayReference)-\(number)")
            .held(isHeld([entry]))
        case "preparing":
            HStack(spacing: 8) {
                if takesBack { undoButton(.undoStart, [entry], identifier: "undo-\(order.displayReference)-\(number)", symbolOnly: true) }
                ActionButton(title: String(localized: "Ready"), symbol: "checkmark", prominent: false, pending: runner.isPending(entry.task.id)) {
                    act([entry.task], .ready)
                }
                .accessibilityLabel(Text("Mark \(name), portion \(number) ready"))
                .accessibilityIdentifier("ready-\(order.displayReference)-\(number)")
                .held(isHeld([entry]))
            }
        case "ready":
            // As high as the button it follows.
            ZStack(alignment: .leading) {
                ActionButton(title: String(localized: "Ready"), symbol: "checkmark", prominent: false) {}.hidden().accessibilityHidden(true)
                HStack(spacing: 8) {
                    if takesBack { takeBack([entry], identifier: "undo-ready-\(order.displayReference)-\(number)", symbolOnly: true) }
                    StatusBadge(text: String(localized: "Ready"), tone: .good)
                        .accessibilityIdentifier("done-\(order.displayReference)-\(number)")
                }
            }
        default:
            StatusBadge(text: Format.humanize(entry.task.state), tone: .neutral)
        }
    }

    /// Shown for the short time a Start can be taken back, then gone. It is the quieter of the
    /// two, so the step a cook means most of the time stays the obvious one.
    @ViewBuilder private func undoButton(_ step: KitchenStep, _ entries: [KitchenWork.Entry], identifier: String, symbolOnly: Bool) -> some View {
        if entries.contains(where: { $0.task.undoStartUntil != nil }) {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let open = KitchenWork.undoable(entries, serverNow: context.date.addingTimeInterval(serverClockOffset))
                if !open.isEmpty { undo(step, open, identifier: identifier, symbolOnly: symbolOnly) }
            }
        }
    }

    /// With a Ready that is done: Undo for as long as the server allows it, and after that, for a
    /// single portion, "Undo Ready" in the same place. The place is as wide as the wider of the two.
    @ViewBuilder private func takeBack(_ entries: [KitchenWork.Entry], identifier: String, symbolOnly: Bool, alignment: Alignment = .trailing) -> some View {
        let offered = entries.contains { $0.task.undoReadyUntil != nil }
        let single = runIsOpen && entries.count == 1 ? entries.first : nil
        if offered || single != nil {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let open = KitchenWork.recallable(entries, serverNow: context.date.addingTimeInterval(serverClockOffset))
                if let single {
                    ZStack(alignment: alignment) {
                        // Only its place counts.
                        if offered { notReadyFace {}.hidden().accessibilityHidden(true) }
                        if open.isEmpty { notReady(single) } else { undo(.undoReady, open, identifier: identifier, symbolOnly: symbolOnly) }
                    }
                } else if !open.isEmpty {
                    undo(.undoReady, open, identifier: identifier, symbolOnly: symbolOnly)
                }
            }
        }
    }

    /// Takes back the step of these portions. Its spoken name counts them: others in the same row may
    /// have been tapped earlier, or by somebody else.
    private func undo(_ step: KitchenStep, _ open: [KitchenWork.Entry], identifier: String, symbolOnly: Bool) -> some View {
        let name = open.first.map { KitchenWords.counted(open.count, $0.portion.displayName) } ?? ""
        return undoFace(symbolOnly: symbolOnly) { act(open.map(\.task), step) }
            .disabled(open.contains { runner.isPending($0.task.id) })
            .accessibilityLabel(step == .undoStart ? Text("Undo Start for \(name)") : Text("Undo Ready for \(name)"))
            .accessibilityIdentifier(identifier)
            .held(isHeld(open))
    }

    private func undoFace(symbolOnly: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            // The bordered style adds its own padding around this: 44 points in all.
            if symbolOnly {
                Label("Undo", systemImage: "arrow.uturn.backward").labelStyle(.iconOnly).frame(minWidth: 20, minHeight: 30)
            } else {
                ButtonWords(words: String(localized: "Undo"), symbol: "arrow.uturn.backward", spacing: 6).frame(minHeight: 30)
            }
        }
        .buttonStyle(.bordered)
        .frame(minWidth: 44, minHeight: 44)
    }

    private func notReady(_ entry: KitchenWork.Entry) -> some View {
        notReadyFace { act([entry.task], .notReady) }
            .disabled(runner.isPending(entry.task.id))
            .accessibilityLabel(Text("Undo Ready for \(entry.portion.displayName), portion \(entry.portion.portionNo)"))
            .accessibilityIdentifier("recall-\(order.displayReference)-\(entry.portion.portionNo)")
            .held(isHeld([entry]))
    }

    private func notReadyFace(action: @escaping () -> Void) -> some View {
        Button(action: action) { Text("Undo Ready").multilineTextAlignment(.leading).frame(minHeight: 30) }.buttonStyle(.bordered)
    }
}

// MARK: - Expediter

/// What the pass has in front of it, in one line: how many tickets can go, how many need a
/// decision and how many are still being made.
struct PassSummary: View {
    let orders: [BoardOrder]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // With very large text the line is longer than the screen: its end fades, so there is more to see.
        let fade: CGFloat = typeSize.isAccessibilitySize ? 32 : 0
        let ready = orders.filter { $0.readiness == "ready" }.count
        let decisions = orders.filter { !$0.changes.isEmpty }.count
        let held = orders.filter { $0.readiness == "held" }.count
        // A ticket that was just handed off is still here, so that it can be undone.
        let making = orders.filter { $0.readiness != "handed_off" }.count - ready - held
        // Always one line: a second one would push every ticket down.
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) { badges(ready, decisions, making, held) }.padding(.trailing, fade)
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .mask {
            HStack(spacing: 0) {
                Rectangle()
                LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: fade)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pass-summary")
    }

    @ViewBuilder private func badges(_ ready: Int, _ decisions: Int, _ making: Int, _ held: Int) -> some View {
        if ready > 0 { StatusBadge(text: String(localized: "Ready to hand off: \(ready)"), tone: .good) }
        if decisions > 0 { StatusBadge(text: String(localized: "Needs a decision: \(decisions)"), tone: .warning, symbol: "pencil.circle.fill") }
        if making > 0 { StatusBadge(text: String(localized: "Being made: \(making)"), tone: .neutral, symbol: "hourglass") }
        if held > 0 { StatusBadge(text: String(localized: "Held: \(held)"), tone: .neutral, symbol: "pause.circle.fill") }
    }
}

/// A ticket as the pass reads it. The first line answers the pass's question: can this go. Each
/// different preparation is one row with its count and, until it is made, the stations it waits for;
/// opening a row shows every portion's progress and where a remake is ordered.
struct ExpediterTicket: View {
    let order: BoardOrder
    let workspace: Workspace
    @ObservedObject var runner: ActionRunner
    var isNew = false
    /// The reader handed this off a moment ago and may take it back.
    var canUndoHandoff = false
    @Binding var open: Set<String>
    let handoff: () -> Void
    let undoHandoff: () -> Void
    let present: (BoardScreen.BoardSheet) -> Void
    @State private var fresh = FreshButtons()
    @Environment(\.ticketTargetMinutes) private var target
    @Environment(\.serverClockOffset) private var serverClockOffset

    private var runIsOpen: Bool { order.run?.state == "active" || order.run?.state == "ready" }
    private var missing: [KitchenWork.Missing] { runIsOpen ? KitchenWork.missing(order) : [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TicketHeader(order: order, isNew: isNew)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { statusBadges }
                VStack(alignment: .leading, spacing: 6) { statusBadges }
            }
            if let reason = order.run?.reason, order.run.map(trip)?.isReplacement == true {
                Text("Reason: \(reason)").font(.subheadline).foregroundStyle(Color.quiet)
            }
            ForEach(order.changes) { change in
                changeBlock(change)
            }
            ForEach(order.blockedLines) { line in
                Label(blockedText(line), systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline)
                    .foregroundStyle(Color.statusWarning)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(KitchenWork.passGroups(order)) { group in
                Divider()
                row(group)
            }
            HeldLines(order: order, timeZone: workspace.timeZone)
            if !handoffs.isEmpty {
                Divider()
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(handoffs.enumerated()), id: \.offset) { _, entry in
                        Label(handoffText(entry), systemImage: entry.closedByManager == true ? "checkmark.seal" : "checkmark.seal.fill")
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("handoffs-\(order.displayReference)")
            }
            actions
        }
        .card()
        .follows(layout, with: $fresh)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ticket-\(order.displayReference)")
    }

    /// The last line of the ticket is one place: Hand off, or Undo and Open replacement.
    private var layout: FreshButtons.Layout {
        KitchenWork.passLayout(handoff: showsHandoff, undo: canUndoHandoff, replace: canReplace)
    }

    private var isHeld: Bool { fresh.holds([KitchenWork.passPlace], in: layout) }

    /// The Hand off that can still be undone is said by the badge above. Its line is added when that is
    /// over, so Undo comes exactly where the finger was.
    private var handoffs: [BoardOrder.Handoff] {
        canUndoHandoff ? order.handoffs.filter { $0.generation != order.run?.generation } : order.handoffs
    }

    @ViewBuilder private var statusBadges: some View {
        if order.readiness == "waiting" {
            // Being made is how it should be. It stands out only once the order is late.
            TimelineView(.periodic(from: .now, by: 15)) { context in
                StatusBadge(text: String(localized: "Being made"), tone: isLate(at: context.date) ? .warning : .neutral, symbol: "hourglass")
                    .accessibilityIdentifier("readiness-\(order.displayReference)")
            }
        } else {
            statusBadge
        }
        if let run = order.run, let name = tripName(trip(run)) {
            StatusBadge(text: name, tone: .info, symbol: trip(run).isReplacement ? "arrow.triangle.2.circlepath" : "list.bullet")
        }
    }

    private func isLate(at time: Date) -> Bool {
        guard let start = order.firstReleasedAt else { return false }
        return KitchenWork.wait(minutes: KitchenWork.minutesWaited(since: start, deviceNow: time, offset: serverClockOffset), target: target) != .onTime
    }

    /// The one word that says where the order stands.
    private var statusBadge: some View {
        let badge: (String, Tone, String)
        switch order.readiness {
        case "held": badge = (String(localized: "Held"), .neutral, "pause.circle.fill")
        case "blocked":
            if order.recoveryRequired == true {
                badge = (String(localized: "On hold: a manager must check this order"), .critical, "hand.raised.fill")
            } else if !order.changes.isEmpty {
                badge = (String(localized: "Needs a decision"), .warning, "pencil.circle.fill")
            } else {
                badge = (String(localized: "Blocked"), .critical, "hand.raised.fill")
            }
        case "ready": badge = (String(localized: "Ready to hand off"), .good, "checkmark.circle.fill")
        case "handed_off":
            badge = KitchenWork.isClosedByManager(order)
                ? (String(localized: "Closed by a manager"), .neutral, "checkmark.seal")
                : (String(localized: "Handed off"), .info, "checkmark.seal.fill")
        default: badge = (String(localized: "Nothing to prepare"), .neutral, "circle")
        }
        return StatusBadge(text: badge.0, tone: badge.1, symbol: badge.2)
            .accessibilityIdentifier("readiness-\(order.displayReference)")
    }

    /// A released item that no station makes. It holds up the handoff even when all other food is ready.
    private func blockedText(_ line: BoardOrder.BlockedLine) -> String {
        String(localized: "\(Quantity.display(line.quantity)) \(line.name) has no station. A manager can choose one under Setup, then Exceptions.")
    }

    /// Which station still owes what: "2 Burger at Assembly". Heard on a Hand off that has to wait.
    private var missingLines: [String] {
        missing.map { station in
            let items = station.items.map { KitchenWords.counted($0.count, $0.name) }.joined(separator: ", ")
            return String(localized: "\(items) at \(station.stationLabel)")
        }
    }

    private func trip(_ run: BoardOrder.Run) -> KitchenWork.Trip { KitchenWork.Trip(generation: run.generation, kind: run.kind) }

    private func tripName(_ trip: KitchenWork.Trip) -> String? {
        KitchenWork.tripName(trip, among: order.handoffs.map { KitchenWork.Trip(generation: $0.generation, kind: $0.kind) })
    }

    private func handoffText(_ entry: BoardOrder.Handoff) -> String {
        let who = entry.by ?? String(localized: "someone")
        let time = Format.time(entry.committedAt, timeZone: workspace.timeZone)
        let name = tripName(KitchenWork.Trip(generation: entry.generation, kind: entry.kind))
        if entry.closedByManager == true {
            if let name { return String(localized: "\(name) closed by a manager at \(time): \(who)") }
            return String(localized: "Closed by a manager at \(time): \(who)")
        }
        if let name { return String(localized: "\(name) handed off at \(time) by \(who)") }
        return String(localized: "Handed off at \(time) by \(who)")
    }

    @ViewBuilder private func changeBlock(_ change: BoardOrder.Change) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ChangeWords(change: change, marked: true)
            if workspace.can("kitchen.resolve") {
                ViewThatFits(in: .horizontal) {
                    HStack { decisionButtons(change) }
                    VStack(alignment: .leading) { decisionButtons(change) }
                }
            } else {
                Text("A manager needs to decide what happens to this item.")
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tone.warning.color.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        // Without this the identifier below would replace the identifiers of the buttons inside.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("change-\(order.displayReference)")
    }

    @ViewBuilder private func decisionButtons(_ change: BoardOrder.Change) -> some View {
        ForEach(DecisionSheet.offered(change, to: workspace), id: \.self) { decision in
            // In a narrow column the whole control must grow with its label.
            QuietWordsButton(words: DecisionSheet.title(decision), symbol: nil) {
                present(decision == DecisionSheet.replacement ? .replacement(order) : .decision(order, change, decision))
            }
            .dynamicTypeSize(...DynamicTypeSize.accessibility3)
            .accessibilityIdentifier("decision-\(decision)-\(order.displayReference)")
        }
    }

    private var canRemake: Bool { workspace.can("kitchen.remake") && order.run?.state != "handed_off" }

    /// A row opens when there is progress to see or a remake to order under it.
    private func canOpen(_ group: KitchenWork.PassGroup) -> Bool {
        group.portions.contains { portion in portion.tasks.contains { $0.state != "queued" } }
    }

    @ViewBuilder private func row(_ group: KitchenWork.PassGroup) -> some View {
        let isOpen = open.contains(group.id)
        let content = PreparationSummary(portion: group.portion, count: group.count, changeKind: KitchenWork.openChange(group.portion, in: order)?.kind, atPass: true, progress: progress(group))
        VStack(alignment: .leading, spacing: 8) {
            if canOpen(group) {
                DisclosureRow(isOpen: isOpen, spoken: spoken(group), identifier: "each-\(order.displayReference)-\(group.portion.portionNo)") {
                    if isOpen { open.remove(group.id) } else { open.insert(group.id) }
                } label: {
                    content
                }
                .accessibilityHint(Text("Shows each portion"))
            } else {
                // As wide and as high as with the arrow it gets once it is started.
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    content
                    DisclosureArrow().hidden()
                }
                .frame(minHeight: 44, alignment: .leading)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(spoken(group)))
            }
            if isOpen, canOpen(group) {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(group.portions) { portion in
                        portionDetail(portion, showsNumber: group.count > 1)
                    }
                }
                .padding(.leading, 36)
            }
        }
    }

    /// "Assembly", or "1 at Assembly" when the other portions of the row are done there. A finished
    /// row says Ready only while the order as a whole does not.
    private func progress(_ group: KitchenWork.PassGroup) -> PreparationSummary.Progress? {
        guard runIsOpen else { return nil }
        let owing = KitchenWork.owing(group).map { station in
            station.count == group.count ? station.stationLabel : String(localized: "\(station.count) at \(station.stationLabel)")
        }
        if !owing.isEmpty { return .waiting(owing.joined(separator: " · ")) }
        return order.readiness != "ready" && KitchenWork.isMade(group) ? .made : nil
    }

    private func spoken(_ group: KitchenWork.PassGroup) -> String {
        var text = KitchenWords.counted(group.count, KitchenWords.oneLine(group.portion))
        switch progress(group) {
        case let .waiting(stations)?: text += ", " + String(localized: "waiting for \(stations)")
        case .made?: text += ", " + String(localized: "Ready")
        case nil: break
        }
        if group.portion.isRemake { text += ", " + String(localized: "Remake") }
        return text + KitchenWords.spokenNews(group.portion, kind: KitchenWork.openChange(group.portion, in: order)?.kind, atPass: true)
    }

    @ViewBuilder private func portionDetail(_ portion: Portion, showsNumber: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if showsNumber {
                Text("Portion \(portion.portionNo)").font(.subheadline.weight(.semibold))
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { taskChips(portion) }
                VStack(alignment: .leading, spacing: 6) { taskChips(portion) }
            }
            if canRemake, ["preparing", "ready"].contains(portion.state) {
                Button {
                    present(.mistake(order, portion))
                } label: {
                    Label("Remake", systemImage: "arrow.counterclockwise")
                        .frame(minHeight: 30)
                }
                .buttonStyle(.bordered)
                .accessibilityLabel(Text("Remake \(portion.displayName), portion \(portion.portionNo)"))
                .accessibilityIdentifier("remake-\(order.displayReference)-\(portion.portionNo)")
            }
        }
    }

    @ViewBuilder private func taskChips(_ portion: Portion) -> some View {
        if !portion.tasks.isEmpty, portion.tasks.allSatisfy({ $0.state == "ready" }) {
            StatusBadge(text: String(localized: "Ready"), tone: .good)
        } else {
            ForEach(portion.tasks) { task in
                switch task.state {
                case "ready":
                    StatusBadge(text: String(localized: "\(task.stationLabel) ready"), tone: .good)
                case "preparing":
                    StatusBadge(text: String(localized: "\(task.stationLabel) started"), tone: .info, symbol: "flame.fill")
                default:
                    StatusBadge(text: String(localized: "\(task.stationLabel) not started"), tone: .neutral, symbol: "circle.dashed")
                }
            }
        }
    }

    /// Said by VoiceOver on a Hand off button that cannot be used yet.
    private var notReadyHint: String {
        if let first = missingLines.first { return String(localized: "Missing: \(first)") }
        if !order.changes.isEmpty { return String(localized: "Needs a decision") }
        if let line = order.blockedLines.first { return blockedText(line) }
        return String(localized: "Not ready yet")
    }

    @ViewBuilder private var actions: some View {
        if showsHandoff {
            ActionButton(title: String(localized: "Hand off"), symbol: "tray.and.arrow.up.fill", pending: runner.isPending("handoff-\(order.id)"),
                         disabled: order.readiness != "ready", action: handoff)
                .accessibilityHint(order.readiness == "ready" ? Text("Hands the whole order to the guest or server") : Text(notReadyHint))
                .accessibilityIdentifier("handoff-\(order.displayReference)")
                .held(isHeld)
        }
        if canUndoHandoff || canReplace {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    if canUndoHandoff { undoButton.fixedSize() }
                    if canReplace { replacementButton }
                }
                VStack(spacing: 8) {
                    if canUndoHandoff { undoButton }
                    if canReplace { replacementButton }
                }
            }
        }
    }

    private var showsHandoff: Bool { workspace.can("kitchen.handoff") && runIsOpen }
    private var canReplace: Bool { workspace.can("kitchen.remake") && order.readiness == "handed_off" && !order.portions.isEmpty }

    private var undoButton: some View {
        ActionButton(title: String(localized: "Undo"), symbol: "arrow.uturn.backward", prominent: false,
                     pending: runner.isPending("handoff-\(order.id)"), action: undoHandoff)
            .accessibilityLabel(Text("Undo Hand off for ticket \(order.displayReference)"))
            .accessibilityIdentifier("undo-handoff-\(order.displayReference)")
            .held(isHeld)
    }

    private var replacementButton: some View {
        ActionButton(title: String(localized: "Open replacement"), symbol: "arrow.triangle.2.circlepath", prominent: false) {
            present(.replacement(order))
        }
        .accessibilityIdentifier("replacement-\(order.displayReference)")
        .held(isHeld)
    }
}

// MARK: - Reasoned actions

private let dispositionChoices: [(String, String)] = [
    ("waste", String(localized: "Waste")),
    ("comped", String(localized: "Comped to guest")),
    ("staff_meal", String(localized: "Staff meal")),
    ("served_anyway", String(localized: "Served anyway")),
]

struct DispositionPicker: View {
    @Binding var selection: String

    /// The same words wherever prepared food that was not served is listed.
    static func name(_ classification: String) -> String {
        dispositionChoices.first { $0.0 == classification }?.1 ?? Format.humanize(classification)
    }

    var body: some View {
        Picker("What happened to the food already made?", selection: $selection) {
            ForEach(dispositionChoices, id: \.0) { choice in
                Text(choice.1).tag(choice.0)
            }
        }
        .pickerStyle(.inline)
        .accessibilityIdentifier("disposition-picker")
    }
}

private extension ActionRunner {
    /// Says in the sheet why nothing was sent, and ends the action. What was typed stays.
    func refuse(_ message: String) throws {
        failure = Failure(title: String(localized: "Nothing was sent"), message: message, reasons: [])
        throw CancellationError()
    }

    /// The portion left the board while a sheet about it was open.
    func refuseRemake() throws {
        try refuse(String(localized: "This item is no longer on the board, so there was nothing to remake."))
    }
}

/// Resolves a change that arrived after cooking started. The server applies the decision; the app
/// only collects it and the reason.
struct DecisionSheet: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    /// The kitchen may be left alone while this is open. What was filled in stays while a PIN is entered.
    @StateObject private var gate = PinGate()
    let order: BoardOrder
    let decision: String
    /// Called with the words that confirm the decision, once the server has accepted it.
    let done: (String) -> Void
    /// The change as it reads in the sheet, and the ticket it was read on. A decision is only about these.
    @State private var change: BoardOrder.Change
    @State private var saw: BoardOrder
    @State private var reason = ""
    @State private var disposition = "waste"

    init(order: BoardOrder, change: BoardOrder.Change, decision: String, done: @escaping (String) -> Void) {
        self.order = order
        self.decision = decision
        self.done = done
        _change = State(initialValue: change)
        _saw = State(initialValue: order)
    }

    static func title(_ decision: String) -> String {
        switch decision {
        case "retain": return String(localized: "Keep as made")
        case "cancel": return String(localized: "Stop this item")
        case "replace": return String(localized: "Remake with change")
        case "dismiss": return String(localized: "Acknowledge")
        case replacement: return String(localized: "Open replacement")
        default: return Format.humanize(decision)
        }
    }

    /// Not a decision of its own: the replacement is filled in, and sending it answers the change.
    static let replacement = "open_replacement_run"

    static func offered(_ change: BoardOrder.Change, to workspace: Workspace) -> [String] {
        change.allowedDecisions.filter { $0 != replacement || workspace.can("kitchen.remake") }
    }

    private var needsDisposition: Bool { decision == "cancel" || decision == "replace" }

    static func reasons(_ decision: String) -> [String] {
        switch decision {
        case "retain": return [String(localized: "Guest is happy to keep it"), String(localized: "Already plated")]
        case "cancel": return [String(localized: "Guest cancelled it"), String(localized: "Out of stock"), String(localized: "Entered by mistake")]
        case "replace": return [String(localized: "Guest changed the order"), String(localized: "Allergy"), String(localized: "Entered by mistake")]
        default: return [String(localized: "Seen, nothing to change")]
        }
    }

    var body: some View {
        // The ticket above and the decision on the button: the same words twice had no room on an iPhone.
        FormSheet(title: "#\(order.displayReference)", confirmTitle: decision == "replace" ? String(localized: "Remake") : Self.title(decision),
                  confirmDisabled: !ReasonField.valid(reason), runner: runner, confirm: submit) {
            FormSection("Change on ticket \(order.displayReference)") {
                ChangeWords(change: change)
            }
            if needsDisposition {
                FormSection { DispositionPicker(selection: $disposition) }
            }
            FormSection {
                ReasonField(text: $reason, suggestions: Self.reasons(decision))
            } footer: {
                Text("The reason is kept with the order history.")
            }
        }
        .pinGate(gate)
    }

    private func submit() async -> Bool {
        let ok = await runner.run("decision") { try await gate.carry { try await send() } }
        await live.refresh()
        if ok { done(confirmation) }
        return ok
    }

    private func send() async throws {
        var now = live.board?.orders.first { $0.id == order.id }
        var check = KitchenWork.decisionCheck(now: now, saw: saw, change: change, decision: decision)
        if case .send = check {} else {
            await live.refresh()
            now = live.board?.orders.first { $0.id == order.id }
            check = KitchenWork.decisionCheck(now: now, saw: saw, change: change, decision: decision)
        }
        if let now { saw = now }
        switch check {
        case .closed:
            try runner.refuse(String(localized: "This change is no longer open, so there was nothing to decide."))
        case .remade:
            try runner.refuse(String(localized: "This item was remade while this was open. Send again if the change still needs a decision."))
        case let .changed(newer):
            change = newer
            try runner.refuse(String(localized: "This item changed again while this was open. Read the change, then send your decision."))
        case let .send(version, changeId):
            var payload: [String: JSONValue] = [
                "changeId": .string(changeId), "decision": .string(decision),
                "reason": .string(ReasonField.clean(reason)), "expectedOrderVersion": .int(version),
            ]
            if needsDisposition { payload["disposition"] = .string(disposition) }
            try await model.command("kitchen.resolveChange", .object(payload))
        }
    }

    private var confirmation: String {
        let ticket = order.displayReference
        switch decision {
        case "retain": return String(localized: "Ticket \(ticket): kept as made")
        case "cancel": return String(localized: "Ticket \(ticket): item stopped")
        case "replace": return String(localized: "Remake sent for ticket \(ticket)")
        default: return String(localized: "Ticket \(ticket): change acknowledged")
        }
    }
}

/// One tap says what went wrong with a portion and sends its remake. The spoiled portion is
/// recorded as waste and stays used; the new one uses stock when it is started. A cook sees the
/// two mistakes a cook can report. The pass also has a guest's change, and a way to the full form.
struct MistakeSheet: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @Environment(\.dismiss) private var dismiss
    @StateObject private var runner = ActionRunner()
    /// The kitchen may be left alone while this is open. What was filled in stays while a PIN is entered.
    @StateObject private var gate = PinGate()
    let order: BoardOrder
    let portion: Portion
    let atPass: Bool
    /// Opens the full remake form in place of this sheet.
    let other: () -> Void
    /// Called with the words that confirm the remake, once the server has accepted it.
    let done: (String) -> Void

    private struct Choice: Identifiable {
        let id: String
        /// What is kept with the order history. Always the same words, whatever language is shown.
        let stored: String
        let title: String
        let symbol: String
    }

    private var choices: [Choice] {
        var list = [
            Choice(id: "dropped", stored: "Dropped", title: String(localized: "Dropped"), symbol: "arrow.down.to.line"),
            Choice(id: "made_wrong", stored: "Made wrong", title: String(localized: "Made wrong"), symbol: "xmark.circle"),
        ]
        if atPass {
            list.append(Choice(id: "guest_change", stored: "Guest change", title: String(localized: "Guest change"), symbol: "person.crop.circle.badge.exclamationmark"))
        }
        return list
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("What happened to 1 \(portion.displayName)?")
                        .font(.title3.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    if !portion.modifiers.isEmpty || portion.shownNote != nil {
                        VStack(alignment: .leading, spacing: 4) { DishWords(modifiers: portion.modifiers, note: portion.shownNote) }
                            .foregroundStyle(Color.quiet)
                    }
                    ForEach(choices) { choice in
                        ActionButton(title: choice.title, symbol: choice.symbol, prominent: false, pending: runner.isPending(choice.id), disabled: runner.busy) {
                            Task { await send(choice) }
                        }
                        .accessibilityIdentifier("mistake-choice-\(choice.id)")
                    }
                    if atPass {
                        ActionButton(title: String(localized: "Something else…"), symbol: "ellipsis.circle", prominent: false, disabled: runner.busy, action: other)
                            .accessibilityHint(Text("Type a reason or choose what happened to the food"))
                            .accessibilityIdentifier("mistake-choice-other")
                    }
                    Text("Tap a reason and the kitchen makes a new one. The first one counts as waste.")
                        .font(.footnote)
                        .foregroundStyle(Color.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding()
            }
            .navigationTitle(Text("Ticket \(order.displayReference)"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    // Not while the answer is on its way: it could no longer be shown.
                    Button("Cancel") { dismiss() }
                        .disabled(runner.busy)
                }
            }
            .actionFeedback(runner)
            .interactiveDismissDisabled(runner.busy)
        }
        .pinGate(gate)
        .presentationDetents([.medium, .large])
    }

    private func send(_ choice: Choice) async {
        let ok = await runner.run(choice.id) {
            try await gate.carry {
                // The versions sent are the ones the board holds now, not the ones this sheet opened with.
                guard let now = live.board?.orders.first(where: { $0.id == order.id }), let run = now.run,
                      let current = now.portions.first(where: { $0.attemptId == portion.attemptId })
                else { return try runner.refuseRemake() }
                var payload: [String: JSONValue] = [
                    "attemptId": .string(current.attemptId),
                    "expectedOrderVersion": .int(now.version), "expectedRunVersion": .int(run.version), "expectedAttemptVersion": .int(current.version),
                ]
                if atPass {
                    // The pass may remake for any reason; these three are sent as a remake with waste.
                    payload["reason"] = .string(choice.stored)
                    payload["disposition"] = .string("waste")
                } else {
                    payload["kind"] = .string(choice.id)
                }
                try await model.command(atPass ? "kitchen.remake" : "kitchen.reportMistake", .object(payload))
            }
        }
        await live.refresh()
        if ok {
            done(String(localized: "Remake sent for ticket \(order.displayReference)"))
            dismiss()
        }
    }
}

/// The full remake form, for a reason or an outcome the one-tap choices do not cover.
/// The original stays in the history with what happened to it.
struct RemakeSheet: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    /// The kitchen may be left alone while this is open. What was filled in stays while a PIN is entered.
    @StateObject private var gate = PinGate()
    let order: BoardOrder
    let portion: Portion
    /// Called with the words that confirm the remake, once the server has accepted it.
    let done: (String) -> Void
    @State private var reason = ""
    @State private var disposition = "waste"

    var body: some View {
        FormSheet(title: String(localized: "Remake"), confirmTitle: String(localized: "Remake"),
                  confirmDisabled: !ReasonField.valid(reason), runner: runner, confirm: submit) {
            FormSection("Ticket \(order.displayReference)") {
                VStack(alignment: .leading, spacing: 4) {
                    Text(portion.displayName)
                    DishWords(modifiers: portion.modifiers, note: portion.shownNote)
                }
                .accessibilityElement(children: .combine)
            }
            FormSection { DispositionPicker(selection: $disposition) }
            FormSection {
                ReasonField(text: $reason, suggestions: [
                    String(localized: "Dropped"), String(localized: "Overcooked"), String(localized: "Undercooked"),
                    String(localized: "Made wrong"), String(localized: "Sent back by guest"),
                ])
            } footer: {
                Text("A new portion is queued and uses stock again when it is started.")
            }
        }
        .pinGate(gate)
    }

    private func submit() async -> Bool {
        let ok = await runner.run("remake") {
            try await gate.carry {
                guard let now = live.board?.orders.first(where: { $0.id == order.id }), let run = now.run,
                      let current = now.portions.first(where: { $0.attemptId == portion.attemptId })
                else { return try runner.refuseRemake() }
                try await model.command("kitchen.remake", [
                    "attemptId": .string(current.attemptId), "reason": .string(ReasonField.clean(reason)),
                    "disposition": .string(disposition), "expectedOrderVersion": .int(now.version),
                    "expectedRunVersion": .int(run.version), "expectedAttemptVersion": .int(current.version),
                ])
            }
        }
        await live.refresh()
        if ok { done(String(localized: "Remake sent for ticket \(order.displayReference)")) }
        return ok
    }
}

/// Opens a new run for an order that was already handed off. The first handoff stays in the history.
struct ReplacementSheet: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    /// The kitchen may be left alone while this is open. What was filled in stays while a PIN is entered.
    @StateObject private var gate = PinGate()
    let order: BoardOrder
    /// Told of the ticket before its replacement is sent, and again if the server refuses it.
    let opening: (BoardOrder) -> Void
    let refused: (BoardOrder) -> Void
    /// Called with the words that confirm the replacement, once the server has accepted it.
    let done: (String) -> Void
    /// The ticket as the person last saw it.
    @State private var saw: BoardOrder
    @State private var reason = ""
    @State private var quantities: [String: Int] = [:]

    init(order: BoardOrder, opening: @escaping (BoardOrder) -> Void, refused: @escaping (BoardOrder) -> Void, done: @escaping (String) -> Void) {
        self.order = order
        self.opening = opening
        self.refused = refused
        self.done = done
        _saw = State(initialValue: order)
    }

    private var reasons: [String] {
        if order.changes.contains(where: { $0.lines != nil }) {
            return [String(localized: "Guest changed the order"), String(localized: "Allergy"), String(localized: "Missing from the order")]
        }
        return [String(localized: "Dropped by guest"), String(localized: "Sent back by guest"), String(localized: "Wrong item served"), String(localized: "Missing from the order")]
    }

    private var total: Int { quantities.values.reduce(0, +) }

    var body: some View {
        FormSheet(title: String(localized: "Open replacement"), confirmTitle: String(localized: "Send"),
                  confirmDisabled: total == 0 || !ReasonField.valid(reason), runner: runner, confirm: submit) {
            FormSection {
                ForEach(KitchenWork.replacementLines(order)) { line in
                    Stepper(value: Binding(get: { quantities[line.id] ?? 0 }, set: { quantities[line.id] = $0 }), in: 0 ... line.most) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(quantities[line.id] ?? 0) × \(line.name)")
                            DishWords(modifiers: line.modifiers, note: line.note)
                        }
                    }
                    .accessibilityIdentifier("replacement-qty-\(line.name)")
                }
            } header: {
                Text("What needs to be made again for ticket \(order.displayReference)?")
            }
            FormSection {
                ReasonField(text: $reason, suggestions: reasons)
            } footer: {
                Text("The kitchen makes these again, and they use stock again.")
            }
        }
        .pinGate(gate)
    }

    private func submit() async -> Bool {
        let items: [JSONValue] = quantities.filter { $0.value > 0 }.sorted { $0.key < $1.key }.map { entry in
            ["orderLineId": .string(entry.key), "quantity": .string(String(entry.value))]
        }
        let ok = await runner.run("replacement") {
            try await gate.carry {
                let now = live.board?.orders.first { $0.id == order.id }
                let check = KitchenWork.replacementCheck(now: now, saw: saw)
                if let now { saw = now }
                switch check {
                case .reopened:
                    try runner.refuse(String(localized: "This ticket went back to the kitchen while this was open. Check it before you send more."))
                case let .changed(changes):
                    let news = changes.map { KitchenWords.change($0) }.joined(separator: " ")
                    try runner.refuse(news + " " + String(localized: "Send again if the replacement is still right."))
                case let .send(version):
                    let ticket = saw
                    opening(ticket)
                    do {
                        try await model.command("kitchen.openReplacementRun", [
                            "orderId": .string(order.id), "items": .array(items),
                            "reason": .string(ReasonField.clean(reason)), "expectedOrderVersion": .int(version),
                        ])
                    } catch let error as APIError where error.status != nil {
                        // Without an answer it may have been opened all the same.
                        refused(ticket)
                        throw error
                    }
                }
            }
        }
        await live.refresh()
        if ok { done(String(localized: "Replacement for ticket \(order.displayReference) sent to the kitchen")) }
        return ok
    }
}
