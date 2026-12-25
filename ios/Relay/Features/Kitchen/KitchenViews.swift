import SwiftUI

enum BoardMode {
    case station, expediter
}

/// Full-screen kitchen work for a paired station or pass device.
struct KitchenShell: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @Environment(\.horizontalSizeClass) private var sizeClass
    let workspace: Workspace
    let mode: BoardMode
    @State private var confirmSignOut = false

    var body: some View {
        NavigationStack {
            BoardScreen(workspace: workspace, mode: mode)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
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
                    ToolbarItem(placement: .topBarTrailing) {
                        if let label = model.environmentLabel { EnvironmentBadge(label: label, compact: sizeClass == .compact) }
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

    private var title: String {
        switch mode {
        case .expediter:
            return String(localized: "Pass · \(workspace.userName)")
        case .station:
            let stations = live.board?.stations.map(\.label).joined(separator: " + ") ?? ""
            return stations.isEmpty ? workspace.userName : "\(stations) · \(workspace.userName)"
        }
    }
}

/// The live board. Everything on it is the server's current state; actions go to the server and
/// the board changes only when the server confirms.
struct BoardScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    let mode: BoardMode
    @State private var sheet: BoardSheet?
    /// Handed-off tickets stay available for replacements but out of the way of live work.
    @State private var showsHandedOff = false
    @State private var knownTickets: Set<String>?
    @State private var newTicketCue = 0
    /// Where the open tickets stand. It changes only while nobody is touching the screen.
    @State private var places: [KitchenWork.Place] = []
    @State private var showsInterrupted = false
    /// The preparation whose total was tapped; its tickets are outlined until it is tapped again.
    @State private var highlighted: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        Group {
            if let board = live.board {
                content(board)
                    .environment(\.ticketTargetMinutes, board.targetTicketMinutes ?? KitchenWork.defaultTargetMinutes)
            } else if !live.boardAvailable {
                ContentUnavailableView("No kitchen access", systemImage: "lock.fill", description: Text("Your role doesn’t include the kitchen board."))
            } else if let error = live.boardError {
                ErrorState(message: error) { Task { await live.refresh() } }
            } else {
                LoadingState(label: String(localized: "Loading tickets…"))
            }
        }
        .background(Color(.systemGroupedBackground))
        .background(TouchWatcher().accessibilityHidden(true))
        .safeAreaInset(edge: .top, spacing: 0) { statusBar }
        .onChange(of: liveOrders, initial: true) { _, now in places = KitchenWork.places(before: places, now: now) }
        .task(id: liveOrders.map(\.id)) { await settleTickets() }
        .task(id: live.interrupted) { await showConnectionNotice() }
        .onChange(of: openTickets, initial: true) { _, now in noteTickets(now) }
        .onChange(of: live.board == nil) { _, _ in noteTickets(openTickets) }
        .sensoryFeedback(.impact(weight: .heavy), trigger: newTicketCue)
        .sheet(item: $sheet) { item in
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
                ReplacementSheet(order: order, done: { runner.confirm($0) })
            }
        }
        .actionFeedback(runner, felt: false)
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
    private func showConnectionNotice() async {
        guard showsInterrupted != live.interrupted else { return }
        do { try await Hands.shared.calm(quiet: 0.9, atMost: 2) } catch { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { showsInterrupted = live.interrupted }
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

    /// Shown only while there is something to say; an empty bar would still draw its background.
    @ViewBuilder private var statusBar: some View {
        let totals = self.totals
        let hasNotice = showsInterrupted || live.authorityNotice != nil
        if hasNotice || !totals.isEmpty || nothingLeft {
            VStack(spacing: 6) {
                if hasNotice {
                    VStack(spacing: 6) {
                        if showsInterrupted {
                            Banner(text: connectionText, tone: .warning)
                                .accessibilityIdentifier("connection-banner")
                        }
                        if let notice = live.authorityNotice {
                            Banner(text: notice, tone: .critical, actionTitle: String(localized: "OK")) { live.authorityNotice = nil }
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
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal)
                        .accessibilityIdentifier("totals-clear")
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(.bar)
            .onChange(of: totals.map(\.key)) { _, keys in
                // A total that reached zero has no tickets left to point at.
                if let key = highlighted, !keys.contains(key) { highlighted = nil }
            }
        }
    }

    @ViewBuilder private func content(_ board: Board) -> some View {
        let orders = visibleOrders(board)
        let done = mode == .expediter ? board.orders.filter { $0.readiness == "handed_off" } : []
        if orders.isEmpty, done.isEmpty {
            ContentUnavailableView {
                Label(mode == .station ? "No tickets for this station" : "Nothing at the pass", systemImage: "checkmark.circle")
            } description: {
                Text("New tickets appear here on their own when the POS releases them.")
            }
            .accessibilityIdentifier("board-empty")
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if mode == .expediter {
                        if orders.isEmpty {
                            Label("Nothing waiting at the pass", systemImage: "checkmark.circle")
                                .foregroundStyle(.secondary)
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
            StationTicket(order: order, runner: runner,
                          highlighted: highlighted.map { KitchenWork.contributes(order, to: $0) } ?? false,
                          canReport: workspace.can("kitchen.work"),
                          serverClockOffset: live.serverClockOffset,
                          act: { task, type in Task { await send(type, order: order, task: task) } },
                          report: { sheet = .mistake(order, $0) })
        case .expediter:
            ExpediterTicket(order: order, workspace: workspace, runner: runner,
                            handoff: { Task { await handoff(order) } },
                            present: { sheet = $0 })
        }
    }

    /// References of the tickets with open work on this board.
    private var openTickets: [String] {
        guard let board = live.board else { return [] }
        return visibleOrders(board).map(\.displayReference)
    }

    /// A ticket that was not on the board a moment ago is announced and felt, so it is noticed
    /// without watching the screen. The tickets already there when the board first loads are not.
    private func noteTickets(_ now: [String]) {
        guard live.board != nil else { return }
        guard let known = knownTickets else {
            knownTickets = Set(now)
            return
        }
        let added = now.filter { !known.contains($0) }
        knownTickets = Set(now)
        guard !added.isEmpty else { return }
        newTicketCue += 1
        let words = added.count == 1 ? String(localized: "New ticket \(added[0])") : String(localized: "\(added.count) new tickets")
        AccessibilityNotification.Announcement(words).post()
    }

    /// Live work only; handed-off tickets are listed separately at the pass.
    private func visibleOrders(_ board: Board) -> [BoardOrder] {
        switch mode {
        case .expediter:
            // Food that is ready leaves first; everything else stays oldest first, as the server sends it.
            let open = board.orders.filter { $0.readiness != "handed_off" }
            return open.filter { $0.readiness == "ready" } + open.filter { $0.readiness != "ready" }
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

    /// Every action on a ticket changes the ticket's versions, and the server refuses an action
    /// that carries old ones. So taps on one ticket are sent one after another, each reading the
    /// versions the board holds when its turn comes; taps on different tickets do not wait for
    /// each other.
    private func send(_ type: String, order: BoardOrder, task: Portion.Task) async {
        let orderId = order.id
        let taskId = task.id
        let committed = await runner.enqueue(lane: orderId, key: taskId) {
            guard let now = live.board?.orders.first(where: { $0.id == orderId }), let run = now.run,
                  let portion = now.portions.first(where: { $0.tasks.contains { $0.id == taskId } })
            else {
                // The ticket left the board while this waited its turn: nothing to send.
                await live.refresh()
                throw CancellationError()
            }
            do {
                try await model.command(type, [
                    "taskId": .string(taskId),
                    "expectedOrderVersion": .int(now.version),
                    "expectedRunVersion": .int(run.version),
                    "expectedAttemptVersion": .int(portion.version),
                ])
            } catch {
                await live.refresh()
                throw error
            }
            // Whatever the outcome, show what the server now holds before the next action is sent.
            await live.refresh()
        }
        // Taking a Start back is the one step a cook should see confirmed in words: once for a whole
        // row, when its last portion is back.
        if committed, type == "kitchen.undoStart",
           !order.portions.contains(where: { $0.tasks.contains { runner.isPending($0.id) } }) {
            runner.confirm(String(localized: "Start undone on ticket \(order.displayReference)"))
        }
    }

    private func handoff(_ order: BoardOrder) async {
        let orderId = order.id
        await runner.enqueue(lane: orderId, key: "handoff-\(orderId)", success: String(localized: "Order \(order.displayReference) handed off")) {
            guard let now = live.board?.orders.first(where: { $0.id == orderId }), let run = now.run else {
                await live.refresh()
                throw CancellationError()
            }
            do {
                try await model.command("kitchen.handoff", [
                    "runId": .string(run.id),
                    "expectedOrderVersion": .int(now.version),
                    "expectedRunVersion": .int(run.version),
                ])
            } catch {
                await live.refresh()
                throw error
            }
            await live.refresh()
        }
    }
}

// MARK: - Shared ticket parts

struct TicketHeader: View {
    let order: BoardOrder

    var body: some View {
        NameAndMore {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "#\(order.displayReference)")
                    .font(.title2.weight(.bold))
                    .monospacedDigit()
                    .accessibilityLabel(Text("Ticket \(order.displayReference)"))
                Text(serviceLine)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        } more: {
            if let start = order.firstReleasedAt, order.readiness != "handed_off" {
                ElapsedLabel(since: start, escalates: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var serviceLine: String {
        var parts = [Format.serviceType(order.serviceType)]
        if let table = order.tableRef, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup = order.pickupRef, !pickup.isEmpty { parts.append(String(localized: "Pickup \(pickup)")) }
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

    /// A change the POS made after cooking began, from the facts the server sends. An older
    /// server sends only its own sentence, which is then shown as it is.
    static func change(_ change: BoardOrder.Change) -> String {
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

/// How many, of what, made how. The count leads because it is what a cook reads first.
struct PreparationSummary: View {
    let portion: Portion
    var count = 1
    /// Named when the reader works more than one station on the same ticket.
    var station: String?
    /// At the pass a changed item is the reader's own decision; at a station it is someone else's.
    var atPass = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: "\(count)")
                .font(.title2.weight(.bold))
                .monospacedDigit()
                .frame(minWidth: 26, alignment: .trailing)
            VStack(alignment: .leading, spacing: 4) {
                if let station {
                    Text(station)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                Text(portion.displayName)
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(Array(portion.modifiers.enumerated()), id: \.offset) { _, modifier in
                    Label(KitchenWords.modifier(modifier), systemImage: "arrow.turn.down.right")
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let note = portion.shownNote {
                    Label(note, systemImage: "text.bubble.fill")
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if portion.isRemake {
                    StatusBadge(text: portion.remakeReason.map { String(localized: "Remake · \(KitchenWords.remakeReason($0))") } ?? String(localized: "Remake"),
                                tone: .warning, symbol: "arrow.counterclockwise")
                }
                if portion.hasOpenChange {
                    StatusBadge(text: atPass ? String(localized: "Changed · needs a decision") : String(localized: "Changed · waiting for the pass"),
                                tone: .warning, symbol: "pencil.circle.fill")
                }
            }
        }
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
            .foregroundStyle(.secondary)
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
                Image(systemName: isOpen ? "chevron.up" : "chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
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
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                ForEach(Array(totals.enumerated()), id: \.element.id) { index, total in
                    let chosen = highlighted == total.key
                    let name = KitchenWords.oneLine(total.portion)
                    Button {
                        highlighted = chosen ? nil : total.key
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(verbatim: "\(total.count)")
                                .fontWeight(.bold)
                                .monospacedDigit()
                            Text(name)
                        }
                        .font(.subheadline)
                        .frame(minHeight: 30)
                    }
                    .buttonStyle(.bordered)
                    .tint(chosen ? Color.actionFill : nil)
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
    var highlighted = false
    var canReport = false
    /// How far the server's clock is ahead of this device's; the time left to undo is the server's.
    var serverClockOffset: TimeInterval = 0
    let act: (Portion.Task, String) -> Void
    let report: (Portion) -> Void
    @State private var open: Set<String> = []

    private var runIsOpen: Bool { order.run?.state == "active" || order.run?.state == "ready" }

    var body: some View {
        let groups = KitchenWork.stationGroups(order)
        let namesStation = KitchenWork.spansStations(groups)
        VStack(alignment: .leading, spacing: 12) {
            TicketHeader(order: order)
            ForEach(groups) { group in
                Divider()
                row(group, namesStation: namesStation)
            }
        }
        .card()
        .overlay {
            if highlighted {
                RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.actionFill, lineWidth: 3)
            }
        }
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
            // Ready keeps its place while Undo comes and goes: beside it Undo is on the leading
            // side, named when there is room and its symbol alone when there is not; under a long
            // name, where the step starts at the leading edge, Undo follows Ready.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: 12) {
                    summary(group, namesStation: namesStation, isOpen: isOpen)
                    Spacer(minLength: 8)
                    groupControl(group, undo: .named).fixedSize()
                }
                HStack(alignment: .top, spacing: 12) {
                    summary(group, namesStation: namesStation, isOpen: isOpen)
                    Spacer(minLength: 8)
                    groupControl(group, undo: .symbol).fixedSize()
                }
                VStack(alignment: .leading, spacing: 10) {
                    summary(group, namesStation: namesStation, isOpen: isOpen)
                    groupControl(group, undo: .afterReady)
                }
            }
            if let others = otherStations(group) {
                Text(others).font(.footnote).foregroundStyle(.secondary)
            }
            if isOpen, canOpen(group) {
                VStack(alignment: .leading, spacing: 8) {
                    if group.count > 1 {
                        ForEach(group.entries) { entry in
                            HStack(spacing: 12) {
                                Text("Portion \(entry.portion.portionNo)").font(.subheadline)
                                Spacer(minLength: 8)
                                singleControl(entry).fixedSize()
                            }
                        }
                    }
                    if canReportMistake(group) {
                        Button {
                            report(group.portion)
                        } label: {
                            Label("Report a mistake", systemImage: "exclamationmark.bubble")
                                .frame(minHeight: 30)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("mistake-\(order.displayReference)-\(number)")
                    }
                }
                .padding(.leading, 36)
            }
        }
        .contextMenu {
            if canReportMistake(group) {
                Button {
                    report(group.portion)
                } label: {
                    Label("Report a mistake", systemImage: "exclamationmark.bubble")
                }
            }
        }
    }

    @ViewBuilder private func summary(_ group: KitchenWork.StationGroup, namesStation: Bool, isOpen: Bool) -> some View {
        let content = PreparationSummary(portion: group.portion, count: group.count, station: namesStation ? group.stationLabel : nil)
        if canOpen(group) {
            DisclosureRow(isOpen: isOpen, spoken: spoken(group), identifier: "each-\(order.displayReference)-\(group.portion.portionNo)") {
                if isOpen { open.remove(group.id) } else { open.insert(group.id) }
            } label: {
                content
            }
            .accessibilityHint(group.count > 1 ? Text("Shows each portion") : Text("Shows more for this item"))
        } else {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(spoken(group)))
        }
    }

    private func spoken(_ group: KitchenWork.StationGroup) -> String {
        var text = KitchenWords.counted(group.count, KitchenWords.oneLine(group.portion))
        if group.portion.isRemake { text += ", " + String(localized: "Remake") }
        if group.portion.hasOpenChange { text += ", " + String(localized: "Changed · waiting for the pass") }
        return text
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

    /// One button for the whole row. A row of one keeps the single portion's own identifier.
    @ViewBuilder private func groupControl(_ group: KitchenWork.StationGroup, undo: UndoPlacement) -> some View {
        let name = group.portion.displayName
        let number = group.portion.portionNo
        let scope = group.count > 1 ? "group-" : ""
        let pending = group.entries.contains { runner.isPending($0.task.id) }
        switch group.state {
        case "queued":
            ActionButton(title: String(localized: "Start"), symbol: "flame.fill", pending: pending) {
                for entry in group.entries { act(entry.task, "kitchen.startTask") }
            }
            .accessibilityLabel(Text("Start \(KitchenWords.counted(group.count, name))"))
            .accessibilityIdentifier("start-\(scope)\(order.displayReference)-\(number)")
        case "preparing":
            let undoName = KitchenWords.counted(group.count, name)
            let undoIdentifier = "undo-\(scope)\(order.displayReference)-\(number)"
            HStack(spacing: 8) {
                if undo != .afterReady { undoStart(group.entries, name: undoName, identifier: undoIdentifier, symbolOnly: undo == .symbol) }
                ActionButton(title: String(localized: "Ready"), symbol: "checkmark", fill: .readyFill, pending: pending) {
                    for entry in group.entries { act(entry.task, "kitchen.readyTask") }
                }
                .accessibilityLabel(Text("Mark \(KitchenWords.counted(group.count, name)) ready"))
                .accessibilityIdentifier("ready-\(scope)\(order.displayReference)-\(number)")
                if undo == .afterReady { undoStart(group.entries, name: undoName, identifier: undoIdentifier, symbolOnly: false) }
            }
        case "ready":
            HStack(spacing: 8) {
                StatusBadge(text: String(localized: "Ready"), tone: .good)
                    .accessibilityIdentifier("done-\(scope)\(order.displayReference)-\(number)")
                // Undoing a whole row at once is rarely what is meant; a row of several is undone
                // portion by portion, from the opened row.
                if group.count == 1, runIsOpen, let entry = group.entries.first {
                    notReady(entry)
                }
            }
        default:
            StatusBadge(text: Format.humanize(group.state), tone: .neutral)
        }
    }

    /// The same step for one portion of an opened row.
    @ViewBuilder private func singleControl(_ entry: KitchenWork.Entry) -> some View {
        let name = entry.portion.displayName
        let number = entry.portion.portionNo
        switch entry.task.state {
        case "queued":
            ActionButton(title: String(localized: "Start"), symbol: "flame.fill", prominent: false, pending: runner.isPending(entry.task.id)) {
                act(entry.task, "kitchen.startTask")
            }
            .accessibilityLabel(Text("Start \(name), portion \(number)"))
            .accessibilityIdentifier("start-\(order.displayReference)-\(number)")
        case "preparing":
            HStack(spacing: 8) {
                undoStart([entry], name: name, identifier: "undo-\(order.displayReference)-\(number)", symbolOnly: true)
                ActionButton(title: String(localized: "Ready"), symbol: "checkmark", prominent: false, pending: runner.isPending(entry.task.id)) {
                    act(entry.task, "kitchen.readyTask")
                }
                .accessibilityLabel(Text("Mark \(name), portion \(number) ready"))
                .accessibilityIdentifier("ready-\(order.displayReference)-\(number)")
            }
        case "ready":
            HStack(spacing: 8) {
                StatusBadge(text: String(localized: "Ready"), tone: .good)
                    .accessibilityIdentifier("done-\(order.displayReference)-\(number)")
                if runIsOpen { notReady(entry) }
            }
        default:
            StatusBadge(text: Format.humanize(entry.task.state), tone: .neutral)
        }
    }

    /// Where Undo goes beside Ready, so that Ready does not move when Undo appears or leaves.
    private enum UndoPlacement { case named, symbol, afterReady }

    /// Shown for the short time a Start can be taken back, then gone. It is the quieter of the
    /// two, so the step a cook means most of the time stays the obvious one.
    @ViewBuilder private func undoStart(_ entries: [KitchenWork.Entry], name: String, identifier: String, symbolOnly: Bool) -> some View {
        if entries.contains(where: { $0.task.undoStartUntil != nil }) {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let open = KitchenWork.undoable(entries, serverNow: context.date.addingTimeInterval(serverClockOffset))
                if !open.isEmpty {
                    Button {
                        for entry in open { act(entry.task, "kitchen.undoStart") }
                    } label: {
                        // The bordered style adds its own padding around this: 44 points in all.
                        if symbolOnly {
                            Label("Undo", systemImage: "arrow.uturn.backward").labelStyle(.iconOnly).frame(minWidth: 20, minHeight: 30)
                        } else {
                            Label("Undo", systemImage: "arrow.uturn.backward").frame(minHeight: 30)
                        }
                    }
                    .buttonStyle(.bordered)
                    .frame(minWidth: 44, minHeight: 44)
                    .disabled(open.contains { runner.isPending($0.task.id) })
                    .accessibilityLabel(Text("Undo Start for \(name)"))
                    .accessibilityIdentifier(identifier)
                }
            }
        }
    }

    private func notReady(_ entry: KitchenWork.Entry) -> some View {
        Button("Not ready") { act(entry.task, "kitchen.recallTask") }
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
            .disabled(runner.isPending(entry.task.id))
            .accessibilityLabel(Text("Mark \(entry.portion.displayName), portion \(entry.portion.portionNo) not ready"))
            .accessibilityIdentifier("recall-\(order.displayReference)-\(entry.portion.portionNo)")
    }
}

// MARK: - Expediter

/// What the pass has in front of it, in one line: how many tickets can go, how many need a
/// decision and how many are still being made.
struct PassSummary: View {
    let orders: [BoardOrder]

    var body: some View {
        let ready = orders.filter { $0.readiness == "ready" }.count
        let decisions = orders.filter { !$0.changes.isEmpty }.count
        let held = orders.filter { $0.readiness == "held" }.count
        let making = orders.count - ready - held
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { badges(ready, decisions, making, held) }
            VStack(alignment: .leading, spacing: 6) { badges(ready, decisions, making, held) }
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

/// A ticket as the pass reads it. The first line answers the pass's question: can this go, and if
/// not, which station still owes what. Each different preparation is one row with its count;
/// opening a row shows every portion's progress and where a remake is ordered.
struct ExpediterTicket: View {
    let order: BoardOrder
    let workspace: Workspace
    @ObservedObject var runner: ActionRunner
    let handoff: () -> Void
    let present: (BoardScreen.BoardSheet) -> Void
    @State private var open: Set<String> = []

    private var runIsOpen: Bool { order.run?.state == "active" || order.run?.state == "ready" }
    private var missing: [KitchenWork.Missing] { runIsOpen ? KitchenWork.missing(order) : [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TicketHeader(order: order)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { statusBadges }
                VStack(alignment: .leading, spacing: 6) { statusBadges }
            }
            if let reason = order.run?.reason, order.run.map(trip)?.isReplacement == true {
                Text("Reason: \(reason)").font(.subheadline).foregroundStyle(.secondary)
            }
            if order.readiness != "handed_off", !missingLines.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(missingLines, id: \.self) { line in
                        Label(line, systemImage: "hourglass")
                            .font(.subheadline.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("reasons-\(order.displayReference)")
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
            if !order.handoffs.isEmpty {
                Divider()
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(order.handoffs.enumerated()), id: \.offset) { _, entry in
                        Label(handoffText(entry), systemImage: "checkmark.seal.fill")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("handoffs-\(order.displayReference)")
            }
            actions
        }
        .card()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ticket-\(order.displayReference)")
    }

    @ViewBuilder private var statusBadges: some View {
        statusBadge
        if let run = order.run, let name = tripName(trip(run)) {
            StatusBadge(text: name, tone: .info, symbol: trip(run).isReplacement ? "arrow.triangle.2.circlepath" : "list.bullet")
        }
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
        case "waiting": badge = (String(localized: "Missing"), .warning, "hourglass")
        case "ready": badge = (String(localized: "Ready to hand off"), .good, "checkmark.circle.fill")
        case "handed_off": badge = (String(localized: "Handed off"), .info, "checkmark.seal.fill")
        default: badge = (String(localized: "Nothing to prepare"), .neutral, "circle")
        }
        return StatusBadge(text: badge.0, tone: badge.1, symbol: badge.2)
            .accessibilityIdentifier("readiness-\(order.displayReference)")
    }

    /// A released item that no station makes. It holds up the handoff even when all other food is ready.
    private func blockedText(_ line: BoardOrder.BlockedLine) -> String {
        String(localized: "\(Quantity.display(line.quantity)) \(line.name) is not sent to any station. A manager needs to give it one.")
    }

    /// Which station still owes what: "2 Burger at Assembly".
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
        if let name = tripName(KitchenWork.Trip(generation: entry.generation, kind: entry.kind)) {
            return String(localized: "\(name) handed off at \(time) by \(who)")
        }
        return String(localized: "Handed off at \(time) by \(who)")
    }

    @ViewBuilder private func changeBlock(_ change: BoardOrder.Change) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(KitchenWords.change(change), systemImage: "pencil.circle.fill")
                .font(.subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            if workspace.can("kitchen.resolve") {
                ViewThatFits(in: .horizontal) {
                    HStack { decisionButtons(change) }
                    VStack(alignment: .leading) { decisionButtons(change) }
                }
            } else {
                Text("A manager needs to decide what happens to this item.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        // Without this the identifier below would replace the identifiers of the buttons inside.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("change-\(order.displayReference)")
    }

    @ViewBuilder private func decisionButtons(_ change: BoardOrder.Change) -> some View {
        ForEach(change.allowedDecisions, id: \.self) { decision in
            Button(DecisionSheet.title(decision)) { present(.decision(order, change, decision)) }
                .buttonStyle(.bordered)
                .frame(minHeight: 44)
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
        let content = PreparationSummary(portion: group.portion, count: group.count, atPass: true)
        VStack(alignment: .leading, spacing: 8) {
            if canOpen(group) {
                DisclosureRow(isOpen: isOpen, spoken: spoken(group), identifier: "each-\(order.displayReference)-\(group.portion.portionNo)") {
                    if isOpen { open.remove(group.id) } else { open.insert(group.id) }
                } label: {
                    content
                }
                .accessibilityHint(Text("Shows each portion"))
            } else {
                content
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

    private func spoken(_ group: KitchenWork.PassGroup) -> String {
        var text = KitchenWords.counted(group.count, KitchenWords.oneLine(group.portion))
        if group.portion.isRemake { text += ", " + String(localized: "Remake") }
        if group.portion.hasOpenChange { text += ", " + String(localized: "Changed · needs a decision") }
        return text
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
                    StatusBadge(text: String(localized: "\(task.stationLabel) started"), tone: .warning, symbol: "flame.fill")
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
        if workspace.can("kitchen.handoff"), runIsOpen {
            ActionButton(title: String(localized: "Hand off"), symbol: "tray.and.arrow.up.fill", pending: runner.isPending("handoff-\(order.id)"),
                         disabled: order.readiness != "ready", action: handoff)
                .accessibilityHint(order.readiness == "ready" ? Text("Hands the whole order to the guest or server") : Text(notReadyHint))
                .accessibilityIdentifier("handoff-\(order.displayReference)")
        }
        if workspace.can("kitchen.remake"), order.readiness == "handed_off", !order.portions.isEmpty {
            ActionButton(title: String(localized: "Open replacement"), symbol: "arrow.triangle.2.circlepath", prominent: false) {
                present(.replacement(order))
            }
            .accessibilityIdentifier("replacement-\(order.displayReference)")
        }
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
        default: return Format.humanize(decision)
        }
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
        FormSheet(title: Self.title(decision), confirmTitle: Self.title(decision),
                  confirmDisabled: !ReasonField.valid(reason), runner: runner, confirm: submit) {
            Section("Change on ticket \(order.displayReference)") {
                Text(KitchenWords.change(change))
            }
            if needsDisposition {
                Section { DispositionPicker(selection: $disposition) }
            }
            Section {
                ReasonField(text: $reason, suggestions: Self.reasons(decision))
            } footer: {
                Text("The reason is kept with the order history.")
            }
        }
    }

    private func submit() async -> Bool {
        let ok = await runner.run("decision") { try await send() }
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
                        Text(KitchenWords.oneLine(portion))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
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
                    Text("The first one is recorded as waste. A new one goes to the kitchen and uses stock when it is started.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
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
        .presentationDetents([.medium, .large])
    }

    private func send(_ choice: Choice) async {
        let ok = await runner.run(choice.id) {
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
    let order: BoardOrder
    let portion: Portion
    /// Called with the words that confirm the remake, once the server has accepted it.
    let done: (String) -> Void
    @State private var reason = ""
    @State private var disposition = "waste"

    var body: some View {
        FormSheet(title: String(localized: "Remake"), confirmTitle: String(localized: "Remake"),
                  confirmDisabled: !ReasonField.valid(reason), runner: runner, confirm: submit) {
            Section("Ticket \(order.displayReference)") {
                Text(KitchenWords.oneLine(portion))
            }
            Section { DispositionPicker(selection: $disposition) }
            Section {
                ReasonField(text: $reason, suggestions: [
                    String(localized: "Dropped"), String(localized: "Overcooked"), String(localized: "Undercooked"),
                    String(localized: "Made wrong"), String(localized: "Sent back by guest"),
                ])
            } footer: {
                Text("A new portion is queued and uses stock again when it is started.")
            }
        }
    }

    private func submit() async -> Bool {
        let ok = await runner.run("remake") {
            guard let now = live.board?.orders.first(where: { $0.id == order.id }), let run = now.run,
                  let current = now.portions.first(where: { $0.attemptId == portion.attemptId })
            else { return try runner.refuseRemake() }
            try await model.command("kitchen.remake", [
                "attemptId": .string(current.attemptId), "reason": .string(ReasonField.clean(reason)),
                "disposition": .string(disposition), "expectedOrderVersion": .int(now.version),
                "expectedRunVersion": .int(run.version), "expectedAttemptVersion": .int(current.version),
            ])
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
    let order: BoardOrder
    /// Called with the words that confirm the replacement, once the server has accepted it.
    let done: (String) -> Void
    /// The ticket as the person last saw it.
    @State private var saw: BoardOrder
    @State private var reason = ""
    @State private var quantities: [String: Int] = [:]

    init(order: BoardOrder, done: @escaping (String) -> Void) {
        self.order = order
        self.done = done
        _saw = State(initialValue: order)
    }

    private struct Line: Identifiable {
        let id: String
        let name: String
        let max: Int
    }

    private var lines: [Line] {
        var seen: [String: Line] = [:]
        var orderOfAppearance: [String] = []
        for portion in order.portions {
            if let existing = seen[portion.orderLineId] {
                seen[portion.orderLineId] = Line(id: existing.id, name: existing.name, max: existing.max + 1)
            } else {
                seen[portion.orderLineId] = Line(id: portion.orderLineId, name: portion.itemName, max: 1)
                orderOfAppearance.append(portion.orderLineId)
            }
        }
        return orderOfAppearance.compactMap { seen[$0] }
    }

    private var total: Int { quantities.values.reduce(0, +) }

    var body: some View {
        FormSheet(title: String(localized: "Open replacement"), confirmTitle: String(localized: "Send to kitchen"),
                  confirmDisabled: total == 0 || !ReasonField.valid(reason), runner: runner, confirm: submit) {
            Section {
                ForEach(lines) { line in
                    Stepper(value: Binding(get: { quantities[line.id] ?? 0 }, set: { quantities[line.id] = $0 }), in: 0 ... line.max) {
                        Text("\(quantities[line.id] ?? 0) × \(line.name)")
                    }
                    .accessibilityIdentifier("replacement-qty-\(line.name)")
                }
            } header: {
                Text("What needs to be made again for ticket \(order.displayReference)?")
            }
            Section {
                ReasonField(text: $reason, suggestions: [
                    String(localized: "Dropped by guest"), String(localized: "Sent back by guest"), String(localized: "Wrong item served"),
                    String(localized: "Missing from the order"),
                ])
            } footer: {
                Text("The kitchen makes these again for the same sale, and they use stock again when started. The first handoff stays in the order history.")
            }
        }
    }

    private func submit() async -> Bool {
        let items: [JSONValue] = quantities.filter { $0.value > 0 }.sorted { $0.key < $1.key }.map { entry in
            ["orderLineId": .string(entry.key), "quantity": .string(String(entry.value))]
        }
        let ok = await runner.run("replacement") {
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
                try await model.command("kitchen.openReplacementRun", [
                    "orderId": .string(order.id), "items": .array(items),
                    "reason": .string(ReasonField.clean(reason)), "expectedOrderVersion": .int(version),
                ])
            }
        }
        await live.refresh()
        if ok { done(String(localized: "Replacement for ticket \(order.displayReference) sent to the kitchen")) }
        return ok
    }
}
