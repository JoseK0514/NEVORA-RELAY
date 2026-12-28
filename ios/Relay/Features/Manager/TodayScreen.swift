import SwiftUI

/// Publish setup with the numbers. The first render of a new restaurant needs both
/// to show the setup link instead of a disconnected POS warning.
private struct TodaySnapshot {
    let today: Today
    let setup: SetupProgress?
}

/// Today and its lists must both refresh when a ticket ages past the target, even with
/// a quiet event stream. Never change a count locally: get the numbers and rows together.
private struct TodayContent<Content: View>: View {
    @Environment(\.scenePhase) private var phase
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @ObservedObject var loader: Loader<TodaySnapshot>
    @State private var nextCheck: ContinuousClock.Instant?
    let includeSetup: Bool
    @ViewBuilder let content: (Today, SetupProgress?) -> Content

    var body: some View {
        LoadedContent(loader: loader, retry: load) { snapshot in
            content(snapshot.today, snapshot.setup).refreshable { await load() }
        }
        .task(id: phase == .active ? live.changeCount : nil) {
            guard phase == .active else { return }
            await load()
        }
        .task(id: phase == .active ? nextCheck : nil) {
            guard phase == .active, let nextCheck else { return }
            do { try await Task.sleep(until: nextCheck, clock: .continuous) } catch { return }
            guard !Task.isCancelled, !loader.loading else { return }
            await load()
        }
    }

    private func load() async {
        await loader.load {
            let today: Today = try await model.get("/today")
            var setup = loader.value?.setup
            if includeSetup { setup = try? await model.get("/setup") }
            try Task.checkCancellation()
            return TodaySnapshot(today: today, setup: setup)
        }
        guard !Task.isCancelled else { return }
        guard let today = loader.value?.today,
              let delay = Today.nextLateCheck(in: today.tickets, targetMinutes: today.targetTicketMinutes) else {
            nextCheck = nil
            return
        }
        nextCheck = ContinuousClock.now + (loader.stale ? .seconds(15) : delay)
    }
}

