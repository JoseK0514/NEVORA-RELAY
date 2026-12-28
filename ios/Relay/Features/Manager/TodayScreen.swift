import SwiftUI

/// Publish setup and the open problems with the numbers, so no row arrives after the page has opened.
private struct TodaySnapshot {
    let today: Today
    let serviceDayOrders: Int?
    let setup: SetupProgress?
    /// Nil for someone who may not see them, and where they could not be read: then Today only counts them.
    let problems: [ExceptionList.Item]?

    /// What could not be read again stays as it was, except the problems: an old one could be solved by now.
    @MainActor static func read(_ model: AppModel, after old: TodaySnapshot?, setup: Bool, problems: Bool) async throws -> TodaySnapshot {
        // /today counts trips through the kitchen. Held and canceled orders are in the
        // searchable service-day list, whose total is already supplied by /overview.
        let readsOrders = model.workspace?.can("orders.view") == true
        async let summary: Overview? = readsOrders ? try? await model.get("/overview") : nil
        let today: Today = try await model.get("/today")
        var progress = old?.setup
        if setup { progress = (try? await model.get("/setup")) ?? progress }
        var open = old?.problems
        if problems {
            if today.attention.openExceptions == 0 {
                open = []
            } else {
                let list: ExceptionList? = try? await model.get("/exceptions", query: ["status": "open"])
                open = list?.exceptions
            }
        }
        let overview = await summary
        try Task.checkCancellation()
        let orders = overview?.serviceDay == today.serviceDay ? overview?.kitchen.ordersToday : nil
        return TodaySnapshot(today: today, serviceDayOrders: orders, setup: progress, problems: open)
    }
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
    var includeProblems = false
    var notice: String?
    /// What the page shows beside today's numbers, read again with them.
    var alongside: () async -> Void = {}
    @ViewBuilder let content: (TodaySnapshot) -> Content

    var body: some View {
        LoadedContent(loader: loader, retry: load, notice: notice) { snapshot in
            content(snapshot).refreshable { await load() }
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
            try await TodaySnapshot.read(model, after: loader.value, setup: includeSetup, problems: includeProblems)
        }
        guard !Task.isCancelled else { return }
        await alongside()
        guard !Task.isCancelled else { return }
        guard let today = loader.value?.today,
              let delay = Today.nextLateCheck(in: today.tickets, targetMinutes: today.targetTicketMinutes) else {
            nextCheck = nil
            return
        }
        nextCheck = ContinuousClock.now + (loader.stale ? .seconds(15) : delay)
    }
}

