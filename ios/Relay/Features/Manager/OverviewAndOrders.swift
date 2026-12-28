import SwiftUI

/// What is happening right now, station by station, with every number leading to the records
/// behind it. Opened from Today.
struct OverviewScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    private struct Snapshot {
        let overview: Overview
        let setup: SetupProgress?
    }
    @StateObject private var loader = Loader<Snapshot>("/overview")
    let workspace: Workspace
    let openKitchen: () -> Void

    var body: some View {
        LoadedContent(loader: loader, retry: load, notice: live.interrupted ? connectionText : nil) { snapshot in
            let overview = snapshot.overview
            List {
                if overview.authority.status == "recovery" {
                    FormSection {
                        NavigationLink {
                            RecoveryScreen(workspace: workspace)
                        } label: {
                            Label("This location is being recovered. Review open orders and stock.", systemImage: "cross.case.fill")
                                .foregroundStyle(Color.statusCritical)
                        }
                    }
                }
                if let setup = snapshot.setup, !setup.complete {
                    FormSection {
                        NavigationLink {
                            SetupScreen(workspace: workspace)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Label("Finish setting up", systemImage: "checklist").font(.headline)
                                Text("\(setup.completedCount) of \(setup.steps.count) steps done")
                                    .font(.subheadline)
                                    .foregroundStyle(Color.quiet)
                            }
                        }
                        .accessibilityIdentifier("overview-setup")
                    }
                }
                // What needs someone now, most urgent first.
                FormSection("Tickets right now") {
                    // There with a zero too: coming and going, it would move the rows under a finger.
                    drill(String(localized: "Waiting for a decision"), overview.kitchen.needsDecision, symbol: "pencil.circle.fill",
                          tone: overview.kitchen.needsDecision > 0 ? .warning : .neutral, id: "tile-decisions", action: openKitchen)
                    drill(String(localized: "Ready to hand off"), overview.kitchen.ready, symbol: "checkmark.circle.fill",
                          tone: overview.kitchen.ready > 0 ? .good : .neutral, id: "tile-ready", action: openKitchen)
                    drill(String(localized: "In the kitchen"), overview.kitchen.cooking, symbol: "flame.fill", id: "tile-cooking", action: openKitchen)
                    drill(String(localized: "Held"), overview.kitchen.held, symbol: "pause.circle.fill", id: "tile-held", action: openKitchen)
                    if let oldest = overview.kitchen.oldestOpenAt {
                        LabeledContent {
                            ElapsedLabel(since: oldest, showsIcon: false).foregroundStyle(Color.quiet)
                        } label: {
                            Label("Oldest open ticket", systemImage: "clock")
                        }
                    }
                }
                // The pushed board has the same access requirements as the Kitchen tab.
                .disabled(!workspace.canAny(["kitchen.view", "expedite.view", "kitchen.work"]))
                if workspace.can("orders.view") {
                    FormSection {
                        NavigationLink {
                            OrdersScreen(workspace: workspace, serviceDay: overview.serviceDay)
                        } label: {
                            LabeledContent {
                                Text("\(overview.kitchen.ordersToday)").monospacedDigit().foregroundStyle(Color.quiet)
                            } label: {
                                Label("Orders", systemImage: "list.bullet.rectangle")
                            }
                        }
                        .accessibilityIdentifier("tile-orders-today")
                        NavigationLink {
                            OrdersScreen(workspace: workspace, initialState: "handed_off", serviceDay: overview.serviceDay)
                        } label: {
                            LabeledContent {
                                Text("\(overview.kitchen.handedOffToday)").monospacedDigit().foregroundStyle(Color.quiet)
                            } label: {
                                Label("Handed off", systemImage: "checkmark.seal")
                            }
                        }
                    } header: {
                        Text("Today · \(Format.serviceDay(overview.serviceDay))")
                    }
                }
                if !overview.stations.isEmpty {
                    FormSection("Portions at each station") {
                        ForEach(overview.stations) { station in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(station.label).font(.headline)
                                if station.queued == 0, station.preparing == 0 {
                                    Text("Nothing waiting").font(.subheadline).foregroundStyle(Color.quiet)
                                } else {
                                    SideBySide(spacing: 8) {
                                        if station.queued > 0 {
                                            StatusBadge(text: String(localized: "\(station.queued) to start"), tone: .neutral, symbol: "tray.full")
                                        }
                                        if station.preparing > 0 {
                                            StatusBadge(text: String(localized: "\(station.preparing) started"), tone: .warning, symbol: "flame.fill")
                                        }
                                    }
                                    if let oldest = station.oldestAt { ElapsedLabel(since: oldest, oldest: true) }
                                }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
                if workspace.can("inventory.view") {
                    FormSection("Stock") {
                        // Only what needs a look; a row of zeros says nothing.
                        if overview.inventory.negative == 0, overview.inventory.low == 0, overview.inventory.incompleteCoverage == 0 {
                            Label("No stock warnings", systemImage: "checkmark.circle").foregroundStyle(Color.quiet)
                        }
                        if overview.inventory.negative > 0 {
                            listing(String(localized: "Below zero"), overview.inventory.negative, symbol: "minus.circle.fill",
                                  tone: .critical, id: "tile-negative") { InventoryScreen(workspace: workspace, alertsOnly: true) }
                        }
                        if overview.inventory.low > 0 {
                            listing(String(localized: "Running low"), overview.inventory.low, symbol: "exclamationmark.triangle.fill",
                                  tone: .warning, id: "tile-low") { InventoryScreen(workspace: workspace, alertsOnly: true) }
                        }
                        if overview.inventory.incompleteCoverage > 0 {
                            listing(String(localized: "Menu items without stock tracking"), overview.inventory.incompleteCoverage, symbol: "questionmark.circle",
                                  tone: .warning, id: "tile-coverage") {
                                if workspace.can("recipes.manage") { BestSellersScreen(workspace: workspace) } else { InventoryScreen(workspace: workspace) }
                            }
                        }
                    }
                }
                FormSection("Exceptions") {
                    if overview.exceptions.open == 0 {
                        Label("No open exceptions", systemImage: "checkmark.circle").foregroundStyle(Color.quiet)
                    } else {
                        ForEach(overview.exceptions.latest) { item in
                            NavigationLink {
                                ExceptionsScreen(workspace: workspace)
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.summary)
                                    Text(Format.dateTime(item.createdAt, timeZone: workspace.timeZone)).font(.caption).foregroundStyle(Color.quiet)
                                }
                            }
                        }
                        if overview.exceptions.open > overview.exceptions.latest.count {
                            NavigationLink("See all \(overview.exceptions.open)") { ExceptionsScreen(workspace: workspace) }
                        }
                    }
                }
                FormSection("POS") {
                    if let integration = overview.integration {
                        RowLink(allowed: workspace.canAny(["pos.manage", "diagnostics.view"])) {
                            IntegrationScreen(workspace: workspace)
                        } label: {
                            NameAndMore {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(PracticeKitchen.shown(integration.displayName))
                                    if let last = integration.lastAppliedAt {
                                        Text("Last ticket received \(Format.dateTime(last, timeZone: workspace.timeZone))")
                                            .font(.caption)
                                            .foregroundStyle(Color.quiet)
                                    }
                                }
                            } more: {
                                IntegrationBadge(status: integration.status)
                            }
                        }
                    } else {
                        Label("No POS connected", systemImage: "bolt.slash").foregroundStyle(Color.quiet)
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Right now")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: live.changeCount) { await load() }
    }

    private var connectionText: String {
        if let at = live.lastSyncedAt {
            let time = Format.time(at, timeZone: workspace.timeZone)
            return String(localized: "Reconnecting. These numbers were last updated at \(time).")
        }
        return String(localized: "Reconnecting. These numbers may be out of date.")
    }

    private func drill(_ label: String, _ value: Int, symbol: String, tone: Tone = .neutral, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Label(label, systemImage: symbol).foregroundStyle(tone.textColor)
                Spacer()
                // A count that is not zero is the thing to read; zeros step back.
                Text("\(value)")
                    .monospacedDigit()
                    .fontWeight(value > 0 ? .semibold : .regular)
                    .foregroundStyle(value > 0 ? Color.primary : Color.quiet)
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Color(.tertiaryLabel)).accessibilityHidden(true)
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        // In the list's own style the whole row takes the tap, not only the words in it.
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text("\(value)"))
        .accessibilityIdentifier(id)
    }

    /// The same row for what opens a page of its own.
    private func listing<Page: View>(_ label: String, _ value: Int, symbol: String, tone: Tone, id: String, @ViewBuilder page: () -> Page) -> some View {
        NavigationLink(destination: page) {
            LabeledContent {
                Text("\(value)").monospacedDigit().fontWeight(.semibold).foregroundStyle(.primary)
            } label: {
                Label(label, systemImage: symbol).foregroundStyle(tone.textColor)
            }
        }
        .accessibilityIdentifier(id)
    }

    private func load() async {
        await loader.load {
            // The setup row sits above the tickets. Publish them together so it never
            // pushes a row out from under a finger when the second request finishes.
            async let overview: Overview = model.get("/overview")
            var setup: SetupProgress?
            if workspace.canAny(["config.manage", "business.manage"]) {
                setup = (try? await model.get("/setup")) ?? loader.value?.setup
            }
            let snapshot = try await Snapshot(overview: overview, setup: setup)
            try Task.checkCancellation()
            return snapshot
        }
    }
}