/// The owner's day in six numbers. Each opens the list it counts, so a number can always be
/// checked against what is behind it. There are no charts and no percentages. Above them, one
/// sentence says what needs someone first, or that nothing does.
struct TodayScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    // The numbers and their lists read the same response. Keep it visible during
    // navigation while the destination refreshes, including the late-ticket timer.
    @StateObject private var loader = Loader<TodaySnapshot>("/today")
    @StateObject private var demoRunner = ActionRunner()
    let workspace: Workspace
    @State private var atEnd = false
    @State private var resumeAtEnd = false

    var body: some View {
        TodayContent(loader: loader, includeSetup: workspace.canAny(["config.manage", "business.manage"])) { today, setup in
            ScrollViewReader { reader in
                todayList(today, setup: setup)
                    .contentMargins(.bottom, 0, for: .scrollContent)
                    .safeAreaPadding(.bottom, 16)
                    .onScrollGeometryChange(for: Bool.self) { geometry in
                        let end = geometry.contentSize.height + geometry.contentInsets.bottom - geometry.containerSize.height
                        return geometry.contentOffset.y > -geometry.contentInsets.top + 1 && geometry.contentOffset.y >= end - 1
                    } action: { _, pinned in atEnd = pinned }
                    .onDisappear { resumeAtEnd = atEnd }
                    .onAppear {
                        // List briefly estimates offscreen sections again on return. Keep the
                        // final section anchored only if the user actually reached the end.
                        if resumeAtEnd { reader.scrollTo(workspace.can("orders.view") ? "today-earlier" : "today-right-now", anchor: .bottom) }
                    }
            }
        }
        .navigationTitle("Today")
        .actionFeedback(demoRunner)
    }

    private func todayList(_ today: Today, setup: SetupProgress?) -> some View {
        List {
            if live.interrupted {
                FormSection {
                    Banner(text: connectionText, tone: .warning)
                        .listRowInsets(EdgeInsets())
                        .accessibilityIdentifier("connection-banner")
                }
            }
            attention(today, setup: setup)
            if workspace.isDemo, workspace.canAny(["config.manage", "pos.manage"]) { DemoSection(runner: demoRunner) }
            FormSection {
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
                Text(dayAndPlace(today.serviceDay))
            }
            oldTickets(today)
            // Stock grows item by item: while some of the menu has no recipe, say how far it
            // has come and offer the next items.
            if today.coverage.total > 0, today.coverage.tracked < today.coverage.total, workspace.can("recipes.manage") {
                FormSection {
                    NavigationLink {
                        BestSellersScreen(workspace: workspace)
                    } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Self.coverageText(today.coverage))
                                Text(today.coverage.tracked == 0
                                    ? String(localized: "Start with your ten best sellers")
                                    : Self.recipesLeft(today.coverage.total - today.coverage.tracked))
                                    .font(.footnote)
                                    .foregroundStyle(Color.quiet)
                            }
                        } icon: {
                            Image(systemName: "book")
                        }
                    }
                    .accessibilityIdentifier("today-coverage")
                }
            }
            FormSection {
                if workspace.can("orders.view") {
                    NavigationLink {
                        OrdersScreen(workspace: workspace)
                    } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Orders")
                                Text("Search every ticket by number, table or item").font(.footnote).foregroundStyle(Color.quiet)
                            }
                        } icon: {
                            Image(systemName: "list.bullet.rectangle")
                        }
                    }
                    .accessibilityIdentifier("tile-orders-today")
                }
                if workspace.canAny(["orders.view", "kitchen.view"]) {
                    NavigationLink(value: TodayRoute.stations) {
                        Label("Right now, station by station", systemImage: "square.grid.2x2")
                    }
                    .id("today-right-now")
                    .accessibilityIdentifier("today-right-now")
                }
                if workspace.can("orders.view") {
                    NavigationLink {
                        DailyReviewScreen(workspace: workspace)
                    } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Earlier days")
                                Text("Yesterday and before, one day at a time").font(.footnote).foregroundStyle(Color.quiet)
                            }
                        } icon: {
                            Image(systemName: "calendar")
                        }
                    }
                    .id("today-earlier")
                    .accessibilityIdentifier("today-earlier")
                }
            }
        }
    }

    static func coverageText(_ coverage: SetupProgress.Coverage) -> String {
        coverage.tracked == 1
            ? String(localized: "1 of \(coverage.total) items tracks stock")
            : String(localized: "\(coverage.tracked) of \(coverage.total) items track stock")
    }

    /// What to do next about recipes: ten at a time, and the number itself once it is small.
    static func recipesLeft(_ count: Int) -> String {
        if count > 10 { return String(localized: "Add recipes for your next ten") }
        return count == 1 ? String(localized: "1 item has no recipe yet") : String(localized: "\(count) items have no recipe yet")
    }

    /// The sentence at the top of Today: the most urgent thing, opening where it is handled, or that
    /// there is nothing. Whatever else needs someone follows as a row of its own.
    @ViewBuilder private func attention(_ today: Today, setup: SetupProgress?) -> some View {
        // The demo restaurant arrives ready, and has no POS to connect.
        let unfinished = workspace.isDemo ? nil : setup.flatMap { $0.complete ? nil : $0 }
        let settingUp = unfinished.map { !$0.kitchenLive } ?? false
        let all = TodayAttention.list(today.attention, hasPOS: !workspace.isDemo,
                                      seesProblems: workspace.canAny(["exceptions.manage", "expedite.view", "diagnostics.view"]))
        // While the kitchen is being set up, connecting the POS is one of its steps and not an alarm.
        let first = all.first { !(settingUp && $0.kind == .posOff) }
        FormSection {
            if let first {
                attentionRow(first, id: "today-attention", leads: true)
            } else if !settingUp {
                Label {
                    Text(TodayAttention.calm)
                } icon: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.statusGood)
                }
                .frame(minHeight: 32)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("today-attention")
            }
            if let unfinished {
                NavigationLink {
                    SetupScreen(workspace: workspace)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        // The kitchen comes first. Once it is live, what is left is stock.
                        Label(unfinished.kitchenLive ? String(localized: "The kitchen is live. Next: stock") : String(localized: "Finish setting up the kitchen"),
                              systemImage: "checklist").font(.headline)
                        Text("\(unfinished.completedCount) of \(unfinished.steps.count) steps done")
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                    }
                }
                .accessibilityIdentifier("overview-setup")
            }
            ForEach(all.filter { $0 != first }) { item in
                attentionRow(item, id: Self.rowId(item.kind), leads: false)
            }
        }
    }

    private static func rowId(_ kind: TodayAttention.Kind) -> String {
        switch kind {
        case .recovery: return "today-recovery"
        case .late: return "today-late-now"
        case .oldTickets: return "today-old-tickets"
        case .decisions: return "today-decisions"
        case .posOff, .posDegraded: return "today-pos"
        case .problems: return "today-problems"
        }
    }

    /// Opens where the thing is handled. Someone who may not go there still reads the sentence.
    @ViewBuilder private func attentionRow(_ item: TodayAttention, id: String, leads: Bool) -> some View {
        let words = attentionLabel(item, leads: leads)
        Group {
            switch item.kind {
            case .recovery:
                NavigationLink { RecoveryScreen(workspace: workspace) } label: { words }
            case .late:
                NavigationLink { TodayListScreen(loader: loader, workspace: workspace, kind: .late) } label: { words }
            case .oldTickets:
                NavigationLink { TodayListScreen(loader: loader, workspace: workspace, kind: .old) } label: { words }
            case .decisions:
                if workspace.canAny(["kitchen.view", "expedite.view", "kitchen.work"]) {
                    NavigationLink(value: TodayRoute.kitchen) { words }
                        .accessibilityHint(Text("Opens the kitchen"))
                } else {
                    words
                }
            case .posOff, .posDegraded:
                if workspace.canAny(["pos.manage", "diagnostics.view"]) {
                    NavigationLink { IntegrationScreen(workspace: workspace) } label: { words }
                } else {
                    words
                }
            case .problems:
                NavigationLink { ExceptionsScreen(workspace: workspace) } label: { words }
            }
        }
        .accessibilityIdentifier(id)
    }

    private func attentionLabel(_ item: TodayAttention, leads: Bool) -> some View {
        let symbol: String
        let tone: Tone
        switch item.kind {
        case .recovery: (symbol, tone) = ("cross.case.fill", .critical)
        case .late: (symbol, tone) = ("clock.badge.exclamationmark", .warning)
        case .oldTickets: (symbol, tone) = ("tray.full.fill", .warning)
        case .decisions: (symbol, tone) = ("pencil.circle.fill", .warning)
        case .posOff: (symbol, tone) = ("bolt.slash.fill", .critical)
        case .posDegraded: (symbol, tone) = ("exclamationmark.triangle.fill", .warning)
        case .problems: (symbol, tone) = ("exclamationmark.bubble.fill", .warning)
        }
        return Label(item.text, systemImage: symbol)
            .font(leads ? .headline : .body)
            .foregroundStyle(tone.textColor)
    }

    /// Tickets nobody finished on an earlier day. They are kept apart from today's, and out of its
    /// numbers, until someone says what happened to them.
    @ViewBuilder private func oldTickets(_ today: Today) -> some View {
        let old = today.oldTickets ?? []
        if !old.isEmpty {
            FormSection {
                ForEach(old.prefix(3)) { OldTicketRow(ticket: $0, workspace: workspace) }
                if old.count > 3 {
                    NavigationLink {
                        TodayListScreen(loader: loader, workspace: workspace, kind: .old)
                    } label: {
                        Text("Show all \(old.count)")
                    }
                    .accessibilityIdentifier("old-tickets-all")
                }
            } header: {
                Text("Still open from an earlier day")
            } footer: {
                Text("Not part of today’s numbers. Open one to close it.")
            }
        }
    }

    /// One of the six numbers, opening the list it counts. The number is the row's value, so it is
    /// read after the name by VoiceOver and can be checked on its own.
    private func number(_ kind: TodayListScreen.Kind, id: String, title: String, caption: String? = nil, value: String, symbol: String,
                        tone: Tone = .neutral, quiet: Bool = false) -> some View {
        NavigationLink {
            TodayListScreen(loader: loader, workspace: workspace, kind: kind)
        } label: {
            TodayNumber(title: title, caption: caption, value: value, symbol: symbol, tone: tone, quiet: quiet)
        }
        .accessibilityValue(Text(value == "—" ? String(localized: "No orders handed off yet") : value))
        .accessibilityIdentifier(id)
    }

    /// With more than one location, the day also says which one this is.
    private func dayAndPlace(_ day: String) -> String {
        let places = (model.session?.businesses ?? []).flatMap(\.locations).count
        return places > 1 ? "\(workspace.location.name) · \(Format.serviceDay(day))" : Format.serviceDay(day)
    }

    private var connectionText: String {
        if let at = live.lastSyncedAt {
            let time = Format.time(at, timeZone: workspace.timeZone)
            return String(localized: "Reconnecting. These numbers were last updated at \(time).")
        }
        return String(localized: "Reconnecting. These numbers may be out of date.")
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
                    Text(caption).font(.footnote).foregroundStyle(Color.quiet)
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
            .foregroundStyle(quiet ? Color.quiet : tone.textColor)
    }
}

