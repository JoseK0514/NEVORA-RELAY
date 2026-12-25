import SwiftUI

/// The owner's day in six numbers. Each opens the list it counts, so a number can always be
/// checked against what is behind it. There are no charts and no percentages. A problem appears as
/// a row of its own only while it exists.
struct TodayScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<Today>()
    @StateObject private var demoRunner = ActionRunner()
    @State private var setup: SetupProgress?
    let workspace: Workspace
    @Binding var tab: ManagerTab

    var body: some View {
        LoadedContent(loader: loader, retry: load) { today in
            List {
                if live.interrupted {
                    Section {
                        Banner(text: connectionText, tone: .warning)
                            .listRowInsets(EdgeInsets())
                            .accessibilityIdentifier("connection-banner")
                    }
                }
                if workspace.isDemo, workspace.canAny(["config.manage", "pos.manage"]) { DemoSection(runner: demoRunner) }
                attention(today)
                Section {
                    number(.completed, id: "today-completed", title: String(localized: "Orders completed"), value: "\(today.numbers.ordersCompleted)",
                           symbol: "checkmark.seal", quiet: today.numbers.ordersCompleted == 0)
                    number(.times, id: "today-average", title: String(localized: "Average time"), caption: String(localized: "From the kitchen to handoff"),
                           value: today.numbers.averageTicketSeconds.map { Format.duration(seconds: $0) } ?? "—",
                           symbol: "clock", quiet: today.numbers.averageTicketSeconds == nil)
                    number(.late, id: "today-late", title: String(localized: "Late orders"), caption: String(localized: "Longer than \(today.targetTicketMinutes) min"),
                           value: "\(today.numbers.lateOrders)", symbol: "exclamationmark.circle",
                           tone: today.numbers.lateOrders > 0 ? .warning : .neutral, quiet: today.numbers.lateOrders == 0)
                    number(.remakes, id: "today-remakes", title: String(localized: "Remakes"), value: "\(today.numbers.remakes)", symbol: "arrow.triangle.2.circlepath",
                           quiet: today.numbers.remakes == 0)
                    number(.low, id: "today-low", title: String(localized: "Running low"), value: "\(today.numbers.runningLow)", symbol: "shippingbox",
                           tone: today.low.contains(where: { $0.status == "negative" }) ? .critical : (today.numbers.runningLow > 0 ? .warning : .neutral),
                           quiet: today.numbers.runningLow == 0)
                    number(.waste, id: "today-wasted", title: String(localized: "Wasted"), value: "\(today.numbers.wasted)", symbol: "trash", quiet: today.numbers.wasted == 0)
                } header: {
                    Text(Format.serviceDay(today.serviceDay))
                }
                // Stock grows item by item: while some of the menu has no recipe, say how far it
                // has come and offer the next items.
                if today.coverage.total > 0, today.coverage.tracked < today.coverage.total, workspace.can("recipes.manage") {
                    Section {
                        NavigationLink {
                            BestSellersScreen(workspace: workspace)
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(Self.coverageText(today.coverage))
                                    Text(today.coverage.tracked == 0
                                        ? String(localized: "Start with your ten best sellers")
                                        : String(localized: "Add recipes for your next ten"))
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                            } icon: {
                                Image(systemName: "book")
                            }
                        }
                        .accessibilityIdentifier("today-coverage")
                    }
                }
                Section {
                    if workspace.can("orders.view") {
                        NavigationLink {
                            OrdersScreen(workspace: workspace)
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Orders")
                                    Text("Search every ticket by number, table or item").font(.footnote).foregroundStyle(.secondary)
                                }
                            } icon: {
                                Image(systemName: "list.bullet.rectangle")
                            }
                        }
                        .accessibilityIdentifier("tile-orders-today")
                    }
                    if workspace.canAny(["orders.view", "kitchen.view"]) {
                        NavigationLink {
                            OverviewScreen(workspace: workspace, tab: $tab)
                        } label: {
                            Label("Right now, station by station", systemImage: "square.grid.2x2")
                        }
                        .accessibilityIdentifier("today-right-now")
                    }
                    if workspace.can("orders.view") {
                        NavigationLink {
                            DailyReviewScreen(workspace: workspace)
                        } label: {
                            Label("Earlier days", systemImage: "calendar")
                        }
                        .accessibilityIdentifier("today-earlier")
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Today")
        .managerToolbar()
        .actionFeedback(demoRunner)
        .task(id: live.changeCount) { await load() }
    }

    static func coverageText(_ coverage: SetupProgress.Coverage) -> String {
        coverage.tracked == 1
            ? String(localized: "1 of \(coverage.total) items tracks stock")
            : String(localized: "\(coverage.tracked) of \(coverage.total) items track stock")
    }

    /// Rows that exist only while something needs the owner.
    @ViewBuilder private func attention(_ today: Today) -> some View {
        let a = today.attention
        // The demo restaurant arrives ready, and has no POS to connect.
        let unfinishedSetup = !workspace.isDemo && (setup.map { !$0.complete } ?? false)
        let posOff = a.pos == nil || a.pos?.status == "disconnected"
        let posNeedsALook = !workspace.isDemo && (posOff || a.pos?.status == "degraded")
        if a.inRecovery || unfinishedSetup || a.needsDecision > 0 || posNeedsALook || a.openExceptions > 0 {
            Section {
                if a.inRecovery {
                    NavigationLink {
                        RecoveryScreen(workspace: workspace)
                    } label: {
                        Label("This location is being recovered. Review open orders and stock.", systemImage: "cross.case.fill")
                            .foregroundStyle(Color.statusCritical)
                    }
                }
                if unfinishedSetup, let setup {
                    NavigationLink {
                        SetupScreen(workspace: workspace)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            // The kitchen comes first. Once it is live, what is left is stock.
                            Label(setup.kitchenLive ? String(localized: "The kitchen is live. Next: stock") : String(localized: "Finish setting up the kitchen"),
                                  systemImage: "checklist").font(.headline)
                            Text("\(setup.completedCount) of \(setup.steps.count) steps done")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("overview-setup")
                }
                if a.needsDecision > 0 {
                    Button {
                        tab = .kitchen
                    } label: {
                        HStack {
                            Label(a.needsDecision == 1 ? String(localized: "1 order needs a decision") : String(localized: "\(a.needsDecision) orders need a decision"),
                                  systemImage: "pencil.circle.fill")
                                .foregroundStyle(Color.statusWarning)
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
                        }
                        .frame(minHeight: 32)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(Text("Opens the kitchen"))
                    .accessibilityIdentifier("today-decisions")
                }
                if posNeedsALook {
                    NavigationLink {
                        IntegrationScreen(workspace: workspace)
                    } label: {
                        Label(posOff ? String(localized: "POS not connected") : String(localized: "The POS connection needs a look"),
                              systemImage: posOff ? "bolt.slash.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(posOff ? Color.statusCritical : Color.statusWarning)
                    }
                    .disabled(!workspace.canAny(["pos.manage", "diagnostics.view"]))
                    .accessibilityIdentifier("today-pos")
                }
                if a.openExceptions > 0, workspace.canAny(["exceptions.manage", "expedite.view", "diagnostics.view"]) {
                    NavigationLink {
                        ExceptionsScreen(workspace: workspace)
                    } label: {
                        Label(a.openExceptions == 1 ? String(localized: "1 problem to review") : String(localized: "\(a.openExceptions) problems to review"),
                              systemImage: "exclamationmark.bubble.fill")
                            .foregroundStyle(Color.statusWarning)
                    }
                    .accessibilityIdentifier("today-problems")
                }
            }
        }
    }

    /// One of the six numbers, opening the list it counts. The number is the row's value, so it is
    /// read after the name by VoiceOver and can be checked on its own.
    private func number(_ kind: TodayListScreen.Kind, id: String, title: String, caption: String? = nil, value: String, symbol: String,
                        tone: Tone = .neutral, quiet: Bool = false) -> some View {
        NavigationLink {
            TodayListScreen(workspace: workspace, kind: kind)
        } label: {
            TodayNumber(title: title, caption: caption, value: value, symbol: symbol, tone: tone, quiet: quiet)
        }
        .accessibilityValue(Text(value == "—" ? String(localized: "No orders handed off yet") : value))
        .accessibilityIdentifier(id)
    }

    private var connectionText: String {
        if let at = live.lastSyncedAt {
            let time = Format.time(at, timeZone: workspace.timeZone)
            return String(localized: "Reconnecting. These numbers were last updated at \(time).")
        }
        return String(localized: "Reconnecting. These numbers may be out of date.")
    }

    private func load() async {
        await loader.load {
            let today: Today = try await model.get("/today")
            // Before the numbers show: its row above them would push them down a moment later.
            if workspace.canAny(["config.manage", "business.manage"]) {
                setup = try? await model.get("/setup")
            }
            return today
        }
    }
}

/// One of the six numbers: what it is, an optional line saying how it is measured, and the number.
/// A zero steps back so the numbers that need reading stand out; colour is never the only signal,
/// because the number itself says it.
private struct TodayNumber: View {
    let title: String
    var caption: String?
    let value: String
    let symbol: String
    var tone: Tone = .neutral
    var quiet = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) {
                    name
                    number
                }
            } else {
                HStack(alignment: .center, spacing: 12) {
                    name
                    Spacer(minLength: 12)
                    number
                }
            }
        }
        .frame(minHeight: 44)
        // The number is announced as the row's value, set where the row is made.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(caption.map { "\(title), \($0)" } ?? title))
    }

    private var name: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let caption {
                    Text(caption).font(.footnote).foregroundStyle(.secondary)
                }
            }
        } icon: {
            Image(systemName: symbol).foregroundStyle(tone == .neutral ? Color.accentColor : tone.textColor)
        }
    }

    private var number: some View {
        Text(value)
            .font(.title3.weight(quiet ? .regular : .semibold))
            .monospacedDigit()
            .foregroundStyle(quiet ? Color.secondary : tone.textColor)
    }
}

