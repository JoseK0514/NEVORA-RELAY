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

    enum BoardSheet: Identifiable {
        case decision(BoardOrder, BoardOrder.Change, String)
        case remake(BoardOrder, Portion)
        case replacement(BoardOrder)

        var id: String {
            switch self {
            case let .decision(_, change, decision): return "decision-\(change.id)-\(decision)"
            case let .remake(_, portion): return "remake-\(portion.id)"
            case let .replacement(order): return "replacement-\(order.id)"
            }
        }
    }

    var body: some View {
        Group {
            if let board = live.board {
                content(board)
            } else if !live.boardAvailable {
                ContentUnavailableView("No kitchen access", systemImage: "lock.fill", description: Text("Your role doesn’t include the kitchen board."))
            } else if let error = live.boardError {
                ErrorState(message: error) { Task { await live.refresh() } }
            } else {
                LoadingState(label: String(localized: "Loading tickets…"))
            }
        }
        .background(Color(.systemGroupedBackground))
        .safeAreaInset(edge: .top, spacing: 0) { statusBar }
        .onChange(of: openTickets, initial: true) { _, now in noteTickets(now) }
        .onChange(of: live.board == nil) { _, _ in noteTickets(openTickets) }
        .sensoryFeedback(.impact(weight: .heavy), trigger: newTicketCue)
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case let .decision(order, change, decision):
                DecisionSheet(order: order, change: change, decision: decision)
            case let .remake(order, portion):
                RemakeSheet(order: order, portion: portion)
            case let .replacement(order):
                ReplacementSheet(order: order)
            }
        }
        .actionFeedback(runner)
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

    /// Shown only while there is something to say; an empty bar would still draw its background.
    @ViewBuilder private var statusBar: some View {
        if live.connection != .live || live.authorityNotice != nil {
            VStack(spacing: 6) {
                if live.connection != .live {
                    Banner(text: connectionText, tone: .warning)
                        .accessibilityIdentifier("connection-banner")
                }
                if let notice = live.authorityNotice {
                    Banner(text: notice, tone: .critical, actionTitle: String(localized: "OK")) { live.authorityNotice = nil }
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal)
            .padding(.vertical, 6)
            .background(.bar)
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
                    grid(orders)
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
                        if showsHandedOff { grid(done) }
                    }
                }
                .padding()
            }
            .refreshable { await live.refresh() }
        }
    }

    private func grid(_ orders: [BoardOrder]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 330, maximum: 560), spacing: 14, alignment: .top)], spacing: 14) {
            ForEach(orders) { order in
                switch mode {
                case .station:
                    StationTicket(order: order, timeZone: workspace.timeZone, runner: runner) { _, task, type in
                        Task { await send(type, order: order, task: task) }
                    }
                case .expediter:
                    ExpediterTicket(order: order, workspace: workspace, runner: runner,
                                    handoff: { Task { await handoff(order) } },
                                    present: { sheet = $0 })
                }
            }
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
        await runner.enqueue(lane: orderId, key: taskId) {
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
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "#\(order.displayReference)")
                    .font(.title2.weight(.bold))
                    .monospacedDigit()
                    .accessibilityLabel(Text("Ticket \(order.displayReference)"))
                Text(serviceLine)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer()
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

struct PortionSummary: View {
    let portion: Portion
    let countOnLine: Int
    /// More than one when identical portions nobody has started are shown as one row.
    var together = 1
    /// At the pass a changed item is the reader's own decision; at a station it is someone else's.
    var atPass = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.headline)
            ForEach(Array(portion.modifiers.enumerated()), id: \.offset) { _, modifier in
                Label(modifierText(modifier), systemImage: "plus.circle")
                    .font(.subheadline)
            }
            if let note = portion.note, !note.isEmpty {
                Label(note, systemImage: "text.bubble")
                    .font(.subheadline.weight(.semibold))
            }
            if portion.isRemake {
                StatusBadge(text: portion.remakeReason.map { String(localized: "Remake · \($0)") } ?? String(localized: "Remake"), tone: .warning, symbol: "arrow.counterclockwise")
            }
            if portion.hasOpenChange {
                StatusBadge(text: atPass ? String(localized: "Changed · needs a decision") : String(localized: "Changed · waiting for the pass"),
                            tone: .warning, symbol: "pencil.circle.fill")
            }
        }
    }

    private var title: String {
        var text = portion.itemName
        if let variation = portion.variationName, !variation.isEmpty { text += " (\(variation))" }
        if portion.quantity != "1" { text += " · \(Quantity.display(portion.quantity))" }
        if together > 1 { return "\(together) × \(text)" }
        if countOnLine > 1 { text += " · " + String(localized: "\(portion.portionNo) of \(countOnLine)") }
        return text
    }

    private func modifierText(_ modifier: Portion.Modifier) -> String {
        modifier.quantity == "1" ? modifier.name : "\(modifier.name) × \(Quantity.display(modifier.quantity))"
    }
}