/// A ticket still open from an earlier day, opening its order, where it can be closed.
private struct OldTicketRow: View {
    let ticket: Today.OldTicket
    let workspace: Workspace

    var body: some View {
        RowLink(allowed: workspace.can("orders.view")) {
            OrderDetailScreen(workspace: workspace, orderId: ticket.orderId, reference: ticket.displayReference)
        } label: {
            NameAndMore {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: "#\(ticket.displayReference)").font(.headline).monospacedDigit()
                    Text(TodayListScreen.place(ticket.serviceType, table: ticket.tableRef, pickup: ticket.pickupRef)).font(.subheadline).foregroundStyle(Color.quiet)
                }
            } more: {
                Text(Format.dayAwareTime(ticket.openedAt, timeZone: workspace.timeZone)).font(.subheadline).foregroundStyle(Color.quiet)
            }
            .accessibilityElement(children: .combine)
        }
        .accessibilityIdentifier("old-\(ticket.displayReference)")
    }
}

/// The list behind one of Today's numbers. It loads the same answer as Today, so the list and the
/// number it was opened from cannot disagree, and it keeps itself current while open.
struct TodayListScreen: View {
    enum Kind { case completed, times, late, old, remakes, low, waste }

    fileprivate let loader: Loader<TodaySnapshot>
    let workspace: Workspace
    let kind: Kind