/// The owner's day: what needs someone, each thing with its button, and four numbers that open the
/// list they count. The arrows beside the date show an earlier day in the same place.
struct TodayScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    // The numbers and their lists read the same response. Keep it visible during
    // navigation while the destination refreshes, including the late-ticket timer.
    @StateObject private var loader = Loader<TodaySnapshot>("/today")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    let openKitchen: () -> Void
    @State private var step: ProblemStep?
    /// The earlier day asked for last, and the one that has arrived. Nil is today.
    @State private var wantedDay: String?
    @State private var review: DailyReview?
    @State private var atEnd = false
    @State private var resumeAtEnd = false
    @State private var showingAllNeeds = false

    var body: some View {
        TodayContent(loader: loader, includeSetup: workspace.canAny(["config.manage", "business.manage"]), includeProblems: workspace.seesProblems,
                     notice: live.interrupted ? connectionText : nil, alongside: readDayAgain) { snapshot in
            ScrollViewReader { reader in
                page(snapshot)
                    .contentMargins(.bottom, 0, for: .scrollContent)
                    .safeAreaPadding(.bottom, 16)
                    .onScrollGeometryChange(for: Bool.self) { geometry in
                        let end = geometry.contentSize.height + geometry.contentInsets.bottom - geometry.containerSize.height
                        return geometry.contentOffset.y > -geometry.contentInsets.top + 1 && geometry.contentOffset.y >= end - 1
                    } action: { _, pinned in atEnd = pinned }
                    .onDisappear { resumeAtEnd = atEnd }
                    .onAppear {
                        // List briefly estimates offscreen sections again on return. Keep the
                        // final row anchored only if the user actually reached the end.
                        if resumeAtEnd, review == nil { reader.scrollTo(workspace.can("orders.view") ? "today-report" : "today-remakes", anchor: .bottom) }
                    }
            }
        }
        .navigationTitle(wantedDay == nil ? Text("Today") : Text("Earlier day"))
        .toolbar {
            if wantedDay != nil {
                ToolbarItem(placement: .primaryAction) {
                    Button("Today") { backToToday() }.accessibilityIdentifier("day-today")
                }
            }
        }
        .sheet(item: $step) { step in
            ProblemStepSheet(step: step) { words in
                runner.confirm(words)
                Task { await reload() }
            }
        }
        .actionFeedback(runner)
    }

    private func page(_ snapshot: TodaySnapshot) -> some View {
        List {
            dayRow(snapshot.today)
            if let review {
                DailyReviewSections(review: review, workspace: workspace)
                    // Another day is on its way: these are not the numbers of the date above.
                    .opacity(wantedDay == review.serviceDay ? 1 : 0.4)
                    .disabled(wantedDay != review.serviceDay)
            } else {
                Group { thisDay(snapshot) }
                    .opacity(wantedDay == nil ? 1 : 0.4)
                    .disabled(wantedDay != nil)
            }
        }
    }

    // MARK: The day

    private func dayRow(_ today: Today) -> some View {
        let shown = wantedDay ?? today.serviceDay
        return FormSection {
            HStack(spacing: 8) {
                if workspace.can("orders.view") {
                    dayButton(String(localized: "Previous day"), symbol: "chevron.left", id: "day-previous") { move(from: shown, by: -1, today: today.serviceDay) }
                }
                VStack(spacing: 2) {
                    Text(Format.serviceDay(shown)).font(.headline).multilineTextAlignment(.center)
                    if severalLocations { Text(workspace.location.name).font(.footnote).foregroundStyle(Color.quiet) }
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("review-day")
                if workspace.can("orders.view") {
                    dayButton(String(localized: "Next day"), symbol: "chevron.right", id: "day-next") { move(from: shown, by: 1, today: today.serviceDay) }
                        .disabled(wantedDay == nil)
                }
            }
        }
    }

    private func dayButton(_ name: String, symbol: String, id: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.body.weight(.semibold)).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        // Two buttons in one row: each takes only its own tap.
        .buttonStyle(.borderless)
        .accessibilityLabel(Text(name))
        .accessibilityIdentifier(id)
    }

    private var severalLocations: Bool { (model.session?.businesses ?? []).flatMap(\.locations).count > 1 }

    /// Counts on from the day asked for last, so two quick taps go two days.
    private func move(from day: String, by days: Int, today: String) {
        guard let moved = ServiceDay.moved(day, by: days) else { return }
        guard moved < today else { return backToToday() }
        wantedDay = moved
        Task {
            let answer: Result<DailyReview, Error>
            do { answer = .success(try await model.get("/daily-review", query: ["serviceDay": moved])) } catch { answer = .failure(error) }
            // Somebody has tapped on since: that day's own answer is coming.
            guard wantedDay == moved else { return }
            switch answer {
            case let .success(day):
                review = day
                announce(Format.serviceDay(day.serviceDay))
            case let .failure(error):
                wantedDay = review?.serviceDay
                runner.fail(error)
            }
        }
    }

    /// The earlier day on screen changes too, when one of its tickets is closed. If it can't be read, the one there stays.
    private func readDayAgain() async {
        guard let day = wantedDay, review?.serviceDay == day,
              let again: DailyReview = try? await model.get("/daily-review", query: ["serviceDay": day]), wantedDay == day else { return }
        review = again
    }

    private func backToToday() {
        wantedDay = nil
        review = nil
        announce(String(localized: "Today"))
    }

    // MARK: Needs you

    @ViewBuilder private func thisDay(_ snapshot: TodaySnapshot) -> some View {
        let today = snapshot.today
        needsYou(snapshot)
        if workspace.isDemo, workspace.canAny(["config.manage", "pos.manage"]) { DemoSection(runner: runner) }
        FormSection {
            ordersNumber(today, total: snapshot.serviceDayOrders)
            number(.times, id: "today-average", title: String(localized: "Average time"), caption: String(localized: "From the kitchen to handoff"),
                   value: today.numbers.averageTicketSeconds.map { Format.duration(seconds: $0) } ?? "—",
                   symbol: "clock", quiet: today.numbers.averageTicketSeconds == nil)
            number(.late, id: "today-late", title: String(localized: "Late"), caption: String(localized: "Longer than \(today.targetTicketMinutes) min"),
                   value: "\(today.numbers.lateOrders)", symbol: "exclamationmark.circle",
                   tone: today.numbers.lateOrders > 0 ? .warning : .neutral, quiet: today.numbers.lateOrders == 0)
            number(.remakes, id: "today-remakes", title: String(localized: "Remakes and waste"),
                   caption: String(localized: "\(today.numbers.remakes) remade · \(today.numbers.wasted) wasted"), value: "",
                   symbol: "arrow.triangle.2.circlepath")
                .id("today-remakes")
            if workspace.can("orders.view") {
                NavigationLink { DayReportScreen(workspace: workspace) } label: { Label("Full report", systemImage: "doc.text").frame(minHeight: 44) }
                    .id("today-report")
                    .accessibilityIdentifier("today-report")
            }
        } header: {
            Text("The day so far")
        }
    }

    /// Opens the list that can be searched, with every order of the day. Someone who may not see
    /// orders gets the ones handed off.
    @ViewBuilder private func ordersNumber(_ today: Today, total: Int?) -> some View {
        let caption = String(localized: "\(today.numbers.ordersCompleted) handed off")
        // The number is the length of the list behind it.
        let count = workspace.can("orders.view") ? total : today.numbers.ordersCompleted
        let value = count.map(String.init) ?? "—"
        let row = TodayNumber(title: String(localized: "Orders"), caption: caption, value: value, symbol: "list.bullet.rectangle", quiet: count == 0)
        Group {
            if workspace.can("orders.view") {
                NavigationLink { OrdersScreen(workspace: workspace, serviceDay: today.serviceDay) } label: { row }
            } else {
                NavigationLink { TodayListScreen(loader: loader, workspace: workspace, kind: .completed) } label: { row }
            }
        }
        .accessibilityValue(Text(value))
        .accessibilityIdentifier("today-completed")
    }

    /// Everything that needs someone, most urgent first, and what to do about it as its button.
    @ViewBuilder private func needsYou(_ snapshot: TodaySnapshot) -> some View {
        let today = snapshot.today
        // The practice kitchen arrives ready, and has no POS to connect.
        let unfinished = workspace.isDemo ? nil : snapshot.setup.flatMap { $0.complete ? nil : $0 }
        let settingUp = unfinished.map { !$0.kitchenLive } ?? false
        // While the kitchen is being set up, connecting the POS is one of its steps and not an alarm.
        let first = TodayAttention.list(today.attention, hasPOS: !workspace.isDemo, seesProblems: workspace.seesProblems && snapshot.problems == nil)
            .filter { !(settingUp && $0.kind == .posOff) }
        let problems = ExceptionList.Item.urgentFirst(snapshot.problems ?? [])
        let stock = StockNeed.from(today, problems: problems)
        let layout = NeedsYouLayout(alerts: first.count, problems: problems.count, setupFirst: settingUp,
                                    setup: unfinished != nil, stock: stock != nil, expanded: showingAllNeeds)
        FormSection {
            if layout.showsSetup, settingUp, let unfinished { setupRow(unfinished) }
            ForEach(first.prefix(layout.alertCount)) { attentionRow($0, today) }
            ForEach(problems.prefix(layout.problemCount)) { problemRow($0) }
            if layout.showsDetails {
                NavigationLink { ExceptionsScreen(workspace: workspace) } label: {
                    Text(problems.count > layout.problemCount ? String(localized: "See all \(problems.count) problems") : String(localized: "See details or close a problem"))
                }
                    .accessibilityIdentifier("today-problems")
            }
            if layout.showsStock, let stock { stockRow(stock) }
            if layout.showsSetup, !settingUp, let unfinished { setupRow(unfinished) }
            if layout.hasMore {
                Button { showingAllNeeds.toggle() } label: {
                    Label(showingAllNeeds ? String(localized: "Done") : String(localized: "See all \(layout.totalRows)"),
                          systemImage: showingAllNeeds ? "chevron.up" : "chevron.down")
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("today-needs-toggle")
            }
            if first.isEmpty, problems.isEmpty, stock == nil, unfinished == nil {
                Label {
                    Text(TodayAttention.calm)
                } icon: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.statusGood)
                }
                .frame(minHeight: 44)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("today-calm")
            }
        } header: {
            Text("Needs you")
        }
    }

    private func setupRow(_ setup: SetupProgress) -> some View {
        let groups = setup.kitchenLive ? SetupGroup.stock(setup) : SetupGroup.kitchen(setup)
        return NavigationLink {
            SetupScreen(workspace: workspace)
        } label: {
            // The kitchen comes first. Once it is live, what is left is stock.
            NeedWords(text: setup.kitchenLive ? String(localized: "The kitchen is live. Next: stock") : String(localized: "Finish setting up the kitchen"),
                      action: String(localized: "\(groups.filter(\.done).count) of \(groups.count) steps done"), symbol: "checklist", tone: .neutral)
        }
        .accessibilityIdentifier("overview-setup")
    }

    private func seeThem(_ count: Int) -> String { count == 1 ? String(localized: "See it") : String(localized: "See them") }

    /// Opens where the thing is handled. Someone who may not go there still reads the sentence.
    @ViewBuilder private func attentionRow(_ item: TodayAttention, _ today: Today) -> some View {
        switch item.kind {
        case .recovery:
            NavigationLink { RecoveryScreen(workspace: workspace) } label: { needWords(item, String(localized: "Review them")) }
                .accessibilityIdentifier("today-recovery")
        case .late:
            NavigationLink { TodayListScreen(loader: loader, workspace: workspace, kind: .late) } label: { needWords(item, seeThem(today.attention.lateNow ?? 0)) }
                .accessibilityIdentifier("today-late-now")
        case .oldTickets:
            NavigationLink { TodayListScreen(loader: loader, workspace: workspace, kind: .old) } label: { needWords(item, seeThem(today.attention.oldTickets ?? 0)) }
                .accessibilityIdentifier("today-old-tickets")
        case .decisions:
            if workspace.seesKitchen {
                Button(action: openKitchen) { needWords(item, String(localized: "Open the kitchen")).contentShape(Rectangle()) }
                    .accessibilityIdentifier("today-decisions")
            } else {
                needWords(item, nil).accessibilityIdentifier("today-decisions")
            }
        case .posOff, .posDegraded:
            if workspace.showsPOS {
                NavigationLink { IntegrationScreen(workspace: workspace) } label: {
                    needWords(item, item.kind == .posOff ? String(localized: "Connect it") : String(localized: "See what is wrong"))
                }
                .accessibilityIdentifier("today-pos")
            } else {
                needWords(item, nil).accessibilityIdentifier("today-pos")
            }
        case .problems:
            NavigationLink { ExceptionsScreen(workspace: workspace) } label: { needWords(item, seeThem(today.attention.openExceptions)) }
                .accessibilityIdentifier("today-problems")
        }
    }

    private func needWords(_ item: TodayAttention, _ action: String?) -> NeedWords {
        switch item.kind {
        case .recovery: return NeedWords(text: item.text, action: action, symbol: "cross.case.fill", tone: .critical)
        case .late: return NeedWords(text: item.text, action: action, symbol: "clock.badge.exclamationmark", tone: .warning)
        case .oldTickets: return NeedWords(text: item.text, action: action, symbol: "tray.full.fill", tone: .warning)
        case .decisions: return NeedWords(text: item.text, action: action, symbol: "pencil.circle.fill", tone: .warning)
        case .posOff: return NeedWords(text: item.text, action: action, symbol: "bolt.slash.fill", tone: .critical)
        case .posDegraded: return NeedWords(text: item.text, action: action, symbol: "exclamationmark.triangle.fill", tone: .warning)
        case .problems: return NeedWords(text: item.text, action: action, symbol: "exclamationmark.bubble.fill", tone: .warning)
        }
    }

    /// A problem with the button that puts it right. One without such a button opens in the list,
    /// where it says what happened and can be closed.
    @ViewBuilder private func problemRow(_ item: ExceptionList.Item) -> some View {
        if let fix = ProblemFix(item), fix.allowed(workspace.can) {
            ProblemFixControl(item: item, fix: fix, steps: steps, runner: runner) { running in
                NeedWords(text: item.title, action: fix.action, symbol: "exclamationmark.bubble.fill", tone: .warning, running: running)
            }
        } else {
            NavigationLink { ExceptionsScreen(workspace: workspace) } label: {
                NeedWords(text: item.title, action: String(localized: "See what happened"), symbol: "exclamationmark.bubble.fill", tone: .warning)
            }
            .accessibilityIdentifier("problem-\(item.type)")
        }
    }

    @ViewBuilder private func stockRow(_ stock: StockNeed) -> some View {
        let tone: Tone = stock.belowZero ? .critical : .warning
        if !workspace.can("inventory.view") {
            NeedWords(text: stock.text, action: nil, symbol: "shippingbox.fill", tone: tone).accessibilityIdentifier("today-low")
        } else if let one = stock.ingredient {
            NavigationLink { IngredientDetailScreen(workspace: workspace, ingredientId: one.ingredientId, name: one.name) } label: {
                NeedWords(text: stock.text, action: workspace.can("inventory.manage") ? String(localized: "Count or add stock") : String(localized: "See it"),
                          symbol: "shippingbox.fill", tone: tone)
            }
            .accessibilityIdentifier("today-low")
        } else {
            NavigationLink { InventoryScreen(workspace: workspace) } label: {
                NeedWords(text: stock.text, action: String(localized: "See them"), symbol: "shippingbox.fill", tone: tone)
            }
            .accessibilityIdentifier("today-low")
        }
    }

    private var steps: ProblemSteps {
        ProblemSteps(model: model, runner: runner, workspace: workspace, reload: {
            await reload()
            return loader.value?.problems ?? []
        }, show: { step = $0 })
    }

    /// The same read as the page's own, for right after something was put right here.
    private func reload() async {
        await loader.load {
            try await TodaySnapshot.read(model, after: loader.value, setup: workspace.canAny(["config.manage", "business.manage"]), problems: workspace.seesProblems)
        }
    }

    static func howToClose(_ workspace: Workspace) -> String {
        workspace.can("exceptions.manage") ? String(localized: "Open a ticket to close it.") : String(localized: "An owner or manager can close them.")
    }

    /// One of the numbers, opening the list it counts. The number is the row's value, so it is
    /// read after the name by VoiceOver and can be checked on its own.
    private func number(_ kind: TodayListScreen.Kind, id: String, title: String, caption: String? = nil, value: String, symbol: String,
                        tone: Tone = .neutral, quiet: Bool = false) -> some View {
        NavigationLink {
            TodayListScreen(loader: loader, workspace: workspace, kind: kind)
        } label: {
            TodayNumber(title: title, caption: caption, value: value, symbol: symbol, tone: tone, quiet: quiet)
        }
        .accessibilityValue(Text(value == "—" ? String(localized: "No orders handed off yet") : (value.isEmpty ? (caption ?? "") : value)))
        .accessibilityIdentifier(id)
    }

    private var connectionText: String {
        if let at = live.lastSyncedAt {
            let time = Format.time(at, timeZone: workspace.timeZone)
            return String(localized: "Reconnecting. These numbers were last updated at \(time).")
        }
        return String(localized: "Reconnecting. These numbers may be out of date.")
    }
}

