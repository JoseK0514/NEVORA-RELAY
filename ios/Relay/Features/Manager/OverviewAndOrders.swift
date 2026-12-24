import SwiftUI

/// What is happening right now, with every number leading to the records behind it.
struct OverviewScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<Overview>()
    @State private var setup: SetupProgress?
    let workspace: Workspace
    @Binding var tab: ManagerTab

    var body: some View {
        LoadedContent(loader: loader, retry: load) { overview in
            List {
                if live.connection != .live {
                    Section {
                        Banner(text: String(localized: "Reconnecting. These numbers may be out of date."), tone: .warning)
                            .listRowInsets(EdgeInsets())
                            .accessibilityIdentifier("connection-banner")
                    }
                }
                if overview.authority.status == "recovery" {
                    Section {
                        NavigationLink {
                            RecoveryScreen(workspace: workspace)
                        } label: {
                            Label("This location is being recovered. Review open orders and stock.", systemImage: "cross.case.fill")
                                .foregroundStyle(.red)
                        }
                    }
                }
                if let setup, !setup.complete {
                    Section {
                        NavigationLink {
                            SetupScreen(workspace: workspace)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Label("Finish setting up", systemImage: "checklist").font(.headline)
                                Text("\(setup.completedCount) of \(setup.steps.count) steps done")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityIdentifier("overview-setup")
                    }
                }
                Section {
                    drill(String(localized: "Cooking"), overview.kitchen.cooking, symbol: "flame.fill", id: "tile-cooking") { tab = .kitchen }
                    drill(String(localized: "Ready to hand off"), overview.kitchen.ready, symbol: "checkmark.circle.fill", id: "tile-ready") { tab = .kitchen }
                    drill(String(localized: "Held"), overview.kitchen.held, symbol: "pause.circle.fill", id: "tile-held") { tab = .kitchen }
                    drill(String(localized: "Waiting for a decision"), overview.kitchen.needsDecision, symbol: "pencil.circle.fill",
                          tone: overview.kitchen.needsDecision > 0 ? .warning : .neutral, id: "tile-decisions") { tab = .kitchen }
                    if workspace.can("orders.view") {
                        NavigationLink {
                            OrdersScreen(workspace: workspace, initialState: "handed_off", serviceDay: overview.serviceDay)
                        } label: {
                            ValueRow(label: String(localized: "Handed off today"), value: "\(overview.kitchen.handedOffToday)")
                        }
                        NavigationLink {
                            OrdersScreen(workspace: workspace, serviceDay: overview.serviceDay)
                        } label: {
                            ValueRow(label: String(localized: "Orders today"), value: "\(overview.kitchen.ordersToday)")
                        }
                        .accessibilityIdentifier("tile-orders-today")
                    }
                    if let oldest = overview.kitchen.oldestOpenAt {
                        HStack {
                            Text("Oldest open ticket")
                            Spacer()
                            ElapsedLabel(since: oldest)
                        }
                    }
                } header: {
                    Text("Kitchen · \(Format.serviceDay(overview.serviceDay))")
                }
                if !overview.stations.isEmpty {
                    Section("Stations") {
                        ForEach(overview.stations) { station in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(station.label).font(.headline)
                                HStack(spacing: 8) {
                                    StatusBadge(text: String(localized: "\(station.queued) waiting"), tone: .neutral, symbol: "tray.full")
                                    StatusBadge(text: String(localized: "\(station.preparing) cooking"), tone: station.preparing > 0 ? .warning : .neutral, symbol: "flame.fill")
                                }
                                if let oldest = station.oldestAt { ElapsedLabel(since: oldest) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
                if workspace.can("inventory.view") {
                    Section("Stock") {
                        drill(String(localized: "Below zero"), overview.inventory.negative, symbol: "minus.circle.fill",
                              tone: overview.inventory.negative > 0 ? .critical : .neutral, id: "tile-negative") { tab = .inventory }
                        drill(String(localized: "Running low"), overview.inventory.low, symbol: "exclamationmark.triangle.fill",
                              tone: overview.inventory.low > 0 ? .warning : .neutral, id: "tile-low") { tab = .inventory }
                        drill(String(localized: "Menu items without stock tracking"), overview.inventory.incompleteCoverage, symbol: "questionmark.circle",
                              tone: overview.inventory.incompleteCoverage > 0 ? .warning : .neutral, id: "tile-coverage") { tab = .inventory }
                    }
                }
                Section("Needs attention") {
                    if overview.exceptions.open == 0 {
                        Label("Nothing needs attention", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                    } else {
                        ForEach(overview.exceptions.latest) { item in
                            NavigationLink {
                                ExceptionsScreen(workspace: workspace)
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.summary)
                                    Text(Format.dateTime(item.createdAt, timeZone: workspace.timeZone)).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        if overview.exceptions.open > overview.exceptions.latest.count {
                            NavigationLink("See all \(overview.exceptions.open)") { ExceptionsScreen(workspace: workspace) }
                        }
                    }
                }
                Section("POS") {
                    if let integration = overview.integration {
                        NavigationLink {
                            IntegrationScreen(workspace: workspace)
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(integration.displayName)
                                    if let last = integration.lastAppliedAt {
                                        Text("Last ticket applied \(Format.dateTime(last, timeZone: workspace.timeZone))")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                IntegrationBadge(status: integration.status)
                            }
                        }
                        .disabled(!workspace.canAny(["pos.manage", "diagnostics.view"]))
                    } else {
                        Label("No POS connected", systemImage: "bolt.slash").foregroundStyle(.secondary)
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle(workspace.location.name)
        .managerToolbar()
        .task(id: live.changeCount) { await load() }
    }

    private func drill(_ label: String, _ value: Int, symbol: String, tone: Tone = .neutral, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Label(label, systemImage: symbol).foregroundStyle(tone == .neutral ? Color.primary : tone.color)
                Spacer()
                Text("\(value)").monospacedDigit().foregroundStyle(.secondary)
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary).accessibilityHidden(true)
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text("\(value)"))
        .accessibilityIdentifier(id)
    }

    private func load() async {
        await loader.load { try await model.get("/overview") }
        if workspace.canAny(["config.manage", "business.manage"]) {
            setup = try? await model.get("/setup")
        }
    }
}

struct IntegrationBadge: View {
    let status: String

    var body: some View {
        switch status {
        case "verified": StatusBadge(text: String(localized: "Verified"), tone: .good)
        case "mapped": StatusBadge(text: String(localized: "Mapped · not verified"), tone: .info, symbol: "link")
        case "connected": StatusBadge(text: String(localized: "Connected · not mapped"), tone: .info, symbol: "link")
        case "degraded": StatusBadge(text: String(localized: "Degraded"), tone: .warning)
        case "disconnected": StatusBadge(text: String(localized: "Disconnected"), tone: .critical, symbol: "bolt.slash.fill")
        default: StatusBadge(text: Format.humanize(status), tone: .neutral)
        }
    }
}

// MARK: - Orders

struct OrdersScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<OrderList>()
    let workspace: Workspace
    var initialState: String?
    var serviceDay: String?
    @State private var search = ""
    @State private var state = ""
    @State private var applied = false

    private struct Trigger: Equatable {
        let change: Int
        let search: String
        let state: String
    }

    private let states: [(String, String)] = [
        ("", String(localized: "All")), ("held", String(localized: "Held")), ("active", String(localized: "In the kitchen")),
        ("ready", String(localized: "Ready")), ("handed_off", String(localized: "Handed off")), ("canceled", String(localized: "Cancelled")),
    ]

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            List {
                Section {
                    Picker("Kitchen state", selection: $state) {
                        ForEach(states, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    .accessibilityIdentifier("orders-filter")
                    if let serviceDay {
                        ValueRow(label: String(localized: "Service day"), value: Format.serviceDay(serviceDay))
                    }
                }
                if list.orders.isEmpty {
                    Section {
                        ContentUnavailableView {
                            Label(search.isEmpty ? "No orders" : "No matching orders", systemImage: "list.bullet.rectangle")
                        } description: {
                            Text(search.isEmpty ? "Orders appear here when the POS sends them." : "Check the ticket number, table or item name.")
                        }
                    }
                } else {
                    Section {
                        ForEach(list.orders) { order in
                            NavigationLink {
                                OrderDetailScreen(workspace: workspace, orderId: order.id)
                            } label: {
                                OrderRow(order: order, timeZone: workspace.timeZone)
                            }
                            .accessibilityIdentifier("order-\(order.displayReference)")
                        }
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Orders")
        .managerToolbar()
        .searchable(text: $search, prompt: Text("Ticket, table or item"))
        .task(id: Trigger(change: live.changeCount, search: search, state: state)) {
            if !applied {
                applied = true
                if let initialState { state = initialState; return }
            }
            // Wait briefly so typing does not send a request per letter.
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await load()
        }
    }

    private func load() async {
        await loader.load {
            try await model.get("/orders", query: [
                "q": search.isEmpty ? nil : search, "state": state.isEmpty ? nil : state, "serviceDay": serviceDay, "limit": "100",
            ])
        }
    }
}

struct OrderRow: View {
    let order: OrderList.Row
    let timeZone: TimeZone

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: "#\(order.displayReference)").font(.headline).monospacedDigit()
                Text(place).font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                Text(Format.time(order.placedAt, timeZone: timeZone)).font(.subheadline).foregroundStyle(.secondary)
            }
            Text(order.summary).font(.subheadline).lineLimit(2)
            HStack(spacing: 6) {
                KitchenStateBadge(state: order.kitchenState)
                if order.runs > 1 { StatusBadge(text: String(localized: "\(order.runs) runs"), tone: .info, symbol: "arrow.triangle.2.circlepath") }
                if order.openChanges > 0 { StatusBadge(text: String(localized: "Needs decision"), tone: .warning, symbol: "pencil.circle.fill") }
                if order.commercialState != "open" { StatusBadge(text: Format.humanize(order.commercialState), tone: .neutral) }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var place: String {
        var parts = [Format.serviceType(order.serviceType)]
        if let table = order.tableRef, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup = order.pickupRef, !pickup.isEmpty { parts.append(pickup) }
        return parts.joined(separator: " · ")
    }
}

struct KitchenStateBadge: View {
    let state: String

    var body: some View {
        switch state {
        case "held": StatusBadge(text: String(localized: "Held"), tone: .neutral, symbol: "pause.circle.fill")
        case "active": StatusBadge(text: String(localized: "In the kitchen"), tone: .warning, symbol: "flame.fill")
        case "ready": StatusBadge(text: String(localized: "Ready"), tone: .good)
        case "handed_off": StatusBadge(text: String(localized: "Handed off"), tone: .info, symbol: "checkmark.seal.fill")
        case "canceled": StatusBadge(text: String(localized: "Cancelled"), tone: .critical, symbol: "xmark.circle.fill")
        default: StatusBadge(text: Format.humanize(state), tone: .neutral)
        }
    }
}

/// One order from POS ticket to handoff: every run, every portion, the stock each used and who did what.
struct OrderDetailScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<OrderDetail>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    let orderId: String

    var body: some View {
        LoadedContent(loader: loader, retry: load) { detail in
            List {
                Section {
                    HStack {
                        KitchenStateBadge(state: detail.order.kitchenState)
                        if detail.order.recoveryRequired { StatusBadge(text: String(localized: "Needs recovery review"), tone: .critical) }
                    }
                    ValueRow(label: String(localized: "Service"), value: place(detail.order))
                    ValueRow(label: String(localized: "Placed"), value: Format.dateTime(detail.order.placedAt, timeZone: workspace.timeZone))
                    ValueRow(label: String(localized: "Sale"), value: "\(Format.humanize(detail.order.commercialState)) · \(Format.humanize(detail.order.paymentState))")
                    ValueRow(label: String(localized: "POS reference"), value: detail.order.externalOrderId)
                    ValueRow(label: String(localized: "POS revision"), value: "\(detail.order.revisionNo)")
                }
                Section("Items") {
                    ForEach(detail.lines) { line in
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(Quantity.display(line.orderedQuantity)) × \(line.name)")
                                .font(.headline)
                                .strikethrough(line.canceled)
                            if let modifiers = line.modifiers, !modifiers.isEmpty {
                                Text(modifiers.compactMap(\.name).joined(separator: ", ")).font(.subheadline)
                            }
                            if let note = line.note, !note.isEmpty {
                                Label(note, systemImage: "text.bubble").font(.subheadline)
                            }
                            if line.canceled {
                                StatusBadge(text: String(localized: "Cancelled"), tone: .critical, symbol: "xmark.circle.fill")
                            } else if line.releasedQuantity != line.orderedQuantity {
                                StatusBadge(text: String(localized: "\(Quantity.display(line.releasedQuantity)) released to the kitchen"), tone: .neutral, symbol: "pause.circle.fill")
                            }
                            if let blocked = line.blockedReason {
                                Label(blocked, systemImage: "exclamationmark.triangle.fill").font(.subheadline).foregroundStyle(.orange)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                ForEach(detail.runs) { run in
                    Section {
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
                        if let reason = run.reason { Text("Reason: \(reason)") }
                    }
                }
                if !detail.changes.isEmpty {
                    Section("Changes after cooking started") {
                        ForEach(detail.changes) { change in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(change.summary)
                                if change.decisions.isEmpty {
                                    StatusBadge(text: String(localized: "Waiting for a decision"), tone: .warning, symbol: "pencil.circle.fill")
                                }
                                ForEach(Array(change.decisions.enumerated()), id: \.offset) { _, decision in
                                    Text("\(DecisionSheet.title(decision.decision)) · \(decision.actor ?? "—") · \(decision.reason)")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                if !detail.handoffs.isEmpty {
                    Section("Handoffs") {
                        ForEach(detail.handoffs) { handoff in
                            Label("Run \(handoff.generation) · \(Format.time(handoff.committedAt, timeZone: workspace.timeZone)) · \(handoff.actor ?? "—")", systemImage: "checkmark.seal.fill")
                        }
                    }
                    .accessibilityIdentifier("order-handoffs")
                }
                Section("Timeline") {
                    ForEach(detail.timeline) { entry in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entry.text)
                            Text([Format.time(entry.at, timeZone: workspace.timeZone), entry.actor].compactMap { $0 }.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                if workspace.can("exceptions.manage"), detail.lines.contains(where: { $0.blockedReason != nil }) {
                    Section {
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
                        Text("Use this after fixing the recipe or routing that blocked an item.")
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle(loader.value.map { "#\($0.order.displayReference)" } ?? String(localized: "Order"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    private func place(_ order: OrderDetail.Header) -> String {
        var parts = [Format.serviceType(order.serviceType)]
        if let table = order.tableRef, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup = order.pickupRef, !pickup.isEmpty { parts.append(pickup) }
        return parts.joined(separator: " · ")
    }

    private func runTitle(_ run: OrderDetail.Run) -> String {
        let kind = run.kind == "original" ? String(localized: "Original run") : String(localized: "Replacement run")
        return "\(kind) \(run.generation) · \(Format.humanize(run.state))"
    }

    private func attemptRow(_ attempt: OrderDetail.Attempt) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(attempt.itemName) · portion \(attempt.portionNo)" + (attempt.attemptNumber > 1 ? " · attempt \(attempt.attemptNumber)" : ""))
                .font(.headline)
            HStack(spacing: 6) {
                StatusBadge(text: Format.humanize(attempt.state), tone: attempt.state == "canceled" ? .critical : attempt.state == "ready" || attempt.state == "handed_off" ? .good : .neutral)
                if attempt.consumed { StatusBadge(text: String(localized: "Stock used"), tone: .info, symbol: "shippingbox.fill") }
                if !attempt.current { StatusBadge(text: String(localized: "Replaced"), tone: .neutral, symbol: "arrow.counterclockwise") }
            }
            if let disposition = attempt.dispositionRecord {
                Text("Prepared food: \(Format.humanize(disposition.classification))" + (disposition.reason.map { " · \($0)" } ?? ""))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        await loader.load { try await model.get("/orders/\(orderId)") }
    }
}

/// One preparation attempt: the frozen recipe it was promised, who worked it and the stock it moved.
struct AttemptScreen: View {
    let workspace: Workspace
    let attempt: OrderDetail.Attempt
    let orderReference: String

    var body: some View {
        List {
            Section {
                ValueRow(label: String(localized: "State"), value: Format.humanize(attempt.state))
                if let recipe = attempt.recipe, let name = recipe.name {
                    ValueRow(label: String(localized: "Recipe"), value: recipe.versionNumber.map { "\(name) · version \($0)" } ?? name)
                } else {
                    ValueRow(label: String(localized: "Recipe"), value: String(localized: "None · stock not tracked"), tone: .warning)
                }
                if let reason = attempt.remakeReason { ValueRow(label: String(localized: "Remake reason"), value: reason) }
                if let reason = attempt.canceledReason { ValueRow(label: String(localized: "Stopped because"), value: reason) }
                if let record = attempt.dispositionRecord {
                    ValueRow(label: String(localized: "Prepared food"), value: Format.humanize(record.classification))
                }
            }
            Section("Stations") {
                ForEach(attempt.tasks) { task in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(task.stationLabel) · \(Format.humanize(task.state))").font(.headline)
                        if let at = task.startedAt {
                            Text("Started \(Format.time(at, timeZone: workspace.timeZone)) by \(task.startedBy ?? "—")").font(.subheadline).foregroundStyle(.secondary)
                        }
                        if let at = task.readyAt {
                            Text("Ready \(Format.time(at, timeZone: workspace.timeZone)) by \(task.readyBy ?? "—")").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            if !attempt.reservations.isEmpty {
                Section("Reserved stock") {
                    ForEach(Array(attempt.reservations.enumerated()), id: \.offset) { _, reservation in
                        ValueRow(label: reservation.ingredient,
                                 value: "\(Quantity.display(reservation.initialQuantity, unit: reservation.baseUnit)) · \(Format.humanize(reservation.state))")
                    }
                }
            }
            Section {
                if attempt.movements.isEmpty {
                    Text("No stock has moved for this portion.").foregroundStyle(.secondary)
                }
                ForEach(attempt.movements) { movement in
                    NavigationLink {
                        IngredientDetailScreen(workspace: workspace, ingredientId: movement.ingredientId)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(movement.ingredient) \(Quantity.signed(movement.quantity, unit: movement.baseUnit))").monospacedDigit()
                            Text("\(Format.humanize(movement.kind)) · \(movement.actor ?? "—") · \(Format.time(movement.occurredAt, timeZone: workspace.timeZone)) · on hand after \(Quantity.display(movement.onHandAfter, unit: movement.baseUnit))")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .disabled(!workspace.can("inventory.view"))
                    .accessibilityIdentifier("attempt-movement-\(movement.ingredient)")
                }
            } header: {
                Text("Stock movements")
            } footer: {
                Text("Stock is used once, when the first station starts this portion.")
            }
        }
        .navigationTitle("#\(orderReference) · \(attempt.itemName)")
        .navigationBarTitleDisplayMode(.inline)
    }
}