/// The list behind one of Today's numbers. It loads the same answer as Today, so the list and the
/// number it was opened from cannot disagree, and it keeps itself current while open.
struct TodayListScreen: View {
    enum Kind { case completed, times, late, remakes, low, waste }

    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<Today>()
    let workspace: Workspace
    let kind: Kind

    var body: some View {
        LoadedContent(loader: loader, retry: load) { today in
            List {
                switch kind {
                case .completed: completed(today)
                case .times: tickets(today.tickets, today, lateOnly: false)
                case .late: tickets(today.tickets.filter(\.late).sorted { $0.seconds > $1.seconds }, today, lateOnly: true)
                case .remakes: remakes(today)
                case .low: low(today)
                case .waste: waste(today)
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .managerToolbar()
        .task(id: live.changeCount) { await load() }
    }

    private var title: String {
        switch kind {
        case .completed: return String(localized: "Orders completed")
        case .times: return String(localized: "Time per order")
        case .late: return String(localized: "Late orders")
        case .remakes: return String(localized: "Remakes today")
        case .low: return String(localized: "Running low")
        case .waste: return String(localized: "Wasted today")
        }
    }

    // MARK: Orders completed

    /// One row per order handed off today. An order that was also sent a replacement is one order,
    /// so the rows always add up to the number on Today.
    @ViewBuilder private func completed(_ today: Today) -> some View {
        let rows = Self.completedOrders(today.tickets)
        if rows.isEmpty {
            Section {
                ContentUnavailableView("No orders completed yet", systemImage: "checkmark.seal",
                                       description: Text("An order appears here when it is handed off at the pass."))
            }
        } else {
            Section {
                ForEach(rows) { ticket in
                    NavigationLink {
                        OrderDetailScreen(workspace: workspace, orderId: ticket.orderId)
                    } label: {
                        ticketRow(ticket)
                    }
                    .accessibilityIdentifier("completed-\(ticket.displayReference)")
                }
            } footer: {
                Text("Orders handed off since the service day began. The time is from reaching the kitchen until handoff.")
            }
        }
    }

    /// The first handoff of each order, most recent first.
    static func completedOrders(_ tickets: [Today.Ticket]) -> [Today.Ticket] {
        var seen = Set<String>()
        return tickets
            .filter { $0.handedOffAt != nil }
            .sorted { ($0.handedOffAt ?? .distantPast) < ($1.handedOffAt ?? .distantPast) }
            .filter { seen.insert($0.orderId).inserted }
            .reversed()
    }

    // MARK: Time per order, and the late ones

    @ViewBuilder private func tickets(_ rows: [Today.Ticket], _ today: Today, lateOnly: Bool) -> some View {
        if rows.isEmpty {
            Section {
                ContentUnavailableView {
                    Label(lateOnly ? "No late orders" : "No orders yet", systemImage: lateOnly ? "checkmark.circle" : "clock")
                } description: {
                    Text(lateOnly ? "Every order today has been inside \(today.targetTicketMinutes) min." : "An order appears here when it reaches the kitchen.")
                }
            }
        } else {
            Section {
                ForEach(rows) { ticket in
                    NavigationLink {
                        OrderDetailScreen(workspace: workspace, orderId: ticket.orderId)
                    } label: {
                        ticketRow(ticket)
                    }
                    .accessibilityIdentifier("time-\(ticket.displayReference)")
                }
            } header: {
                if !lateOnly, let seconds = today.numbers.averageTicketSeconds {
                    Text("Average \(Format.duration(seconds: seconds)) · target \(today.targetTicketMinutes) min")
                }
            } footer: {
                Text("Time runs from when the order reaches the kitchen until it is handed off. An order is late after \(today.targetTicketMinutes) min. The target is in Setup, under Restaurant settings.")
            }
        }
    }

    private func ticketRow(_ ticket: Today.Ticket) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: "#\(ticket.displayReference)").font(.headline).monospacedDigit()
                Text(place(ticket)).font(.subheadline).foregroundStyle(.secondary)
                if ticket.replacement || ticket.late {
                    SideBySide {
                        if ticket.late { StatusBadge(text: String(localized: "Late"), tone: .warning, symbol: "exclamationmark.circle.fill") }
                        if ticket.replacement { StatusBadge(text: String(localized: "Replacement"), tone: .info, symbol: "arrow.triangle.2.circlepath") }
                    }
                }
            }
            Spacer(minLength: 12)
            VStack(alignment: .trailing, spacing: 4) {
                Text(Format.duration(seconds: ticket.seconds))
                    .font(.body.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(ticket.late ? Color.statusWarning : Color.primary)
                Text(ticket.handedOffAt == nil ? String(localized: "Still in the kitchen") : Format.time(ticket.openedAt, timeZone: workspace.timeZone))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func place(_ ticket: Today.Ticket) -> String {
        var parts = [Format.serviceType(ticket.serviceType)]
        if let table = ticket.tableRef, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup = ticket.pickupRef, !pickup.isEmpty { parts.append(pickup) }
        return parts.joined(separator: " · ")
    }

    // MARK: Remakes

    @ViewBuilder private func remakes(_ today: Today) -> some View {
        if today.remakes.isEmpty {
            Section {
                ContentUnavailableView("No remakes today", systemImage: "checkmark.circle", description: Text("A remake appears here when a cook or the pass reports a mistake."))
            }
        } else {
            Section {
                ForEach(today.remakes) { remake in
                    NavigationLink {
                        OrderDetailScreen(workspace: workspace, orderId: remake.orderId)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(remake.itemName ?? String(localized: "Item")).font(.headline)
                            Text(verbatim: line([remake.reason.map(KitchenWords.remakeReason), "#\(remake.displayReference)", Format.time(remake.at, timeZone: workspace.timeZone)]))
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            } footer: {
                Text("Each remake used its ingredients a second time. The first one is under Wasted.")
            }
        }
    }

    // MARK: Running low

    @ViewBuilder private func low(_ today: Today) -> some View {
        if today.low.isEmpty {
            Section {
                if today.numbers.runningLow > 0 {
                    // The count is visible to everyone who sees Today; the stock itself is not.
                    ContentUnavailableView("No access to stock", systemImage: "lock.fill",
                                           description: Text("\(today.numbers.runningLow) ingredients are running low. Your role doesn’t include the stock list."))
                } else {
                    ContentUnavailableView("Nothing is running low", systemImage: "checkmark.circle",
                                           description: Text("An ingredient appears here when it reaches its warning level. Set one on the ingredient."))
                }
            }
        } else {
            Section {
                ForEach(today.low) { item in
                    NavigationLink {
                        IngredientDetailScreen(workspace: workspace, ingredientId: item.ingredientId)
                    } label: {
                        NameAndMore {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.name).font(.headline)
                                StockStatusBadge(status: item.status)
                            }
                        } more: {
                            VStack(alignment: .trailing, spacing: 4) {
                                // Available is what the server compares with the warning level.
                                Text("\(Quantity.display(item.available, unit: item.baseUnit)) available").font(.body.weight(.semibold)).monospacedDigit()
                                if let level = item.lowStockThreshold {
                                    Text("Warning at \(Quantity.display(level, unit: item.baseUnit))").font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .accessibilityIdentifier("low-\(item.name)")
                }
            }
        }
    }

    // MARK: Wasted

    @ViewBuilder private func waste(_ today: Today) -> some View {
        if today.waste.isEmpty {
            Section {
                ContentUnavailableView("Nothing wasted today", systemImage: "checkmark.circle",
                                       description: Text("Food reported as dropped or made wrong appears here, and so does stock recorded as waste."))
            }
        } else {
            Section {
                ForEach(today.waste) { item in
                    wasteRow(item)
                }
            } footer: {
                Text("A dropped or wrongly made item is listed as the item. Stock thrown away before it was used is listed as the ingredient.")
            }
        }
    }

    @ViewBuilder private func wasteRow(_ item: Today.WasteItem) -> some View {
        let label = VStack(alignment: .leading, spacing: 4) {
            NameAndMore {
                Text(item.name ?? String(localized: "Item")).font(.headline)
            } more: {
                Text(Quantity.display(item.quantity, unit: item.unit)).monospacedDigit().foregroundStyle(.secondary)
            }
            Text(verbatim: line([item.kind == "prepared" ? item.reason.map(KitchenWords.remakeReason) : item.reason, item.displayReference.map { "#\($0)" }, item.by, Format.time(item.at, timeZone: workspace.timeZone)]))
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        if let orderId = item.orderId, workspace.can("orders.view") {
            NavigationLink {
                OrderDetailScreen(workspace: workspace, orderId: orderId)
            } label: {
                label
            }
        } else if let ingredientId = item.ingredientId, workspace.can("inventory.view") {
            NavigationLink {
                IngredientDetailScreen(workspace: workspace, ingredientId: ingredientId)
            } label: {
                label
            }
        } else {
            label
        }
    }

    private func line(_ parts: [String?]) -> String {
        parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func load() async {
        await loader.load { try await model.get("/today") }
    }
}