/// One thing that needs someone: what it is, and under it what tapping does. Without a second line
/// it is somebody else's to handle.
private struct NeedWords: View {
    let text: String
    let action: String?
    let symbol: String
    let tone: Tone
    var running = false

    var body: some View {
        Label {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(text).font(.headline).foregroundStyle(Color.primary)
                    if let action { Text(action).font(.subheadline.weight(.semibold)).foregroundStyle(Color.accentColor) }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if running { ProgressView() }
            }
        } icon: {
            Image(systemName: symbol).foregroundStyle(tone == .neutral ? Color.accentColor : tone.textColor)
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .combine)
    }
}

/// Everything the server adds up for today: what an earlier day shows in place on Today.
struct DayReportScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<DailyReview>("/daily-review")
    let workspace: Workspace

    var body: some View {
        LoadedContent(loader: loader, retry: load) { review in
            List {
                FormSection { Text(Format.serviceDay(review.serviceDay)).font(.headline).accessibilityIdentifier("report-day") }
                DailyReviewSections(review: review, workspace: workspace)
            }
            .refreshable { await load() }
        }
        .navigationTitle("Full report")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: live.changeCount) { await load() }
    }

    private func load() async {
        await loader.load { try await model.get("/daily-review") }
    }
}

/// One of the four numbers: what it is, an optional line saying how it is measured, and the number.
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
        .accessibilityLabel(Text(caption.map { value.isEmpty ? title : "\(title), \($0)" } ?? title))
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
    enum Kind { case completed, times, late, old, remakes }

    fileprivate let loader: Loader<TodaySnapshot>
    let workspace: Workspace
    let kind: Kind

    var body: some View {
        TodayContent(loader: loader, includeSetup: false) { snapshot in
            let today = snapshot.today
            List {
                switch kind {
                case .completed: completed(today)
                case .times: tickets(today.tickets, today, lateOnly: false)
                case .late: tickets(Self.lateOrders(today.tickets), today, lateOnly: true)
                case .old: old(today)
                case .remakes:
                    remakes(today)
                    waste(today)
                }
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var title: String {
        switch kind {
        case .completed: return String(localized: "Orders completed")
        case .times: return String(localized: "Average time")
        case .late: return String(localized: "Late orders")
        case .old: return String(localized: "From an earlier day")
        case .remakes: return String(localized: "Remakes and waste")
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
                                       description: Text("Orders appear here after hand off.").foregroundStyle(Color.quiet))
            }
        } else {
            FormSection {
                ForEach(rows) { ticket in
                    RowLink(allowed: workspace.can("orders.view")) {
                        OrderDetailScreen(workspace: workspace, orderId: ticket.orderId, reference: ticket.displayReference)
                    } label: {
                        ticketRow(ticket)
                    }
                    .accessibilityIdentifier("completed-\(ticket.displayReference)")
                }
            } header: {
                ZoneNote(timeZone: workspace.timeZone)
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
                    RowLink(allowed: workspace.can("orders.view")) {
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
                Text(workspace.can("config.manage")
                    ? String(localized: "An order is late after \(today.targetTicketMinutes) min. Change it under Setup, then Restaurant.")
                    : String(localized: "An order is late after \(today.targetTicketMinutes) min."))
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
        if let pickup, !pickup.isEmpty { parts.append(PracticeKitchen.guest(pickup)) }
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
                Text(TodayScreen.howToClose(workspace))
            }
        }
    }

    // MARK: Remakes

    @ViewBuilder private func remakes(_ today: Today) -> some View {
        if today.remakes.isEmpty {
            FormSection("Remade") { Label("Nothing remade today", systemImage: "checkmark.circle").foregroundStyle(Color.quiet) }
        } else {
            FormSection("Remade") {
                ForEach(today.remakes) { remake in
                    RowLink(allowed: workspace.can("orders.view")) {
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
            }
        }
    }

    // MARK: Wasted

    @ViewBuilder private func waste(_ today: Today) -> some View {
        if today.waste.isEmpty {
            FormSection("Wasted") { Label("Nothing wasted today", systemImage: "checkmark.circle").foregroundStyle(Color.quiet) }
        } else {
            FormSection("Wasted") {
                ForEach(today.waste) { item in
                    wasteRow(item)
                }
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