    var body: some View {
        TodayContent(loader: loader, includeSetup: false) { today, _ in
            List {
                switch kind {
                case .completed: completed(today)
                case .times: tickets(today.tickets, today, lateOnly: false)
                case .late: tickets(Self.lateOrders(today.tickets), today, lateOnly: true)
                case .old: old(today)
                case .remakes: remakes(today)
                case .low: low(today)
                case .waste: waste(today)
                }
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var title: String {
        switch kind {
        case .completed: return String(localized: "Orders completed")
        case .times: return String(localized: "Time per order")
        case .late: return String(localized: "Late orders")
        case .old: return String(localized: "From an earlier day")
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
            FormSection {
                ContentUnavailableView("No orders completed yet", systemImage: "checkmark.seal",
                                       description: Text("An order appears here when it is handed off at the pass.").foregroundStyle(Color.quiet))
            }
        } else {
            FormSection {
                ForEach(rows) { ticket in
                    NavigationLink {
                        OrderDetailScreen(workspace: workspace, orderId: ticket.orderId, reference: ticket.displayReference)
                    } label: {
                        ticketRow(ticket)
                    }
                    .accessibilityIdentifier("completed-\(ticket.displayReference)")
                }
            } header: {
                ZoneNote(timeZone: workspace.timeZone)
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

    /// The ones still in the kitchen first, because something can still be done about them.
    static func lateOrders(_ tickets: [Today.Ticket]) -> [Today.Ticket] {
        tickets.filter(\.late).sorted {
            let open = ($0.handedOffAt == nil, $1.handedOffAt == nil)
            return open.0 == open.1 ? ($0.seconds ?? 0) > ($1.seconds ?? 0) : open.0
        }
    }

    @ViewBuilder private func tickets(_ rows: [Today.Ticket], _ today: Today, lateOnly: Bool) -> some View {
        if rows.isEmpty {
            FormSection {
                ContentUnavailableView {
                    Label(lateOnly ? "No late orders" : "No orders yet", systemImage: lateOnly ? "checkmark.circle" : "clock")
                } description: {
                    Text(lateOnly ? "Every order today has been inside \(today.targetTicketMinutes) min." : "An order appears here when it reaches the kitchen.").foregroundStyle(Color.quiet)
                }
            }
        } else {
            FormSection {
                ForEach(rows) { ticket in
                    NavigationLink {
                        OrderDetailScreen(workspace: workspace, orderId: ticket.orderId, reference: ticket.displayReference)
                    } label: {
                        ticketRow(ticket)
                    }
                    .accessibilityIdentifier("time-\(ticket.displayReference)")
                }
            } header: {
                VStack(alignment: .leading, spacing: 2) {
                    if !lateOnly, let seconds = today.numbers.averageTicketSeconds {
                        Text("Average \(Format.duration(seconds: seconds)) · target \(today.targetTicketMinutes) min")
                    }
                    ZoneNote(timeZone: workspace.timeZone)
                }
            } footer: {
                Text("Time runs from when the order reaches the kitchen until it is handed off. An order is late after \(today.targetTicketMinutes) min. The target is in Setup, under Restaurant settings.")
            }
        }
    }

    /// The number and how long it took are read together, then where it is, then what is special about
    /// it on a line of its own: a status squeezed beside the times breaks in the middle of a word.
    private func ticketRow(_ ticket: Today.Ticket) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            NameAndMore {
                Text(verbatim: "#\(ticket.displayReference)").font(.headline).monospacedDigit()
            } more: {
                // A ticket a manager closed has no time: nobody knows when it left the kitchen.
                Text(ticket.seconds.map { Format.duration(seconds: $0) } ?? "—")
                    .font(.body.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(ticket.late ? Color.statusWarning : Color.primary)
                    .accessibilityLabel(Text(ticket.seconds.map { Format.duration(seconds: $0) } ?? String(localized: "No time")))
            }
            NameAndMore {
                Text(place(ticket)).font(.subheadline).foregroundStyle(Color.quiet)
            } more: {
                Text(ticket.handedOffAt == nil ? String(localized: "Still in the kitchen") : Format.time(ticket.openedAt, timeZone: workspace.timeZone))
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
            }
            if ticket.replacement || ticket.late || ticket.closedByManager == true {
                SideBySide {
                    if ticket.closedByManager == true { StatusBadge(text: String(localized: "Closed by a manager"), tone: .neutral, symbol: "checkmark.seal") }
                    if ticket.late { StatusBadge(text: String(localized: "Late"), tone: .warning, symbol: "exclamationmark.circle.fill") }
                    if ticket.replacement { StatusBadge(text: String(localized: "Replacement"), tone: .info, symbol: "arrow.triangle.2.circlepath") }
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func place(_ ticket: Today.Ticket) -> String {
        Self.place(ticket.serviceType, table: ticket.tableRef, pickup: ticket.pickupRef)
    }

    static func place(_ serviceType: String, table: String?, pickup: String?) -> String {
        var parts = [Format.serviceType(serviceType)]
        if let table, !table.isEmpty { parts.append(String(localized: "Table \(table)")) }
        if let pickup, !pickup.isEmpty { parts.append(pickup) }
        return parts.joined(separator: " · ")
    }

    // MARK: Still open from an earlier day

    @ViewBuilder private func old(_ today: Today) -> some View {
        let rows = today.oldTickets ?? []
        if rows.isEmpty {
            FormSection {
                ContentUnavailableView("No old tickets", systemImage: "checkmark.circle", description: Text("Every ticket from an earlier day is finished or closed.").foregroundStyle(Color.quiet))
            }
        } else {
            FormSection {
                ForEach(rows) { OldTicketRow(ticket: $0, workspace: workspace) }
            } footer: {
                Text("Nobody finished these on the kitchen screens. Open one and choose Close ticket to say whether it was cooked.")
            }
        }
    }

    // MARK: Remakes

    @ViewBuilder private func remakes(_ today: Today) -> some View {
        if today.remakes.isEmpty {
            FormSection {
                ContentUnavailableView("No remakes today", systemImage: "checkmark.circle", description: Text("A remake appears here when a cook or the pass reports a mistake.").foregroundStyle(Color.quiet))
            }
        } else {
            FormSection {
                ForEach(today.remakes) { remake in
                    NavigationLink {
                        OrderDetailScreen(workspace: workspace, orderId: remake.orderId, reference: remake.displayReference)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(remake.itemName ?? String(localized: "Item")).font(.headline)
                            Text(verbatim: line([remake.reason.map(KitchenWords.remakeReason), "#\(remake.displayReference)", Format.time(remake.at, timeZone: workspace.timeZone)]))
                                .font(.subheadline)
                                .foregroundStyle(Color.quiet)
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
            FormSection {
                if today.numbers.runningLow > 0 {
                    // The count is visible to everyone who sees Today; the stock itself is not.
                    ContentUnavailableView("No access to stock", systemImage: "lock.fill",
                                           description: Text("\(today.numbers.runningLow) ingredients are running low. Your role doesn’t include the stock list.").foregroundStyle(Color.quiet))
                } else {
                    ContentUnavailableView("Nothing is running low", systemImage: "checkmark.circle",
                                           description: Text("An ingredient appears here when it reaches its warning level. Set one on the ingredient.").foregroundStyle(Color.quiet))
                }
            }
        } else {
            FormSection {
                ForEach(today.low) { item in
                    NavigationLink {
                        IngredientDetailScreen(workspace: workspace, ingredientId: item.ingredientId, name: item.name)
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
                                    Text("Warning at \(Quantity.display(level, unit: item.baseUnit))").font(.footnote).foregroundStyle(Color.quiet)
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
            FormSection {
                ContentUnavailableView("Nothing wasted today", systemImage: "checkmark.circle",
                                       description: Text("Food reported as dropped or made wrong appears here, and so does stock recorded as waste.").foregroundStyle(Color.quiet))
            }
        } else {
            FormSection {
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
                Text(Quantity.display(item.quantity, unit: item.unit)).monospacedDigit().foregroundStyle(Color.quiet)
            }
            Text(verbatim: line([item.kind == "prepared" ? item.reason.map(KitchenWords.remakeReason) : item.reason, item.displayReference.map { "#\($0)" }, item.by, Format.time(item.at, timeZone: workspace.timeZone)]))
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
        }
        .accessibilityElement(children: .combine)
        if let orderId = item.orderId, workspace.can("orders.view") {
            NavigationLink {
                OrderDetailScreen(workspace: workspace, orderId: orderId, reference: item.displayReference)
            } label: {
                label
            }
        } else if let ingredientId = item.ingredientId, workspace.can("inventory.view") {
            NavigationLink {
                IngredientDetailScreen(workspace: workspace, ingredientId: ingredientId, name: item.name)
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
}