func portionsOnLine(_ order: BoardOrder, _ portion: Portion) -> Int {
    order.portions.filter { $0.orderLineId == portion.orderLineId }.count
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

// MARK: - Station

struct StationTicket: View {
    let order: BoardOrder
    let timeZone: TimeZone
    @ObservedObject var runner: ActionRunner
    let act: (Portion, Portion.Task, String) -> Void

    private var mine: [(Portion, Portion.Task)] {
        order.portions.flatMap { portion in portion.tasks.filter(\.mine).map { (portion, $0) } }
    }

    private func work(in state: String) -> [(Portion, Portion.Task)] { mine.filter { $0.1.state == state } }

    /// One tap for a ticket of identical work. Each portion is still sent as its own action, in
    /// order, exactly as if its own button had been tapped.
    @ViewBuilder private var bulkActions: some View {
        let queued = work(in: "queued")
        let started = work(in: "preparing")
        if queued.count > 1 {
            ActionButton(title: String(localized: "Start all \(queued.count)"), symbol: "flame.fill", prominent: false,
                         disabled: queued.contains { runner.isPending($0.1.id) }) {
                for (portion, task) in queued { act(portion, task, "kitchen.startTask") }
            }
            .accessibilityIdentifier("start-all-\(order.displayReference)")
        }
        if started.count > 1 {
            ActionButton(title: String(localized: "All \(started.count) ready"), symbol: "checkmark", prominent: false,
                         disabled: started.contains { runner.isPending($0.1.id) }) {
                for (portion, task) in started { act(portion, task, "kitchen.readyTask") }
            }
            .accessibilityIdentifier("ready-all-\(order.displayReference)")
        }
    }

    /// What the other stations have done with the same portion, where the server shares it.
    private func otherStations(_ portion: Portion) -> String? {
        let others = portion.tasks.filter { !$0.mine }
        guard !others.isEmpty else { return nil }
        return others.map { task in
            switch task.state {
            case "ready": return String(localized: "\(task.stationLabel) ready")
            case "preparing": return String(localized: "\(task.stationLabel) started")
            default: return String(localized: "\(task.stationLabel) not started")
            }
        }.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TicketHeader(order: order)
            if !mine.isEmpty {
                let started = mine.filter { $0.1.state != "queued" }.count
                Text("\(started) of \(mine.count) started")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("started-count-\(order.displayReference)")
                bulkActions
            }
            ForEach(mine, id: \.1.id) { portion, task in
                Divider()
                VStack(alignment: .leading, spacing: 10) {
                    PortionSummary(portion: portion, countOnLine: portionsOnLine(order, portion))
                    if let others = otherStations(portion) {
                        Text(others).font(.footnote).foregroundStyle(.secondary)
                    }
                    taskControls(portion, task)
                }
            }
            HeldLines(order: order, timeZone: timeZone)
        }
        .card()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ticket-\(order.displayReference)")
    }

    @ViewBuilder private func taskControls(_ portion: Portion, _ task: Portion.Task) -> some View {
        switch task.state {
        case "queued":
            ActionButton(title: String(localized: "Start"), symbol: "flame.fill", pending: runner.isPending(task.id)) {
                act(portion, task, "kitchen.startTask")
            }
            .accessibilityLabel(Text("Start \(portion.itemName), portion \(portion.portionNo)"))
            .accessibilityIdentifier("start-\(order.displayReference)-\(portion.portionNo)")
        case "preparing":
            if let by = task.startedBy, let at = task.startedAt {
                Label("Started by \(by) at \(Format.time(at, timeZone: timeZone))", systemImage: "flame.fill")
                    .font(.subheadline)
                    .foregroundStyle(Color.statusWarning)
                    .accessibilityIdentifier("cooking-\(order.displayReference)-\(portion.portionNo)")
            }
            ActionButton(title: String(localized: "Ready"), symbol: "checkmark", fill: .readyFill, pending: runner.isPending(task.id)) {
                act(portion, task, "kitchen.readyTask")
            }
            .accessibilityLabel(Text("Mark \(portion.itemName), portion \(portion.portionNo) ready"))
            .accessibilityIdentifier("ready-\(order.displayReference)-\(portion.portionNo)")
        case "ready":
            HStack {
                StatusBadge(text: String(localized: "Ready"), tone: .good)
                    .accessibilityIdentifier("done-\(order.displayReference)-\(portion.portionNo)")
                Spacer()
                if order.run?.state == "active" || order.run?.state == "ready" {
                    Button("Not ready") { act(portion, task, "kitchen.recallTask") }
                        .buttonStyle(.bordered)
                        .frame(minHeight: 44)
                        .disabled(runner.isPending(task.id))
                        .accessibilityLabel(Text("Mark \(portion.itemName), portion \(portion.portionNo) not ready"))
                }
            }
        default:
            StatusBadge(text: Format.humanize(task.state), tone: .neutral)
        }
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

struct ExpediterTicket: View {
    let order: BoardOrder
    let workspace: Workspace
    @ObservedObject var runner: ActionRunner
    let handoff: () -> Void
    let present: (BoardScreen.BoardSheet) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TicketHeader(order: order)
            HStack(spacing: 8) {
                readinessBadge
                if let run = order.run, run.generation > 1 {
                    StatusBadge(text: Self.replacementName(run.generation), tone: .info, symbol: "arrow.triangle.2.circlepath")
                }
            }
            if let reason = order.run?.reason, (order.run?.generation ?? 1) > 1 {
                Text("Reason: \(reason)").font(.subheadline).foregroundStyle(.secondary)
            }
            if !reasons.isEmpty, order.readiness != "handed_off" {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(reasons, id: \.self) { reason in
                        // The symbol follows the ticket's state, not the wording of the sentence.
                        Label(reason, systemImage: order.readiness == "blocked" ? "hand.raised.fill" : "hourglass")
                            .font(.subheadline.weight(.medium))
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
                Label("\(Quantity.display(line.quantity)) \(line.name): \(line.reason)", systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline)
                    .foregroundStyle(Color.statusWarning)
            }
            ForEach(portionGroups) { group in
                Divider()
                portionRow(group.portion, together: group.count)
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

    private var readinessBadge: some View {
        let badge: (String, Tone, String)
        switch order.readiness {
        case "held": badge = (String(localized: "Held"), .neutral, "pause.circle.fill")
        case "blocked": badge = (String(localized: "Blocked"), .critical, "hand.raised.fill")
        case "waiting": badge = (String(localized: "Waiting"), .warning, "hourglass")
        case "ready": badge = (String(localized: "Ready to hand off"), .good, "checkmark.circle.fill")
        case "handed_off": badge = (String(localized: "Handed off"), .info, "checkmark.seal.fill")
        default: badge = (String(localized: "Nothing to prepare"), .neutral, "circle")
        }
        return StatusBadge(text: badge.0, tone: badge.1, symbol: badge.2)
            .accessibilityIdentifier("readiness-\(order.displayReference)")
    }

    /// The kitchen's name for work sent again after a handoff: "Replacement", then "Replacement 2".
    static func replacementName(_ generation: Int) -> String {
        generation > 2 ? String(localized: "Replacement \(generation - 1)") : String(localized: "Replacement")
    }

    private func handoffText(_ entry: BoardOrder.Handoff) -> String {
        let who = entry.by ?? String(localized: "someone")
        let time = Format.time(entry.committedAt, timeZone: workspace.timeZone)
        if entry.generation > 1 {
            return String(localized: "\(Self.replacementName(entry.generation)) handed off at \(time) by \(who)")
        }
        return String(localized: "Handed off at \(time) by \(who)")
    }

    /// Why the order cannot be handed off yet. A change waiting for a decision has its own card
    /// below, so its sentence is not repeated here.
    private var reasons: [String] {
        let shownBelow = Set(order.changes.map(\.summary))
        return order.blockedReasons.filter { !shownBelow.contains($0) }
    }

    @ViewBuilder private func changeBlock(_ change: BoardOrder.Change) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(change.summary, systemImage: "pencil.circle.fill")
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

    private struct PortionGroup: Identifiable {
        let portion: Portion
        let count: Int
        let untouched: Bool
        var id: Portion.ID { portion.id }
    }

    /// The pass reads a ticket at a glance: identical portions that nobody has started yet are
    /// one row ("2 × Fries"). As soon as work starts on one, each is listed on its own.
    private var portionGroups: [PortionGroup] {
        var groups: [PortionGroup] = []
        for portion in order.portions {
            let untouched = !portion.isRemake && !portion.hasOpenChange && portion.tasks.allSatisfy { $0.state == "queued" }
            if untouched, let last = groups.last, last.untouched, last.portion.orderLineId == portion.orderLineId {
                groups[groups.count - 1] = PortionGroup(portion: last.portion, count: last.count + 1, untouched: true)
            } else {
                groups.append(PortionGroup(portion: portion, count: 1, untouched: untouched))
            }
        }
        return groups
    }

    @ViewBuilder private func portionRow(_ portion: Portion, together: Int = 1) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            PortionSummary(portion: portion, countOnLine: portionsOnLine(order, portion), together: together, atPass: true)
            // Untouched portions are already covered by the "Waiting for…" lines above; the
            // per-station progress appears once work on a portion has begun.
            if portion.tasks.contains(where: { $0.state != "queued" }) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { taskChips(portion) }
                    VStack(alignment: .leading, spacing: 6) { taskChips(portion) }
                }
            }
            if workspace.can("kitchen.remake"), ["preparing", "ready"].contains(portion.state), order.run?.state != "handed_off" {
                Button {
                    present(.remake(order, portion))
                } label: {
                    Label("Remake", systemImage: "arrow.counterclockwise")
                }
                .buttonStyle(.bordered)
                .frame(minHeight: 44)
                .accessibilityLabel(Text("Remake \(portion.itemName), portion \(portion.portionNo)"))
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

    @ViewBuilder private var actions: some View {
        if workspace.can("kitchen.handoff"), let run = order.run, run.state == "active" || run.state == "ready" {
            ActionButton(title: String(localized: "Hand off"), symbol: "tray.and.arrow.up.fill", pending: runner.isPending("handoff-\(order.id)"),
                         disabled: order.readiness != "ready", action: handoff)
                .accessibilityHint(order.readiness == "ready" ? Text("Hands the whole order to the guest or server") : Text(order.blockedReasons.first ?? String(localized: "Not ready yet")))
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

/// Resolves a change that arrived after cooking started. The server applies the decision; the app
/// only collects it and the reason.
struct DecisionSheet: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    let order: BoardOrder
    let change: BoardOrder.Change
    let decision: String
    @State private var reason = ""
    @State private var disposition = "waste"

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
        FormSheet(title: Self.title(decision), confirmTitle: String(localized: "Confirm"),
                  confirmDisabled: !ReasonField.valid(reason), runner: runner, confirm: submit) {
            Section("Change on ticket \(order.displayReference)") {
                Text(change.summary)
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
        var payload: [String: JSONValue] = [
            "changeId": .string(change.id), "decision": .string(decision),
            "reason": .string(ReasonField.clean(reason)), "expectedOrderVersion": .int(order.version),
        ]
        if needsDisposition { payload["disposition"] = .string(disposition) }
        let ok = await runner.run("decision") { try await model.command("kitchen.resolveChange", .object(payload)) }
        await live.refresh()
        return ok
    }
}

/// Remakes one portion before handoff. The original stays in the history with what happened to it.
struct RemakeSheet: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    let order: BoardOrder
    let portion: Portion
    @State private var reason = ""
    @State private var disposition = "waste"

    var body: some View {
        FormSheet(title: String(localized: "Remake"), confirmTitle: String(localized: "Remake"),
                  confirmDisabled: !ReasonField.valid(reason), runner: runner, confirm: submit) {
            Section("Ticket \(order.displayReference)") {
                Text("\(portion.itemName) · portion \(portion.portionNo)")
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
        guard let run = order.run else { return false }
        let ok = await runner.run("remake") {
            try await model.command("kitchen.remake", [
                "attemptId": .string(portion.attemptId), "reason": .string(ReasonField.clean(reason)),
                "disposition": .string(disposition), "expectedOrderVersion": .int(order.version),
                "expectedRunVersion": .int(run.version), "expectedAttemptVersion": .int(portion.version),
            ])
        }
        await live.refresh()
        return ok
    }
}

/// Opens a new run for an order that was already handed off. The first handoff stays in the history.
struct ReplacementSheet: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var runner = ActionRunner()
    let order: BoardOrder
    @State private var reason = ""
    @State private var quantities: [String: Int] = [:]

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
            try await model.command("kitchen.openReplacementRun", [
                "orderId": .string(order.id), "items": .array(items),
                "reason": .string(ReasonField.clean(reason)), "expectedOrderVersion": .int(order.version),
            ])
        }
        await live.refresh()
        return ok
    }
}