struct IntegrationBadge: View {
    let status: String

    var body: some View {
        switch status {
        case "verified": StatusBadge(text: String(localized: "Working"), tone: .good)
        case "mapped": StatusBadge(text: String(localized: "Waiting for the first order"), tone: .info, symbol: "link")
        case "connected": StatusBadge(text: String(localized: "Choose its location"), tone: .info, symbol: "link")
        case "degraded": StatusBadge(text: String(localized: "Having problems"), tone: .warning)
        case "disconnected": StatusBadge(text: String(localized: "Disconnected"), tone: .critical, symbol: "bolt.slash.fill")
        default: StatusBadge(text: Format.humanize(status), tone: .neutral)
        }
    }
}

// MARK: - Orders

struct OrdersScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader: Loader<OrderList>
    let workspace: Workspace
    /// The choice the page opens with. Its answer is the one kept for the next time.
    private let initialState: String
    private let serviceDay: String?
    @State private var search = ""
    @State private var state: String
    @State private var asked = false
    @StateObject private var runner = ActionRunner()
    /// Every row read once "Show older orders" was used. The first page keeps refreshing on its own.
    @State private var older: [OrderList.Row] = []
    @State private var olderCursor: String?
    @State private var olderFor = ""
    /// The filter the first page on screen was read with.
    @State private var loadedFor = ""

    init(workspace: Workspace, initialState: String = "", serviceDay: String? = nil) {
        self.workspace = workspace
        self.initialState = initialState
        self.serviceDay = serviceDay
        _state = State(initialValue: initialState)
        _loader = StateObject(wrappedValue: Loader("/orders?\(serviceDay ?? "")|\(initialState)"))
    }

    private var filterKey: String { "\(search)|\(state)" }

    private struct Trigger: Equatable {
        let change: Int
        let search: String
        let state: String
    }

    private let states: [(String, String)] = [
        ("", String(localized: "All")), ("held", String(localized: "Held")), ("active", String(localized: "In the kitchen")),
        ("ready", String(localized: "Ready")), ("handed_off", String(localized: "Handed off")), ("canceled", String(localized: "Canceled")),
    ]

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            List {
                FormSection {
                    Picker("Kitchen state", selection: $state) {
                        ForEach(states, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    .quietChoice()
                    .accessibilityIdentifier("orders-filter")
                    if let serviceDay {
                        ValueRow(label: String(localized: "Service day"), value: Format.serviceDay(serviceDay))
                    }
                }
                if list.orders.isEmpty {
                    FormSection {
                        ContentUnavailableView {
                            Label(search.isEmpty && state.isEmpty ? "No orders" : "No matching orders", systemImage: "list.bullet.rectangle")
                        } description: {
                            if !search.isEmpty {
                                Text("Check the ticket number, table or item name.").foregroundStyle(Color.quiet)
                            } else if state.isEmpty {
                                Text("Orders appear here when the POS sends them.").foregroundStyle(Color.quiet)
                            }
                        }
                    }
                } else {
                    let hasOlder = olderFor == loadedFor && !older.isEmpty && list.nextBefore != nil
                    let cursor = hasOlder ? olderCursor : list.nextBefore
                    FormSection {
                        ForEach(hasOlder ? Self.join(list, older) : list.orders) { order in
                            NavigationLink {
                                OrderDetailScreen(workspace: workspace, orderId: order.id, reference: order.displayReference)
                            } label: {
                                OrderRow(order: order, timeZone: workspace.timeZone)
                            }
                            .accessibilityIdentifier("order-\(order.displayReference)")
                            // Until the answer to what was just chosen is here, these are the ones from before.
                            .opacity(loadedFor.isEmpty || loadedFor == filterKey ? 1 : 0.4)
                        }
                        if let cursor {
                            Button {
                                Task { await loadOlder(before: cursor, after: list) }
                            } label: {
                                HStack {
                                    Text("Show older orders")
                                    Spacer()
                                    if runner.isPending("older") { ProgressView() }
                                }
                                .frame(minHeight: 44)
                            }
                            .disabled(runner.busy || loadedFor != filterKey)
                            .accessibilityIdentifier("orders-older")
                        }
                    } header: {
                        ZoneNote(timeZone: workspace.timeZone)
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Orders")
        .actionFeedback(runner)
        .searchable(text: $search, prompt: Text("Ticket, table or item"))
        .task(id: Trigger(change: live.changeCount, search: search, state: state)) {
            // Wait briefly so typing does not send a request per letter. The page itself opens at once.
            if asked { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            asked = true
            await load()
        }
    }

    private static func join(_ list: OrderList, _ older: [OrderList.Row]) -> [OrderList.Row] {
        Pages.join(list.orders, more: list.nextBefore != nil, older: older, at: \.placedAt)
    }

    private func load() async {
        let key = filterKey
        await loader.load(keep: search.isEmpty && state == initialState) {
            let list: OrderList = try await model.get("/orders", query: [
                "q": search.isEmpty ? nil : search, "state": state.isEmpty ? nil : state, "serviceDay": serviceDay, "limit": "100",
            ])
            try Task.checkCancellation()
            // The rows on this page may be pushed off the next one.
            if olderFor == key, !older.isEmpty { older = Self.join(list, older) }
            loadedFor = key
            return list
        }
    }

    private func loadOlder(before cursor: String, after list: OrderList) async {
        let key = filterKey
        await runner.run("older") {
            let page: OrderList = try await model.get("/orders", query: [
                "q": search.isEmpty ? nil : search, "state": state.isEmpty ? nil : state, "serviceDay": serviceDay, "limit": "100", "before": cursor,
            ])
            guard key == filterKey else { return }
            // From the page that was on screen: a refresh since then may already have moved rows off it.
            let known = Set(page.orders.map(\.id))
            let before = olderFor == key && !older.isEmpty ? older : list.orders
            older = before.filter { !known.contains($0.id) } + page.orders
            olderFor = key
            olderCursor = page.nextBefore
        }
    }
}

struct OrderRow: View {
    let order: OrderList.Row
    let timeZone: TimeZone
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if typeSize.isAccessibilitySize {
                // At the largest text sizes each fact gets its own line, so a ticket number or a
                // time is never broken in the middle.
                ticket
                Text("\(place) · \(time)").font(.subheadline).foregroundStyle(Color.quiet)
            } else {
                HStack(alignment: .firstTextBaseline) {
                    ticket
                    Text(place).font(.subheadline).foregroundStyle(Color.quiet)
                    Spacer()
                    Text(time).font(.subheadline).foregroundStyle(Color.quiet).multilineTextAlignment(.trailing)
                }
            }
            Text(order.summary).font(.subheadline)
            badges
        }
        .accessibilityElement(children: .combine)
    }

    private var ticket: some View {
        Text(verbatim: "#\(order.displayReference)").font(.headline).monospacedDigit().fixedSize()
    }

    /// Orders can span several days, so a time from another day carries its date.
    private var time: String { Format.dayAwareTime(order.placedAt, timeZone: timeZone) }

    @ViewBuilder private var badges: some View {
        let content = Group {
            KitchenStateBadge(state: order.kitchenState)
            if order.replacementsSent > 0 {
                StatusBadge(text: order.replacementsSent == 1 ? String(localized: "Replacement sent") : String(localized: "\(order.replacementsSent) replacements sent"),
                            tone: .info, symbol: "arrow.triangle.2.circlepath")
            }
            if order.openChanges > 0 { StatusBadge(text: String(localized: "Needs decision"), tone: .warning, symbol: "pencil.circle.fill") }
            if order.commercialState != "open" { StatusBadge(text: Format.posState(order.commercialState), tone: .neutral) }
        }
        // Side by side when they fit, one under another when they do not.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { content }
            VStack(alignment: .leading, spacing: 6) { content }
        }
    }

    private var place: String {
        var parts = [Format.serviceType(order.serviceType)]
        if let table = order.tableRef, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup = order.pickupRef, !pickup.isEmpty { parts.append(PracticeKitchen.guest(pickup)) }
        return parts.joined(separator: " · ")
    }
}

struct KitchenStateBadge: View {
    let state: String
    // Canceled is how the order ended, not something that still has to be put right: it is not red.

    var body: some View {
        switch state {
        case "held": StatusBadge(text: String(localized: "Held"), tone: .neutral, symbol: "pause.circle.fill")
        case "active": StatusBadge(text: String(localized: "In the kitchen"), tone: .warning, symbol: "flame.fill")
        case "ready": StatusBadge(text: String(localized: "Ready"), tone: .good)
        case "handed_off": StatusBadge(text: String(localized: "Handed off"), tone: .info, symbol: "checkmark.seal.fill")
        case "canceled": StatusBadge(text: String(localized: "Canceled"), tone: .neutral, symbol: "xmark.circle.fill")
        default: StatusBadge(text: Format.humanize(state), tone: .neutral)
        }
    }
}

/// One order from POS ticket to handoff: every run, every portion, the stock each used and who did what.
struct OrderDetailScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader: Loader<OrderDetail>
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    let orderId: String
    /// The number the tapped row showed, so the page has its title from the start.
    private let reference: String?
    @State private var deciding: Deciding?
    @State private var closing: IdentifiedText?

    init(workspace: Workspace, orderId: String, reference: String?) {
        self.workspace = workspace
        self.orderId = orderId
        self.reference = reference
        _loader = StateObject(wrappedValue: Loader("/orders/\(orderId)"))
    }

    /// A decision on a changed item, taken from this screen with the same sheet the pass uses.
    struct Deciding: Identifiable {
        let order: BoardOrder
        let change: BoardOrder.Change
        let decision: String
        var id: String { "\(change.id)-\(decision)" }
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { detail in
            List {
                FormSection {
                    SideBySide(spacing: 8) {
                        KitchenStateBadge(state: detail.order.kitchenState)
                        if detail.order.recoveryRequired { StatusBadge(text: String(localized: "Needs recovery review"), tone: .critical) }
                    }
                    ValueRow(label: String(localized: "Service"), value: place(detail.order))
                    ValueRow(label: String(localized: "Placed"), value: Format.dateTime(detail.order.placedAt, timeZone: workspace.timeZone))
                    ValueRow(label: String(localized: "Sale"), value: Format.sale(detail.order.commercialState, payment: detail.order.paymentState))
                }
                closeSection(detail)
                FormSection("Items") {
                    ForEach(detail.lines) { line in
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(Quantity.display(line.orderedQuantity)) × \(line.name)")
                                .font(.headline)
                                .strikethrough(line.canceled)
                            if let modifiers = line.modifiers, !modifiers.isEmpty {
                                Text(modifiers.compactMap(\.name).joined(separator: ", ")).font(.subheadline)
                            }
                            if let note = line.note, !note.isEmpty {
                                let warns = KitchenWork.warns(note: note)
                                SymbolAndWords(words: note, symbol: warns ? "exclamationmark.triangle.fill" : "text.bubble")
                                    .font(warns ? .headline : .subheadline)
                                    .foregroundStyle(warns ? Color.statusCritical : Color.primary)
                            }
                            if line.canceled {
                                StatusBadge(text: String(localized: "Canceled"), tone: .neutral, symbol: "xmark.circle.fill")
                            } else if line.releasedQuantity != line.orderedQuantity {
                                StatusBadge(text: String(localized: "\(Quantity.display(line.releasedQuantity)) released to the kitchen"), tone: .neutral, symbol: "pause.circle.fill")
                            }
                            if let blocked = line.blockedReason {
                                Label(Format.blockedReason(blocked), systemImage: "exclamationmark.triangle.fill").font(.subheadline).foregroundStyle(Color.statusWarning)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                ForEach(detail.runs) { run in
                    FormSection {
                        ForEach(run.attempts) { attempt in
                            NavigationLink {
                                AttemptScreen(workspace: workspace, attempt: attempt, orderReference: detail.order.displayReference)
                            } label: {
                                attemptRow(attempt)
                            }
                            .accessibilityIdentifier("attempt-\(run.generation)-\(attempt.portionNo)-\(attempt.attemptNumber)")
                        }
                    } header: {
                        Text(runTitle(run))
                    } footer: {
                        VStack(alignment: .leading, spacing: 2) {
                            if let time = Self.kitchenTime(run) { Text(time).accessibilityIdentifier("run-time-\(run.generation)") }
                            if let record = TicketClosing.record(run) { Text(record).accessibilityIdentifier("run-closed-\(run.generation)") }
                            if let reason = run.reason { Text("Reason: \(reason)") }
                        }
                    }
                }
                if !detail.changes.isEmpty {
                    FormSection("Changes after cooking started") {
                        ForEach(detail.changes) { change in
                            VStack(alignment: .leading, spacing: 4) {
                                if let open = live.board?.orders.first(where: { $0.id == orderId })?.changes.first(where: { $0.id == change.id }) {
                                    ChangeWords(change: open)
                                } else {
                                    Text(change.summary)
                                }
                                if change.decisions.isEmpty {
                                    StatusBadge(text: String(localized: "Waiting for a decision"), tone: .warning, symbol: "pencil.circle.fill")
                                    openDecision(change.id)
                                }
                                ForEach(Array(change.decisions.enumerated()), id: \.offset) { _, decision in
                                    Text("\(DecisionSheet.title(decision.decision)) · \(decision.actor.map(Format.actor) ?? "—") · \(decision.reason)")
                                        .font(.subheadline)
                                        .foregroundStyle(Color.quiet)
                                }
                            }
                        }
                    }
                }
                handoffSection(detail)
                FormSection {
                    ForEach(detail.timeline) { entry in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entry.text)
                            Text([Format.time(entry.at, timeZone: workspace.timeZone), entry.actor.map(Format.actor)].compactMap { $0 }.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(Color.quiet)
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Timeline")
                        ZoneNote(timeZone: workspace.timeZone)
                    }
                }
                // Kept for tracing an order back to the POS; not needed to read the order.
                // The practice kitchen has no POS.
                if !workspace.isDemo {
                    FormSection("POS record") {
                        ValueRow(label: String(localized: "POS reference"), value: detail.order.externalOrderId)
                        ValueRow(label: String(localized: "POS revision"), value: "\(detail.order.revisionNo)")
                    }
                }
                if workspace.can("exceptions.manage"), detail.lines.contains(where: { $0.blockedReason != nil }) {
                    FormSection {
                        ActionButton(title: String(localized: "Try this order again"), symbol: "arrow.clockwise", prominent: false, pending: runner.isPending("reprocess")) {
                            Task {
                                await runner.run("reprocess", success: String(localized: "Order reprocessed")) {
                                    try await model.command("orders.reprocess", ["orderId": .string(orderId)])
                                }
                                await load()
                            }
                        }
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                    } footer: {
                        Text("Orders go by themselves once the item has a station. Use this only if this one didn’t.")
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle((loader.value?.order.displayReference ?? reference).map { "#\($0)" } ?? String(localized: "Order"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $deciding) { item in
            if item.decision == DecisionSheet.replacement {
                ReplacementSheet(order: item.order, opening: { _ in }, refused: { _ in }, done: { runner.confirm($0) })
            } else {
                DecisionSheet(order: item.order, change: item.change, decision: item.decision, done: { runner.confirm($0) })
            }
        }
        .sheet(item: $closing) { item in
            // Read from the order as it is now, so a change made meanwhile is closed with its own versions.
            if let detail = loader.value, let run = detail.runs.first(where: { $0.id == item.text }) {
                CloseTicketSheet(detail: detail, run: run, refresh: load) {
                    runner.confirm(String(localized: "Ticket closed"))
                    Task { await load() }
                }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    /// Offered by the server: only for a late ticket that is still open, to someone who may close it.
    private func closeSection(_ detail: OrderDetail) -> some View {
        ForEach(detail.runs.filter { $0.canClose == true }) { run in
            FormSection {
                ActionButton(title: String(localized: "Close ticket"), symbol: "checkmark.seal", prominent: false) {
                    closing = IdentifiedText(text: run.id)
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("close-ticket")
            } footer: {
                Text("If nobody will finish it on a kitchen screen, close it here.")
            }
        }
    }

    /// A ticket a manager closed was not handed off by anybody: its own section says who closed it.
    @ViewBuilder private func handoffSection(_ detail: OrderDetail) -> some View {
        let closed = Set(detail.runs.filter { $0.closedOutcome != nil }.map(\.generation))
        let handoffs = detail.handoffs.filter { !closed.contains($0.generation) }
        if !handoffs.isEmpty {
            FormSection("Handoffs") {
                ForEach(handoffs) { handoff in
                    Label(handoffLine(handoff), systemImage: "checkmark.seal.fill")
                }
            }
            .accessibilityIdentifier("order-handoffs")
        }
    }

    /// The decision buttons for a changed item, when this person may decide and the live board
    /// has the ticket. Otherwise the screen says where the decision is made.
    @ViewBuilder private func openDecision(_ changeId: String) -> some View {
        if workspace.can("kitchen.resolve") {
            if let order = live.board?.orders.first(where: { $0.id == orderId }), let change = order.changes.first(where: { $0.id == changeId }) {
                ViewThatFits(in: .horizontal) {
                    HStack { decisionButtons(order, change) }
                    VStack(alignment: .leading) { decisionButtons(order, change) }
                }
            } else {
                Text("Decide this on the Kitchen tab.").font(.footnote).foregroundStyle(Color.quiet)
            }
        } else {
            Text("Someone at the pass or a manager decides what happens to this item.").font(.footnote).foregroundStyle(Color.quiet)
        }
    }

    @ViewBuilder private func decisionButtons(_ order: BoardOrder, _ change: BoardOrder.Change) -> some View {
        ForEach(DecisionSheet.offered(change, to: workspace), id: \.self) { decision in
            Button { deciding = Deciding(order: order, change: change, decision: decision) } label: { Text(DecisionSheet.title(decision)).frame(minHeight: 30) }
                .buttonStyle(.bordered)
                .dynamicTypeSize(...DynamicTypeSize.accessibility3)
                .accessibilityIdentifier("order-decision-\(decision)")
        }
    }

    private func place(_ order: OrderDetail.Header) -> String {
        var parts = [Format.serviceType(order.serviceType)]
        if let table = order.tableRef, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup = order.pickupRef, !pickup.isEmpty { parts.append(PracticeKitchen.guest(pickup)) }
        return parts.joined(separator: " · ")
    }

    private func handoffLine(_ handoff: OrderDetail.Handoff) -> String {
        let trips = loader.value?.runs.map { KitchenWork.Trip(generation: $0.generation, kind: $0.kind) } ?? []
        // Counted over the runs, as their headings are.
        let name = KitchenWork.tripName(KitchenWork.Trip(generation: handoff.generation, kind: handoff.kind), among: trips)
        let what = name.map { String(localized: "\($0) handed off") } ?? String(localized: "Handed off")
        return "\(what) · \(Format.time(handoff.committedAt, timeZone: workspace.timeZone)) · \(handoff.actor.map(Format.actor) ?? "—")"
    }

    /// How long this trip through the kitchen took, or has taken so far.
    static func kitchenTime(_ run: OrderDetail.Run) -> String? {
        guard let seconds = run.seconds else { return nil }
        let time = Format.duration(seconds: seconds)
        let late = run.late == true
        if run.handedOffAt == nil {
            return late ? String(localized: "In the kitchen for \(time) so far · late") : String(localized: "In the kitchen for \(time) so far")
        }
        return late ? String(localized: "In the kitchen for \(time) · late") : String(localized: "In the kitchen for \(time)")
    }

    private func runTitle(_ run: OrderDetail.Run) -> String {
        let trips = loader.value?.runs.map { KitchenWork.Trip(generation: $0.generation, kind: $0.kind) } ?? []
        let kind = KitchenWork.tripName(KitchenWork.Trip(generation: run.generation, kind: run.kind), among: trips) ?? String(localized: "Original order")
        return "\(kind) · \(run.closedOutcome == nil ? Self.kitchenWords(run.state) : String(localized: "Closed"))"
    }

    /// The same words the kitchen screens use, so an order reads the same everywhere.
    static func kitchenWords(_ state: String) -> String {
        switch state {
        case "queued": return String(localized: "Not started")
        case "preparing": return String(localized: "Started")
        case "active": return String(localized: "In progress")
        case "ready": return String(localized: "Ready")
        case "handed_off": return String(localized: "Handed off")
        case "canceled": return String(localized: "Canceled")
        default: return Format.humanize(state)
        }
    }

    /// A portion made again: "remake", then "remake 2".
    static func remakeName(_ attemptNumber: Int) -> String {
        attemptNumber > 2 ? String(localized: "remake \(attemptNumber - 1)") : String(localized: "remake")
    }

    private func attemptRow(_ attempt: OrderDetail.Attempt) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(String(localized: "\(attempt.itemName) · portion \(attempt.portionNo)") + (attempt.attemptNumber > 1 ? " · " + Self.remakeName(attempt.attemptNumber) : ""))
                .font(.headline)
            SideBySide {
                StatusBadge(text: Self.kitchenWords(attempt.state),
                            tone: attempt.state == "ready" || attempt.state == "handed_off" ? .good : attempt.state == "preparing" ? .warning : .neutral,
                            symbol: attempt.state == "preparing" ? "flame.fill" : attempt.state == "queued" ? "circle.dashed" : attempt.state == "canceled" ? "xmark.circle.fill" : nil)
                if attempt.consumed { StatusBadge(text: String(localized: "Stock used"), tone: .info, symbol: "shippingbox.fill") }
                if !attempt.current { StatusBadge(text: String(localized: "Replaced"), tone: .neutral, symbol: "arrow.counterclockwise") }
            }
            if let disposition = attempt.dispositionRecord {
                Text(String(localized: "Prepared food: \(DispositionPicker.name(disposition.classification))") + (disposition.reason.map { " · \($0)" } ?? ""))
                    .font(.subheadline)
                    .foregroundStyle(Color.quiet)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        await loader.load { try await model.get("/orders/\(orderId)") }
    }
}

/// Closes a late ticket nobody finished. The one question is whether it was cooked, and each answer
/// says what it does to the stock before it is chosen.
struct CloseTicketSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let detail: OrderDetail
    let run: OrderDetail.Run
    let refresh: () async -> Void
    let done: () -> Void
    @State private var cooked: Bool?
    @State private var disposition = "waste"

    private var effect: TicketClosing { TicketClosing(run) }

    var body: some View {
        FormSheet(title: "#\(detail.order.displayReference)", confirmTitle: String(localized: "Close ticket"),
                  confirmDisabled: cooked == nil, runner: runner, confirm: submit) {
            FormSection {
                choice(true, title: String(localized: "It was cooked"), text: effect.effect(cooked: true))
                choice(false, title: String(localized: "It was not cooked"), text: effect.effect(cooked: false))
            } header: {
                Text("What happened to it?")
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    Text("What was already deducted from stock stays deducted.")
                    if detail.lines.contains(where: { $0.blockedReason != nil }) {
                        Text("An item without a station never reached the kitchen, so nothing is deducted for it either way.")
                    }
                }
            }
            if let cooked, effect.needsDisposition(cooked: cooked) {
                FormSection {
                    DispositionPicker(selection: $disposition)
                } footer: {
                    Text(effect.started == 1 ? "1 portion was started, so its ingredients are already deducted." : "\(effect.started) portions were started, so their ingredients are already deducted.")
                }
            }
        }
    }

    private func choice(_ value: Bool, title: String, text: String) -> some View {
        let chosen = cooked == value
        return Button {
            cooked = value
        } label: {
            HStack(spacing: 12) {
                Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(chosen ? Color.accentColor : Color.quiet)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.headline).foregroundStyle(Color.primary)
                    Text(text).font(.subheadline).foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier(value ? "close-cooked" : "close-not-cooked")
    }

    private func submit() async -> Bool {
        guard let cooked else { return false }
        var payload: [String: JSONValue] = [
            "runId": .string(run.id), "outcome": .string(cooked ? "cooked" : "not_cooked"),
            "expectedOrderVersion": .int(detail.order.version), "expectedRunVersion": .int(run.version),
        ]
        if effect.needsDisposition(cooked: cooked) { payload["disposition"] = .string(disposition) }
        let ok = await runner.run("close-ticket") {
            try await model.command("kitchen.closeTicket", .object(payload))
        }
        // After a refusal because the ticket moved on, the next try is about the ticket as it is now.
        if ok { done() } else { await refresh() }
        return ok
    }
}

/// One preparation attempt: the frozen recipe it was promised, who worked it and the stock it moved.
struct AttemptScreen: View {
    let workspace: Workspace
    let attempt: OrderDetail.Attempt
    let orderReference: String

    var body: some View {
        List {
            FormSection {
                ValueRow(label: String(localized: "State"), value: OrderDetailScreen.kitchenWords(attempt.state))
                if let recipe = attempt.recipe, let name = recipe.name {
                    ValueRow(label: String(localized: "Recipe"), value: recipe.versionNumber.map { "\(name) · " + String(localized: "version \($0)") } ?? name)
                } else {
                    ValueRow(label: String(localized: "Recipe"), value: String(localized: "None · stock not tracked"), tone: .warning)
                }
                if let reason = attempt.remakeReason { ValueRow(label: String(localized: "Remake reason"), value: KitchenWords.remakeReason(reason)) }
                if let reason = attempt.canceledReason { ValueRow(label: String(localized: "Stopped because"), value: KitchenWords.stopReason(reason)) }
                if let record = attempt.dispositionRecord {
                    ValueRow(label: String(localized: "Prepared food"), value: DispositionPicker.name(record.classification))
                }
            }
            FormSection {
                ForEach(attempt.tasks) { task in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(task.stationLabel) · \(OrderDetailScreen.kitchenWords(task.state))").font(.headline)
                        if let at = task.startedAt {
                            Text("Started \(Format.time(at, timeZone: workspace.timeZone)) by \(task.startedBy ?? "—")").font(.subheadline).foregroundStyle(Color.quiet)
                        }
                        if let at = task.readyAt {
                            Text("Ready \(Format.time(at, timeZone: workspace.timeZone)) by \(task.readyBy ?? "—")").font(.subheadline).foregroundStyle(Color.quiet)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            } header: {
                Text("Stations")
            } footer: {
                ZoneNote(timeZone: workspace.timeZone)
            }
            if !attempt.reservations.isEmpty {
                FormSection("Reserved stock") {
                    ForEach(Array(attempt.reservations.enumerated()), id: \.offset) { _, reservation in
                        ValueRow(label: reservation.ingredient,
                                 value: "\(Quantity.display(reservation.initialQuantity, unit: reservation.baseUnit)) · \(Format.reservation(reservation.state))")
                    }
                }
            }
            FormSection {
                if attempt.movements.isEmpty {
                    Text("No stock has moved for this portion.").foregroundStyle(Color.quiet)
                }
                ForEach(attempt.movements) { movement in
                    RowLink(allowed: workspace.can("inventory.view")) {
                        IngredientDetailScreen(workspace: workspace, ingredientId: movement.ingredientId, name: movement.ingredient)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(movement.ingredient) \(Quantity.signed(movement.quantity, unit: movement.baseUnit))").monospacedDigit()
                            Text("\(Format.movement(movement.kind)) · \(movement.actor.map(Format.actor) ?? "—") · \(Format.time(movement.occurredAt, timeZone: workspace.timeZone)) · on hand after \(Quantity.display(movement.onHandAfter, unit: movement.baseUnit))")
                                .font(.caption)
                                .foregroundStyle(Color.quiet)
                        }
                    }
                    .accessibilityIdentifier("attempt-movement-\(movement.ingredient)")
                }
            } header: {
                Text("Stock movements")
            }
        }
        .navigationTitle("#\(orderReference) · \(attempt.itemName)")
        .navigationBarTitleDisplayMode(.inline)
    }
}
