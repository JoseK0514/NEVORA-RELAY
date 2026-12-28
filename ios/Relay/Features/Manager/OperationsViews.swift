import SwiftUI

// MARK: - POS connection

/// The POS connection, saying exactly how far it has been proven: connected, mapped, verified or degraded.
struct IntegrationScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<IntegrationStatus>("/integration")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var choices: ProviderLocations?
    /// The connection those locations belong to. Another account has its own.
    @State private var choicesFor: String?
    /// Why the POS's list of locations could not be loaded, when it could not.
    @State private var choicesError: String?
    @State private var connecting = false
    @State private var confirmDisconnect = false

    var body: some View {
        LoadedContent(loader: loader, retry: load) { status in
            List {
                if let connection = status.connection {
                    FormSection {
                        NameAndMore {
                            Text(PracticeKitchen.shown(connection.displayName)).font(.headline)
                        } more: {
                            IntegrationBadge(status: connection.status)
                        }
                        Text(statusExplanation(connection.status)).font(.subheadline).foregroundStyle(Color.quiet)
                        if let name = connection.externalLocationName {
                            ValueRow(label: String(localized: "POS location"), value: name)
                        }
                        if let at = connection.lastEventAt {
                            ValueRow(label: String(localized: "Last event received"), value: Format.dateTime(at, timeZone: workspace.timeZone))
                        }
                        if let at = connection.lastAppliedAt {
                            ValueRow(label: String(localized: "Last ticket received"), value: Format.dateTime(at, timeZone: workspace.timeZone))
                        }
                        if let at = connection.lastReconciledAt {
                            ValueRow(label: String(localized: "Last full check"), value: Format.dateTime(at, timeZone: workspace.timeZone))
                        }
                        if let error = connection.lastError.map(PracticeKitchen.sentence) {
                            Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Color.statusWarning)
                                .spoken(as: error)
                        }
                    }
                    .accessibilityIdentifier("integration-status")
                    if workspace.can("pos.manage") {
                        if connection.externalLocationId == nil {
                            locationChoice(connection)
                        } else {
                            menuSection(connection)
                        }
                    }
                    if workspace.canAny(["pos.manage", "exceptions.manage"]) {
                        FormSection {
                            ActionButton(title: String(localized: "Check for missed tickets"), symbol: "arrow.triangle.2.circlepath", prominent: false, pending: runner.isPending("reconcile")) {
                                Task {
                                    await runner.run("reconcile", success: String(localized: "Check requested")) {
                                        try await model.command("pos.reconcile", ["connectionId": .string(connection.id)])
                                    }
                                    await load()
                                }
                            }
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                            .accessibilityIdentifier("reconcile")
                        } footer: {
                            Text("Looks for orders that didn’t arrive.")
                        }
                    }
                    if !status.failedWork.isEmpty {
                        FormSection("Failed work") {
                            ForEach(status.failedWork) { job in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(Self.jobName(job.type)).font(.headline)
                                    if let error = job.lastError.map(PracticeKitchen.sentence) { Text(error).font(.subheadline) }
                                    Text("Tried \(job.attempts) of \(job.maxAttempts) times").font(.caption).foregroundStyle(Color.quiet)
                                    Text(POSWork.label(job.state)).font(.subheadline.weight(.semibold))
                                    if job.state == "needs_review" {
                                        if workspace.can("exceptions.manage") {
                                            RetryPOSButton(jobID: job.id, runner: runner, reload: load)
                                                .buttonStyle(.bordered)
                                                .disabled(loader.stale)
                                        } else { Text("Ask a manager who can resolve exceptions to retry.") }
                                    }
                                }
                            }
                        }
                    }
                    if let intake = status.intake {
                        FormSection("Events from the POS") {
                            ValueRow(label: String(localized: "Applied"), value: "\(intake.applied)")
                            ValueRow(label: String(localized: "Repeated deliveries ignored"), value: "\(intake.duplicate)")
                            ValueRow(label: String(localized: "Out-of-date deliveries ignored"), value: "\(intake.stale)")
                            ValueRow(label: String(localized: "Waiting"), value: "\(intake.pending)")
                            ValueRow(label: String(localized: "Failed"), value: "\(intake.failed)", tone: intake.failed > 0 ? .critical : .neutral)
                        }
                    }
                    if !status.recentEvents.isEmpty {
                        FormSection("Recent events") {
                            ForEach(status.recentEvents) { event in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(Format.posEvent(event.eventType))" + (event.externalOrderId.map { " · \($0)" } ?? ""))
                                    Text("\(Format.posOutcome(event.outcome ?? event.state)) · \(Format.dayAwareTime(event.receivedAt, timeZone: workspace.timeZone))")
                                        .font(.caption)
                                        .foregroundStyle(Color.quiet)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                    if workspace.can("pos.manage") {
                        FormSection {
                            Button("Disconnect", role: .destructive) { confirmDisconnect = true }.frame(minHeight: 44)
                        }
                    }
                } else {
                    FormSection {
                        ContentUnavailableView {
                            Label("No POS connected", systemImage: "bolt.slash")
                        } description: {
                            Text("Tickets reach the kitchen through a POS connection.").foregroundStyle(Color.quiet)
                        } actions: {
                            if workspace.can("pos.manage") {
                                Button("Connect") { connecting = true }
                                    .buttonStyle(.borderedProminent)
                                    .tint(Color.actionFill)
                                    .controlSize(.large)
                                    .accessibilityIdentifier("connect-pos")
                            }
                        }
                    }
                }
                if let capabilities = status.capabilities {
                    FormSection {
                        ValueRow(label: String(localized: "Provider"), value: PracticeKitchen.shown(capabilities.displayName))
                        if capabilities.supportLevel != "simulated" {
                            ValueRow(label: String(localized: "Support level"), value: Format.humanize(capabilities.supportLevel))
                        }
                        ValueRow(label: String(localized: "Sends readiness back to the POS"), value: capabilities.fulfillmentWriteBack ? String(localized: "Yes") : String(localized: "No"))
                        ForEach(capabilities.supportLevel == "simulated" ? [] : capabilities.limitations, id: \.self) { limitation in
                            Label(limitation, systemImage: "info.circle").font(.subheadline)
                        }
                    } header: {
                        Text("What this connection can do")
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("POS connection")
        .sheet(isPresented: $connecting) {
            ConnectPOSSheet { outcome in
                Task {
                    await load()
                    // The connection exists either way; say plainly what is still left to do.
                    switch outcome {
                    case .ready: runner.confirm(String(localized: "POS connected"))
                    case .needsLocation: runner.confirm(String(localized: "POS connected. Choose its location."))
                    case .menuNotImported: menuNotImported(nil)
                    case .locationNotChosen: runner.confirm(String(localized: "POS connected. Choose its location."))
                    }
                }
            }
        }
        .sheet(isPresented: $confirmDisconnect) {
            ReasonSheet(title: String(localized: "Disconnect the POS?"),
                        message: String(localized: "New tickets stop arriving in this kitchen until a POS is connected again."),
                        confirmTitle: String(localized: "Disconnect"),
                        suggestions: [String(localized: "Changing POS"), String(localized: "Connected the wrong account"), String(localized: "Closing this location")],
                        submit: { reason in
                            guard let id = loader.value?.connection?.id else { return }
                            try await model.command("pos.disconnect", ["connectionId": .string(id), "reason": .string(reason)])
                        }, done: {
                            forgetChoices()
                            runner.confirm(String(localized: "POS disconnected"))
                            Task { await load() }
                        })
        }
        .task(id: live.changeCount) { await load() }
        .refreshPOSWork(while: loader.stale || loader.value?.failedWork.contains { POSWork.active($0.state) } == true, reload: load)
        .actionFeedback(runner)
    }

    /// The location is chosen and tickets can arrive, but the menu did not come in. That is a
    /// finished step and an unfinished one, and the screen now offers only the unfinished one.
    private func menuNotImported(_ error: Error?) {
        let detail = (error as? APIError)?.message
        runner.failure = ActionRunner.Failure(
            title: String(localized: "Location chosen. Menu not imported."),
            message: [detail, String(localized: "The POS location is saved. Use “Update the menu from the POS” to try the menu again.")]
                .compactMap { $0 }.joined(separator: " "),
            reasons: []
        )
    }

    /// Chooses the POS location, then brings in its menu. The two are separate steps on the
    /// server, so a failure in the second never hides that the first succeeded.
    private func choose(_ location: ProviderLocations.Location, for connection: IntegrationStatus.Connection) async {
        let key = "map-\(location.id)"
        let mapped = await runner.run(key) {
            try await model.command("pos.mapLocation", ["connectionId": .string(connection.id), "externalLocationId": .string(location.externalLocationId)])
        }
        guard mapped else { return }
        var importError: Error?
        let imported = await runner.run(key) {
            do {
                try await model.command("pos.importMenu", ["connectionId": .string(connection.id)])
            } catch let error as APIError where !error.isSessionEnded && !error.isLocked {
                importError = error
            } catch let error as UnansweredWrite {
                importError = error
            }
        }
        await load()
        if importError != nil {
            menuNotImported(importError)
        } else if imported {
            runner.confirm(String(localized: "POS location chosen and menu imported"))
        }
    }

    static func jobName(_ type: String) -> String {
        switch type {
        case "ingest": return String(localized: "Applying a ticket from the POS")
        case "reconcile": return String(localized: "Checking for missed tickets")
        default: return Format.humanize(type)
        }
    }

    /// Shown until a POS location is chosen: tickets only arrive for the location picked here.
    @ViewBuilder private func locationChoice(_ connection: IntegrationStatus.Connection) -> some View {
        FormSection {
            if choicesFor == connection.id, let choices {
                if choices.locations.isEmpty {
                    Text("The POS account has no locations yet.").foregroundStyle(Color.quiet)
                }
                ForEach(choices.locations) { location in
                    Button {
                        Task { await choose(location, for: connection) }
                    } label: {
                        HStack {
                            Label(location.name, systemImage: "mappin.and.ellipse")
                            Spacer()
                            if runner.isPending("map-\(location.id)") { ProgressView() }
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .disabled(runner.busy)
                    .accessibilityIdentifier("pos-location-\(location.name)")
                }
            } else if choicesFor == connection.id, let choicesError {
                Label(choicesError, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(Color.statusWarning)
                    .spoken(as: choicesError)
                    .accessibilityIdentifier("pos-locations-error")
                Button("Try again") { Task { await loadChoices(for: connection.id) } }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("pos-locations-retry")
            } else {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Asking the POS for its locations…").foregroundStyle(Color.quiet)
                }
            }
        } header: {
            Text("Choose the POS location")
        } footer: {
            Text("Its tickets arrive in this kitchen, and its menu is imported.")
        }
    }

    @ViewBuilder private func menuSection(_ connection: IntegrationStatus.Connection) -> some View {
        FormSection {
            ActionButton(title: String(localized: "Update the menu from the POS"), symbol: "arrow.down.circle", prominent: false, pending: runner.isPending("import-menu")) {
                Task {
                    await runner.run("import-menu", success: String(localized: "Menu updated")) {
                        try await model.command("pos.importMenu", ["connectionId": .string(connection.id)])
                        await load()
                    }
                }
            }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("import-menu")
        } footer: {
            Text("Adds new items. Your recipes and stations stay.")
        }
    }

    private func statusExplanation(_ status: String) -> String {
        switch status {
        case "connected": return String(localized: "Signed in to the POS. Choose which POS location this kitchen serves.")
        case "mapped": return String(localized: "Relay is connected and waits for the first order.")
        case "verified": return String(localized: "Orders from the POS are arriving.")
        case "degraded": return String(localized: "Recent events failed or stopped arriving. Tickets may be missing until this is fixed.")
        case "disconnected": return String(localized: "Not connected. New tickets are not arriving.")
        default: return Format.humanize(status)
        }
    }

    private func load() async {
        await loader.load { try await model.get("/integration") }
        // It may also have been disconnected, or connected to another account, from another device.
        if loader.value?.connection?.id != choicesFor { forgetChoices() }
        // Only a connection without a chosen location needs the provider's list.
        if workspace.can("pos.manage"), let connection = loader.value?.connection, connection.externalLocationId == nil {
            // A list already on screen stays while it is refreshed; a failure never hides it.
            if choices == nil { await loadChoices(for: connection.id) }
        }
    }

    private func forgetChoices() {
        choices = nil
        choicesError = nil
        choicesFor = nil
    }

    private func loadChoices(for connectionId: String) async {
        choicesFor = connectionId
        choicesError = nil
        do {
            let answer: ProviderLocations = try await model.get("/integration/provider-locations")
            // An answer that comes after a disconnect is about the account that was left.
            guard choicesFor == connectionId else { return }
            withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : .easeOut(duration: 0.2)) { choices = answer }
        } catch let error as APIError {
            guard choicesFor == connectionId, !error.isSessionEnded, !error.isLocked else { return }
            choicesError = error.isUnreachable
                ? String(localized: "Couldn’t reach the server to ask the POS for its locations.")
                : String(localized: "The POS didn’t send its locations. \(error.message)")
            announce(choicesError ?? "")
        } catch {
            guard choicesFor == connectionId else { return }
            choicesError = String(localized: "The POS didn’t send its locations.")
            announce(choicesError ?? "")
        }
    }
}

/// Connects the development simulator, maps the location and imports its menu.
struct ConnectPOSSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let done: (Outcome) -> Void
    @State private var merchantId = ""
    @State private var apiKey = ""
    @State private var signingSecret = ""
    @State private var useExisting = false

    var body: some View {
        FormSheet(title: String(localized: "Connect POS"), confirmTitle: String(localized: "Connect"),
                  confirmDisabled: useExisting && (merchantId.isEmpty || apiKey.isEmpty || signingSecret.isEmpty), runner: runner, confirm: submit) {
            FormSection {
                // Only the practice POS can be connected so far, and it has no account of its own.
                #if DEBUG
                if model.meta?.developmentControls == true { Toggle("Use an existing account", isOn: $useExisting) }
                #endif
                if useExisting {
                    TextField("Merchant ID", text: $merchantId).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("API key", text: $apiKey)
                    SecureField("Signing secret", text: $signingSecret)
                }
            } footer: {
                Text(useExisting ? String(localized: "Relay stores these encrypted and never shows them again.") : String(localized: "Connects Relay’s practice POS, with a ready menu. Your own POS comes later."))
            }
        }
    }

    private func submit() async -> Bool {
        var payload: [String: JSONValue] = ["provider": "simulated"]
        if useExisting {
            payload["merchantId"] = .string(merchantId)
            payload["apiKey"] = .string(apiKey)
            payload["signingSecret"] = .string(signingSecret)
        }
        var outcome: Outcome?
        let ok = await runner.run("connect") {
            let receipt = try await model.command("pos.connect", .object(payload))
            // From here the connection exists. Whatever happens next, this sheet closes: sending
            // "Connect" again would only be refused, and the remaining steps have their own
            // buttons on the POS connection screen.
            outcome = .needsLocation
            guard let connectionId = receipt.result["connectionId"]?.stringValue,
                  let locations = receipt.result["locations"]?.arrayValue, locations.count == 1,
                  let externalId = locations[0]["externalLocationId"]?.stringValue else { return }
            // One POS location: map it and bring in its menu so setup can continue.
            do {
                try await model.command("pos.mapLocation", ["connectionId": .string(connectionId), "externalLocationId": .string(externalId)])
            } catch let error as APIError where !error.isSessionEnded && !error.isLocked {
                outcome = .locationNotChosen
                return
            } catch is UnansweredWrite {
                outcome = .locationNotChosen
                return
            }
            do {
                try await model.command("pos.importMenu", ["connectionId": .string(connectionId)])
                outcome = .ready
            } catch let error as APIError where !error.isSessionEnded && !error.isLocked {
                outcome = .menuNotImported
            } catch is UnansweredWrite {
                outcome = .menuNotImported
            }
        }
        if let outcome {
            done(outcome)
            return true
        }
        return ok
    }

    /// How far connecting got. Only `.ready` means nothing is left to do.
    enum Outcome {
        case ready, needsLocation, locationNotChosen, menuNotImported
    }
}

/// A command receipt says only that the retry was queued. Refresh even on a lost response.
private struct RetryPOSButton: View {
    @EnvironmentObject private var model: AppModel
    let jobID: String
    @ObservedObject var runner: ActionRunner
    let reload: () async -> Void

    var body: some View {
        Button {
            Task {
                await runner.run("retry-\(jobID)") {
                    try await model.command("pos.retryJob", ["jobId": .string(jobID)])
                }
                await reload()
            }
        } label: {
            Label("Try again", systemImage: "arrow.clockwise").frame(minHeight: 44).contentShape(Rectangle())
        }
        .disabled(runner.busy)
        .accessibilityIdentifier("retry-pos-job")
    }
}

private extension View {
    /// Leasing and backoff need not produce a live event. Stop polling as soon as the job settles.
    func refreshPOSWork(while active: Bool, reload: @escaping () async -> Void) -> some View {
        task(id: active) {
            guard active else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
                await reload()
            }
        }
    }
}

// MARK: - Exceptions

/// What went wrong, and on each problem the one step that puts it right. Someone who may not take
/// that step reads who can.
struct ExceptionsScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<ExceptionList>("/exceptions?open")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var status = "open"
    /// Which of the two lists is on screen.
    @State private var shown = "open"
    @State private var step: Step?

    private struct Trigger: Equatable {
        let change: Int
        let status: String
    }

    /// The sheet a problem's button opens, with what it needs already loaded.
    private enum Step: Identifiable {
        case resolve(ExceptionList.Item)
        case stations(ExceptionList.Item, [StationRef])
        case recipe(ExceptionList.Item, RecipeList.Recipe?, MenuCatalog.Item?)

        var id: String {
            switch self {
            case let .resolve(item): return "resolve-\(item.id)"
            case let .stations(item, _): return "stations-\(item.id)"
            case let .recipe(item, _, _): return "recipe-\(item.id)"
            }
        }
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            List {
                FormSection {
                    Picker("Show", selection: $status) {
                        Text("Open").tag("open")
                        Text("Resolved").tag("resolved")
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("exceptions-filter")
                }
                if list.exceptions.isEmpty {
                    FormSection {
                        Label(shown == "open" ? "No open exceptions" : "Nothing has been resolved yet", systemImage: "checkmark.circle")
                            .foregroundStyle(Color.quiet)
                    }
                }
                ForEach(list.exceptions) { item in
                    problem(item)
                        // The other list is on its way: these rows are not what was asked for any more.
                        .opacity(shown == status ? 1 : 0.4)
                        .disabled(shown != status)
                }
            }
            .glides(list.exceptions.map(\.id))
            .refreshable { await load() }
        }
        .navigationTitle("Exceptions")
        .sheet(item: $step) { step in
            stepSheet(step)
        }
        .task(id: Trigger(change: live.changeCount, status: status)) { await load() }
        .refreshPOSWork(while: loader.stale || loader.value?.exceptions.contains { POSWork.active($0.jobState) } == true, reload: load)
        .actionFeedback(runner)
    }

    private func problem(_ item: ExceptionList.Item) -> some View {
        FormSection {
            VStack(alignment: .leading, spacing: 4) {
                Text(item.title).font(.headline)
                if item.isJob, let number = item.orderReference { Text("Order #\(number)").font(.headline) }
                Text(item.explanation).font(.subheadline).foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            if item.status == "open", let fix = ProblemFix(item) {
                if fix.allowed(workspace.can) {
                    fixRow(item, fix)
                } else {
                    Label(fix.whoCan, systemImage: "person.fill.questionmark").font(.subheadline).foregroundStyle(Color.quiet)
                }
            }
            if let orderId = item.orderId, let reference = item.orderReference, workspace.can("orders.view") {
                NavigationLink("Open order #\(reference)") { OrderDetailScreen(workspace: workspace, orderId: orderId, reference: reference) }
            }
            // History can be the only route back to a dismissed job. A practice kitchen has no POS setup screen.
            if item.isJob, item.status == "open" || item.jobState != "succeeded" {
                if !item.unconfirmedJobHistory {
                    Text(POSWork.label(item.jobState)).font(.headline).accessibilityIdentifier("pos-job-state")
                }
                if let jobID = item.retryJobID, loader.value?.exceptions.first(where: { $0.retryJobID == jobID })?.id == item.id {
                    if workspace.can("exceptions.manage") {
                        RetryPOSButton(jobID: jobID, runner: runner, reload: load).disabled(loader.stale)
                    } else {
                        Text("Ask a manager who can resolve exceptions to retry.")
                    }
                }
            }
            ValueRow(label: String(localized: "Raised"), value: Format.dateTime(item.createdAt, timeZone: workspace.timeZone))
            if item.status == "open" {
                if item.canRecordOutcome && workspace.can("exceptions.manage") {
                    Button(item.isJob ? "Close notice…" : "Resolve…") { step = .resolve(item) }
                        .frame(minHeight: 44)
                        .disabled(runner.busy || loader.stale)
                        .accessibilityIdentifier("resolve-exception")
                }
            } else {
                if !item.unconfirmedJobHistory {
                    ValueRow(label: String(localized: "Resolution"), value: ResolveExceptionSheet.outcomeName(item.resolution ?? item.status))
                }
                if let note = item.resolutionNote { ValueRow(label: String(localized: "Note"), value: note) }
                if let by = item.resolvedBy, let at = item.resolvedAt {
                    ValueRow(label: String(localized: "Resolved by"), value: "\(by) · \(Format.dateTime(at, timeZone: workspace.timeZone))")
                }
            }
        }
    }

    @ViewBuilder private func fixRow(_ item: ExceptionList.Item, _ fix: ProblemFix) -> some View {
        switch fix {
        case .chooseStations:
            fixButton(item, String(localized: "Choose its station"), symbol: "arrow.triangle.branch") { try await chooseStations(item) }
        case .refreshMenu:
            fixButton(item, String(localized: "Refresh the menu from the POS"), symbol: "arrow.down.circle") { try await refreshMenu(item) }
        case let .writeRecipe(menuItemId):
            fixButton(item, String(localized: "Add its recipe"), symbol: "book") { try await writeRecipe(item, menuItemId) }
        case let .editRecipe(recipeId):
            fixButton(item, String(localized: "Open its recipe"), symbol: "book") { try await editRecipe(item, recipeId) }
        case let .checkStock(ingredientId):
            NavigationLink {
                IngredientDetailScreen(workspace: workspace, ingredientId: ingredientId, name: nil)
            } label: {
                Label("Count or add stock", systemImage: "shippingbox")
            }
            .accessibilityIdentifier("fix-\(item.type)")
        case .countStock:
            NavigationLink {
                InventoryScreen(workspace: workspace)
            } label: {
                Label("Count its ingredients", systemImage: "shippingbox")
            }
            .accessibilityIdentifier("fix-\(item.type)")
        }
    }

    private func fixButton(_ item: ExceptionList.Item, _ title: String, symbol: String, _ action: @escaping () async throws -> Void) -> some View {
        Button {
            Task { await runner.run("fix-\(item.id)", action) }
        } label: {
            HStack {
                Label(title, systemImage: symbol).fontWeight(.semibold)
                Spacer()
                if runner.isPending("fix-\(item.id)") { ProgressView() }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .disabled(runner.busy)
        .accessibilityIdentifier("fix-\(item.type)")
    }

    private func chooseStations(_ item: ExceptionList.Item) async throws {
        let menu: MenuCatalog = try await model.get("/menu")
        step = .stations(item, menu.stations)
    }

    /// Brings in the new item, then goes straight on to choosing its station.
    private func refreshMenu(_ item: ExceptionList.Item) async throws {
        let integration: IntegrationStatus = try await model.get("/integration")
        guard let connection = integration.connection else {
            stop(String(localized: "The POS is not connected"), String(localized: "Connect it under Setup, then POS connection. The menu comes from there."))
            return
        }
        try await model.command("pos.importMenu", ["connectionId": .string(connection.id)])
        await load()
        // Gone from the list means that it was put right meanwhile.
        guard let now = loader.value?.exceptions.first(where: { $0.id == item.id }), now.status == "open" else { return }
        if now.menuItemId == nil {
            stop(String(localized: "Still not in the menu"), String(localized: "The menu is up to date, and the POS doesn’t list this item in it. Check the item in the POS, then refresh again."))
        } else if ProblemFix.chooseStations.allowed(workspace.can) {
            try await chooseStations(now)
        } else {
            runner.confirm(String(localized: "Menu updated"))
        }
    }

    private func writeRecipe(_ item: ExceptionList.Item, _ menuItemId: String) async throws {
        let menu: MenuCatalog = try await model.get("/menu")
        guard let dish = menu.items.first(where: { $0.id == menuItemId }) else {
            stop(String(localized: "No longer in the menu"), String(localized: "The POS doesn’t sell this item any more, so it needs no recipe. Choose Resolve to close the problem."))
            return
        }
        // Somebody may have given it one since this list was read.
        if let recipeId = dish.recipeId { return try await editRecipe(item, recipeId) }
        step = .recipe(item, nil, dish)
    }

    private func editRecipe(_ item: ExceptionList.Item, _ recipeId: String) async throws {
        let list: RecipeList = try await model.get("/recipes")
        guard let recipe = list.recipes.first(where: { $0.id == recipeId }) else {
            stop(String(localized: "Recipe not found"), String(localized: "Pull down to refresh this list and try again."))
            return
        }
        step = .recipe(item, recipe, nil)
    }

    private func stop(_ title: String, _ message: String) {
        runner.failure = ActionRunner.Failure(title: title, message: message, reasons: [])
    }

    @ViewBuilder private func stepSheet(_ step: Step) -> some View {
        switch step {
        case let .resolve(item):
            ResolveExceptionSheet(item: item) {
                finished(item.isJob ? String(localized: "Notice closed. The update still needs review.") : String(localized: "Exception resolved"))
            }
        case let .stations(item, stations):
            RouteItemSheet(item: item, stations: stations) { finished($0) }
        case let .recipe(_, recipe, dish):
            RecipeEditorSheet(existing: recipe, menuItem: dish) {
                finished(String(localized: "Recipe saved. Portions nobody has started use it from now on."))
            }
        }
    }

    private func finished(_ words: String) {
        runner.confirm(words)
        Task { await load() }
    }

    private func load() async {
        let asked = status
        await loader.load(keep: status == "open") { try await model.get("/exceptions", query: ["status": status]) }
        // Given up on for a newer one, or failed: the rows on screen are still those of the other choice.
        if asked == status, !Task.isCancelled, !loader.stale, loader.error == nil { shown = asked }
    }
}

/// The whole answer to "this item has no station": where it is made. The orders that were waiting
/// for it go to the kitchen in the same step.
struct RouteItemSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let item: ExceptionList.Item
    let stations: [StationRef]
    /// Called with the words that say how many orders were sent.
    let done: (String) -> Void
    @State private var chosen: Set<String> = []

    private var name: String { item.itemName ?? String(localized: "The item") }

    var body: some View {
        FormSheet(title: String(localized: "Choose station"), confirmTitle: String(localized: "Send"), confirmDisabled: chosen.isEmpty, runner: runner, confirm: submit) {
            FormSection {
                if stations.isEmpty {
                    Text("There are no stations yet. Add one under Setup, then Stations.").foregroundStyle(Color.quiet)
                }
                StationToggles(stations: stations, selection: $chosen)
            } header: {
                Text("Where is \(name) made?")
            } footer: {
                Text("Waiting orders go to the kitchen now.")
            }
        }
    }

    private func submit() async -> Bool {
        var words = ""
        let ok = await runner.run("route-item") {
            let receipt = try await model.command("exceptions.routeItem", [
                "exceptionId": .string(item.id), "stationIds": .array(stations.map(\.id).filter(chosen.contains).map { .string($0) }),
            ])
            words = OwnerWords.ordersSent(receipt.result["itemName"]?.stringValue ?? name, receipt.result["ordersSent"]?.intValue ?? 0)
        }
        if ok { done(words) }
        return ok
    }
}

struct ResolveExceptionSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let item: ExceptionList.Item
    let done: () -> Void
    @State private var resolution: String
    @State private var note = ""

    init(item: ExceptionList.Item, done: @escaping () -> Void) {
        self.item = item
        self.done = done
        _resolution = State(initialValue: item.outcomes[0])
    }

    var body: some View {
        FormSheet(title: item.isJob ? String(localized: "Close notice") : String(localized: "Resolve"),
                  confirmTitle: item.isJob ? String(localized: "Close notice") : String(localized: "Resolve"),
                  confirmDisabled: !ReasonField.valid(note), runner: runner, confirm: submit) {
            FormSection { Text(item.closingEffect == nil ? PracticeKitchen.sentence(item.summary) : item.title) }
            FormSection {
                Picker("Outcome", selection: $resolution) {
                    ForEach(item.outcomes, id: \.self) { Text(Self.outcomeName($0)).tag($0) }
                }
                .pickerStyle(.inline)
            } footer: {
                if let effect = item.closingEffect { Text(effect).accessibilityIdentifier("resolution-effect") }
            }
            FormSection {
                TextField("What was done", text: $note, axis: .vertical)
                    .lineLimit(2 ... 4)
                    .accessibilityIdentifier("resolution-note")
            } footer: {
                Text("At least three characters.")
            }
        }
    }

    static func outcomeName(_ value: String) -> String {
        switch value {
        case "reprocessed": return String(localized: "Processed by the server")
        case "fixed": return String(localized: "Fixed the cause")
        case "accepted": return String(localized: "Accepted as is")
        case "dismissed": return String(localized: "Not a problem")
        default: return Format.humanize(value)
        }
    }

    private func submit() async -> Bool {
        let ok = await runner.run("resolve") {
            try await model.command("exceptions.resolve", [
                "exceptionId": .string(item.id), "resolution": .string(resolution), "note": .string(ReasonField.clean(note)),
            ])
        }
        if ok { done() }
        return ok
    }
}

// MARK: - Audit

struct AuditScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var loader = Loader<AuditLog>("/audit")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var older: [AuditLog.Event] = []
    @State private var olderCursor: String?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { log in
            List {
                if log.events.isEmpty {
                    ContentUnavailableView("No activity recorded", systemImage: "doc.text.magnifyingglass")
                }
                ForEach(older.isEmpty ? log.events : Self.join(log, older)) { event in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(Format.auditAction(event.action)).font(.headline)
                        Text([Format.actor(event.actor), event.device, Format.dateTime(event.at, timeZone: workspace.timeZone)].compactMap { $0 }.joined(separator: " · "))
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                        if let reason = event.reason { Text("Reason: \(reason)").font(.subheadline) }
                    }
                    .accessibilityElement(children: .combine)
                }
                if let cursor = older.isEmpty ? log.nextBefore : olderCursor {
                    Button {
                        Task { await loadOlder(before: cursor, after: log) }
                    } label: {
                        HStack {
                            Text("Show older activity")
                            Spacer()
                            if runner.isPending("older") { ProgressView() }
                        }
                        .frame(minHeight: 44)
                    }
                    .disabled(runner.busy)
                    .accessibilityIdentifier("audit-older")
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Audit log")
        .task { await load() }
        .actionFeedback(runner)
    }

    private func load() async {
        await loader.load {
            let log: AuditLog = try await model.get("/audit", query: ["limit": "100"])
            // The rows on this page may be pushed off the next one.
            if !older.isEmpty { older = Self.join(log, older) }
            return log
        }
    }

    private static func join(_ log: AuditLog, _ older: [AuditLog.Event]) -> [AuditLog.Event] {
        Pages.join(log.events, more: log.nextBefore != nil, older: older, at: \.at)
    }

    private func loadOlder(before cursor: String, after log: AuditLog) async {
        await runner.run("older") {
            let page: AuditLog = try await model.get("/audit", query: ["limit": "100", "before": cursor])
            let known = Set(page.events.map(\.id))
            older = (older.isEmpty ? log.events : older).filter { !known.contains($0.id) } + page.events
            olderCursor = page.nextBefore
        }
    }
}

// MARK: - Daily review

struct DailyReviewScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var loader = Loader<DailyReview>("/daily-review")
    let workspace: Workspace
    @State private var serviceDay: String?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { review in
            List {
                FormSection {
                    VStack(alignment: .leading, spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(Format.serviceDay(review.serviceDay)).font(.headline)
                            // Its line stays on other days too, so the buttons under it do not move as they are tapped.
                            Text("Today so far").font(.subheadline).foregroundStyle(Color.quiet)
                                .opacity(review.isToday ? 1 : 0)
                                .accessibilityHidden(!review.isToday)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("review-day")
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 8) { dayButtons(review) }
                            VStack(spacing: 8) { dayButtons(review) }
                        }
                    }
                } footer: {
                    Text(windowText(review.window))
                }
                FormSection("Kitchen") {
                    ValueRow(label: String(localized: "Orders"), value: "\(review.kitchen.orders)")
                    ValueRow(label: String(localized: "Handoffs"), value: "\(review.kitchen.handoffs)")
                    ValueRow(label: String(localized: "Portions started"), value: "\(review.kitchen.portionsStarted)")
                    ValueRow(label: String(localized: "Remakes"), value: "\(review.kitchen.remakes)")
                    ValueRow(label: String(localized: "Replacements after handoff"), value: "\(review.kitchen.replacementRuns)")
                    ValueRow(label: String(localized: "Canceled orders"), value: "\(review.kitchen.canceledOrders)")
                    if let seconds = review.kitchen.averagePrepSeconds {
                        ValueRow(label: String(localized: "Average start to ready"), value: Format.elapsed(since: Date(timeIntervalSinceNow: -Double(seconds))))
                    }
                }
                FormSection {
                    if review.usage.isEmpty { Text("No stock moved.").foregroundStyle(Color.quiet) }
                    ForEach(review.usage) { usage in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(usage.name).font(.headline)
                            Text("Used \(Quantity.display(usage.consumed, unit: usage.baseUnit)) · received \(Quantity.display(usage.received, unit: usage.baseUnit)) · spoiled \(Quantity.display(usage.spoiled, unit: usage.baseUnit)) · adjusted \(Quantity.display(usage.adjusted, unit: usage.baseUnit))")
                                .font(.subheadline)
                                .monospacedDigit()
                                .foregroundStyle(Color.quiet)
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Stock")
                }
                FormSection("Prepared food not served") {
                    if review.preparedFood.dispositions.isEmpty, review.preparedFood.unclassified == 0 {
                        Text("None.").foregroundStyle(Color.quiet)
                    }
                    ForEach(review.preparedFood.dispositions, id: \.classification) { entry in
                        ValueRow(label: DispositionPicker.name(entry.classification), value: "\(entry.portions)")
                    }
                    if review.preparedFood.unclassified > 0 {
                        ValueRow(label: String(localized: "Not classified yet"), value: "\(review.preparedFood.unclassified)", tone: .warning)
                    }
                }
                FormSection("Exceptions") {
                    ValueRow(label: String(localized: "Raised"), value: "\(review.exceptions.opened)")
                    ValueRow(label: String(localized: "Still open"), value: "\(review.exceptions.stillOpen)", tone: review.exceptions.stillOpen > 0 ? .warning : .neutral)
                }
                FormSection {
                    NavigationLink("Orders for this day") { OrdersScreen(workspace: workspace, serviceDay: review.serviceDay) }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Daily review")
        .task(id: serviceDay) { await load() }
    }

    /// Named, not only arrows: this is where somebody looks for yesterday.
    @ViewBuilder private func dayButtons(_ review: DailyReview) -> some View {
        Button { shift(review.serviceDay, by: -1) } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.left").accessibilityHidden(true)
                Text("Previous day")
            }
            .frame(maxWidth: .infinity, minHeight: 30)
        }
        .buttonStyle(.bordered)
        .accessibilityIdentifier("day-previous")
        Button { shift(review.serviceDay, by: 1) } label: {
            HStack(spacing: 8) {
                Text("Next day")
                Image(systemName: "chevron.right").accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 30)
        }
        .buttonStyle(.bordered)
        .disabled(review.isToday)
        .accessibilityIdentifier("day-next")
    }

    private func windowText(_ window: DailyReview.Window) -> String {
        let start = Format.clockTime(window.cutoff)
        let zone = Format.zoneCity(window.timezone)
        return String(localized: "A service day runs from \(start) until \(start) the next day, \(zone) time.")
    }

    /// Counts on from the day asked for last, so two quick taps go two days.
    private func shift(_ day: String, by days: Int) {
        guard let moved = ServiceDay.moved(serviceDay ?? day, by: days),
              days < 0 || moved <= ServiceDay.current(timeZone: workspace.timeZone, cutoff: workspace.location.serviceDayCutoff) else { return }
        serviceDay = moved
    }

    private func load() async {
        await loader.load(keep: serviceDay == nil) { try await model.get("/daily-review", query: ["serviceDay": serviceDay]) }
        // The day that could not be read is not the day on screen: the arrows go on from the one that is.
        if !Task.isCancelled, loader.stale, let shown = loader.value { serviceDay = shown.isToday ? nil : shown.serviceDay }
    }
}

// MARK: - Export

/// Exports go through the system share sheet. Each export is recorded in the audit log.
struct ExportScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var file: SharedFile?
    /// Nil is today, which the server decides, so a phone left on this screen overnight still asks for the day it is.
    @State private var day: String?

    private var today: String { ServiceDay.current(timeZone: workspace.timeZone, cutoff: workspace.location.serviceDayCutoff) }

    private var picked: Binding<Date> {
        Binding(get: { ServiceDay.date(day ?? today) ?? Date() }, set: { date in
            let chosen = ServiceDay.text(date)
            day = chosen == today ? nil : chosen
        })
    }

    private let kinds: [(String, String, String)] = [
        ("orders", String(localized: "Orders"), "list.bullet.rectangle"),
        ("stock-movements", String(localized: "Stock movements"), "shippingbox"),
        ("audit", String(localized: "Audit log"), "doc.text.magnifyingglass"),
    ]

    var body: some View {
        List {
            FormSection {
                DatePicker("Day", selection: picked, in: ...(ServiceDay.date(today) ?? Date()), displayedComponents: .date)
                    .environment(\.timeZone, ServiceDay.utc)
                    .frame(minHeight: 44)
                    .disabled(runner.busy)
                    .accessibilityIdentifier("export-day")
            } footer: {
                Text(day == nil ? "Today so far. A service day starts at \(Format.clockTime(workspace.location.serviceDayCutoff))." : "The whole of that day. A service day starts at \(Format.clockTime(workspace.location.serviceDayCutoff)).")
            }
            FormSection {
                ForEach(kinds, id: \.0) { kind in
                    Button {
                        Task {
                            await runner.run(kind.0) {
                                let url = try await model.download("/exports/\(kind.0)", query: ["serviceDay": day])
                                file = SharedFile(url: url)
                            }
                        }
                    } label: {
                        HStack {
                            Label(kind.1, systemImage: kind.2)
                            Spacer()
                            if runner.isPending(kind.0) { ProgressView() }
                        }
                        .frame(minHeight: 44)
                    }
                    .disabled(runner.busy)
                    .accessibilityIdentifier("export-\(kind.0)")
                }
            } footer: {
                Text("Makes a CSV file you can share. The audit log records who exported it.")
            }
        }
        .navigationTitle("Export")
        .sheet(item: $file) { file in
            ExportReadySheet(file: file)
        }
        .actionFeedback(runner)
    }
}

private struct ExportReadySheet: View {
    let file: SharedFile
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Image(systemName: "doc.badge.arrow.up").font(.largeTitle).foregroundStyle(.tint).accessibilityHidden(true)
                Text(file.url.lastPathComponent).font(.headline).multilineTextAlignment(.center).accessibilityIdentifier("export-filename")
                ShareLink(item: file.url) {
                    Label("Share file", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color.actionFill)
                .controlSize(.large)
                .accessibilityIdentifier("export-share")
                Spacer()
            }
            .padding()
            .navigationTitle("Export ready")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .presentationDetents([.medium])
    }
}

// MARK: - Location settings

struct LocationSettingsScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var name = ""
    @State private var timezone = ""
    @State private var cutoff = Date()
    @State private var targetMinutes = KitchenWork.defaultTargetMinutes
    /// What the server holds, as last loaded or saved. "Saved" is shown only while the form matches it.
    @State private var stored: Draft?
    @State private var savedOnce = false

    struct Draft: Equatable {
        var name: String
        var timezone: String
        var cutoff: String
        var targetMinutes: Int
    }

    private var draft: Draft { Draft(name: name.trimmingCharacters(in: .whitespaces), timezone: timezone, cutoff: cutoffText, targetMinutes: targetMinutes) }
    private var changed: Bool { stored != nil && draft != stored }

    var body: some View {
        Form {
            FormSection("Restaurant") {
                TextField("Name", text: $name).properName().accessibilityIdentifier("location-name")
                NavigationLink {
                    TimeZonePicker(selection: $timezone)
                } label: {
                    ValueRow(label: String(localized: "Time zone"), value: timezone.replacingOccurrences(of: "_", with: " "))
                }
                .accessibilityIdentifier("location-timezone")
            }
            FormSection {
                DatePicker("Service day starts at", selection: $cutoff, displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, ServiceDay.utc)
            } footer: {
                Text("Earlier orders count toward the day before.")
            }
            FormSection {
                Stepper(value: $targetMinutes, in: 1...120) {
                    LabeledContent("Target time per order") {
                        Text("\(targetMinutes) min").monospacedDigit().foregroundStyle(Color.quiet)
                    }
                }
                .accessibilityIdentifier("target-minutes")
            } footer: {
                Text("An order that takes longer counts as late.")
            }
            FormSection {
                ActionButton(title: String(localized: "Save"), pending: runner.isPending("save"), disabled: draft.name.isEmpty || !changed) {
                    let sending = draft
                    var payload: [String: JSONValue] = [
                        "timezone": .string(sending.timezone), "serviceDayCutoff": .string(sending.cutoff), "targetTicketMinutes": .int(sending.targetMinutes),
                    ]
                    // The practice kitchen is shown under another name than the one the server keeps.
                    if sending.name != stored?.name { payload["name"] = .string(sending.name) }
                    Task { [payload] in
                        let ok = await runner.run("save") {
                            try await model.command("config.updateLocation", .object(payload))
                        }
                        if ok {
                            stored = sending
                            savedOnce = true
                            announce(String(localized: "Saved"))
                            await model.reloadSession()
                        }
                    }
                }
                .formButton()
                .accessibilityIdentifier("save-settings")
            } footer: {
                // Gone again as soon as anything is edited, so it never claims unsaved changes are saved.
                if savedOnce, !changed {
                    SaveNote(text: String(localized: "Saved"), identifier: "settings-saved")
                } else if changed {
                    SaveNote(text: String(localized: "Changes not saved yet"), symbol: "pencil.circle", done: false, identifier: "settings-unsaved")
                }
            }
        }
        .navigationTitle("Restaurant settings")
        .onAppear {
            // Coming back from the time zone list must not throw away what was typed.
            guard stored == nil else { return }
            name = workspace.location.name
            timezone = workspace.location.timezone
            let parts = workspace.location.serviceDayCutoff.split(separator: ":").compactMap { Int($0) }
            var seconds = Int(cutoff.timeIntervalSince1970) % 86400
            if parts.count >= 2 {
                seconds = parts[0] * 3600 + parts[1] * 60
                cutoff = Date(timeIntervalSince1970: TimeInterval(seconds))
            }
            targetMinutes = workspace.location.targetTicketMinutes ?? KitchenWork.defaultTargetMinutes
            stored = Draft(name: workspace.location.name.trimmingCharacters(in: .whitespaces), timezone: workspace.location.timezone,
                           cutoff: String(format: "%02d:%02d", seconds / 3600, (seconds % 3600) / 60), targetMinutes: targetMinutes)
        }
        .actionFeedback(runner)
    }

    private var cutoffText: String {
        let seconds = Int(cutoff.timeIntervalSince1970) % 86400
        return String(format: "%02d:%02d", seconds / 3600, (seconds % 3600) / 60)
    }
}

/// Several hundred time zones are only usable with a search field.
struct TimeZonePicker: View {
    @Binding var selection: String
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

    private var matches: [String] {
        let all = TimeZone.knownTimeZoneIdentifiers
        let words = search.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty else { return all }
        return all.filter { $0.replacingOccurrences(of: "_", with: " ").localizedCaseInsensitiveContains(words) }
    }

    var body: some View {
        List {
            if matches.isEmpty {
                NothingFound(words: search)
            }
            ForEach(matches, id: \.self) { identifier in
                Button {
                    selection = identifier
                    dismiss()
                } label: {
                    HStack {
                        Text(identifier.replacingOccurrences(of: "_", with: " ")).foregroundStyle(.primary)
                        Spacer()
                        if identifier == selection {
                            Image(systemName: "checkmark").accessibilityLabel(Text("Selected"))
                        }
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityIdentifier("zone-\(identifier)")
            }
        }
        .navigationTitle("Time zone")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("City or region"))
    }
}

// MARK: - Recovery

/// After a restore from backup, each open order and stock balance is reviewed before work resumes.
struct RecoveryScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<RecoveryStatus>("/recovery")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var counting: Counting?

    private struct Counting: Identifiable {
        let caseId: String
        let balance: RecoveryStatus.Balance
        var id: String { balance.id }
    }

    /// The server takes these decisions only from someone who corrects stock or closes problems.
    private var mayDecide: Bool { workspace.canAny(["inventory.correct", "exceptions.manage"]) }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { status in
            List {
                if let recovery = status.recoveryCase, recovery.status == "open" {
                    FormSection {
                        Label("This location was restored from a backup.", systemImage: "cross.case.fill").foregroundStyle(Color.statusCritical)
                        Text("Anything done after the backup was taken may be missing. Confirm each order and stock balance below, then resume.")
                            .font(.subheadline)
                        ValueRow(label: String(localized: "Restored"), value: Format.dateTime(recovery.openedAt, timeZone: workspace.timeZone))
                    } footer: {
                        Text("Devices that were signed in before the restore sign in again before they can change anything.")
                    }
                    FormSection("Orders to confirm") {
                        if status.orders.isEmpty { Label("All confirmed", systemImage: "checkmark.circle").foregroundStyle(Color.quiet) }
                        ForEach(status.orders) { order in
                            VStack(alignment: .leading, spacing: 6) {
                                Text("#\(order.displayReference) · \(OrderDetailScreen.kitchenWords(order.kitchenState))").font(.headline)
                                if mayDecide {
                                    Button {
                                        Task { await decide(recovery.id, "order", order.id, "confirm_state") }
                                    } label: {
                                        Text("Confirm this is the real state").frame(minHeight: 30)
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(runner.busy)
                                    .accessibilityHint(Text(verbatim: "#\(order.displayReference)"))
                                }
                            }
                        }
                    }
                    FormSection("Stock to confirm") {
                        if status.balances.isEmpty { Label("All confirmed", systemImage: "checkmark.circle").foregroundStyle(Color.quiet) }
                        ForEach(status.balances) { balance in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(balance.name).font(.headline)
                                Text("Restored balance: \(Quantity.display(balance.onHand, unit: balance.baseUnit)) on hand").font(.subheadline).monospacedDigit()
                                if mayDecide {
                                    SideBySide(spacing: 8) {
                                        Button { Task { await decide(recovery.id, "stock", balance.ingredientId, "accept_balance") } } label: { Text("Accept").frame(minHeight: 30) }
                                            .accessibilityHint(Text(verbatim: balance.name))
                                            .accessibilityIdentifier("recovery-accept-\(balance.name)")
                                        Button { counting = Counting(caseId: recovery.id, balance: balance) } label: { Text("Enter a count").frame(minHeight: 30) }
                                            .accessibilityHint(Text(verbatim: balance.name))
                                            .accessibilityIdentifier("recovery-count-\(balance.name)")
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(runner.busy)
                                }
                            }
                        }
                    }
                    if workspace.canAny(["business.manage", "exceptions.manage"]) {
                        FormSection {
                            ActionButton(title: String(localized: "Resume service"), symbol: "play.fill", pending: runner.isPending("resume"),
                                         disabled: !status.orders.isEmpty || !status.balances.isEmpty) {
                                Task {
                                    await runner.run("resume", success: String(localized: "Service resumed")) {
                                        try await model.command("recovery.resume", ["caseId": .string(recovery.id), "note": .string(String(localized: "Reviewed after restore"))])
                                        await load()
                                    }
                                    await model.reloadSession()
                                }
                            }
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                        } footer: {
                            Text("Kitchen and stock actions stay paused until everything above is confirmed.")
                        }
                    }
                } else {
                    ContentUnavailableView {
                        Label("No recovery in progress", systemImage: "checkmark.shield")
                    } description: {
                        Text("If this location is ever restored from a backup, the orders and stock to review appear here.").foregroundStyle(Color.quiet)
                    }
                }
                if let decisions = status.decisions, !decisions.isEmpty {
                    FormSection("Decisions recorded") {
                        ForEach(Array(decisions.enumerated()), id: \.offset) { _, decision in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Self.decisionWords(decision.subjectType, decision.decision))
                                Text("\(decision.actor.map(Format.actor) ?? "—") · \(Format.dateTime(decision.at, timeZone: workspace.timeZone)) · \(decision.note)")
                                    .font(.caption)
                                    .foregroundStyle(Color.quiet)
                            }
                        }
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Recovery")
        .sheet(item: $counting) { item in
            RecoveryCountSheet(balance: item.balance) { quantity in
                try await model.command("recovery.decide", Self.decision(item.caseId, "stock", item.balance.ingredientId, "set_counted", quantity))
            } done: {
                runner.confirm(String(localized: "Count recorded for \(item.balance.name)"))
                Task { await load() }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    static func decisionWords(_ subject: String, _ decision: String) -> String {
        switch decision {
        case "confirm_state": return String(localized: "Order confirmed as shown")
        case "accept_balance": return String(localized: "Restored stock balance accepted")
        case "set_counted": return String(localized: "Stock set to a new count")
        default: return "\(Format.humanize(subject)) · \(Format.humanize(decision))"
        }
    }

    private func decide(_ caseId: String, _ type: String, _ id: String, _ decision: String) async {
        // The buttons come back with the new list, never over the old one: a second tap would decide the next row.
        let ok = await runner.run("decide-\(id)") {
            try await model.command("recovery.decide", Self.decision(caseId, type, id, decision))
            await load()
        }
        if !ok { await load() }
    }

    private static func decision(_ caseId: String, _ type: String, _ id: String, _ decision: String, _ counted: String? = nil) -> JSONValue {
        var payload: [String: JSONValue] = [
            "caseId": .string(caseId), "subjectType": .string(type), "subjectId": .string(id), "decision": .string(decision), "note": .string(String(localized: "Reviewed after restore")),
        ]
        if let counted { payload["countedQuantity"] = .string(counted) }
        return .object(payload)
    }

    private func load() async {
        await loader.load { try await model.get("/recovery") }
    }
}

/// What is on the shelf after a restore. The ingredient, the amount, its unit and what recording it
/// does are together until the last tap.
private struct RecoveryCountSheet: View {
    @StateObject private var runner = ActionRunner()
    let balance: RecoveryStatus.Balance
    let send: (String) async throws -> Void
    let done: () -> Void
    @State private var amount = ""

    var body: some View {
        FormSheet(title: String(localized: "Count"), confirmTitle: String(localized: "Record count"), confirmDisabled: Quantity.parseInput(amount) == nil,
                  staysPut: true, runner: runner, confirm: submit) {
            FormSection {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    TextField("Amount", text: $amount)
                        .keyboardType(.decimalPad)
                        .accessibilityLabel(Text("Amount in \(Quantity.unitLabel(balance.baseUnit))"))
                        .accessibilityIdentifier("recovery-amount")
                    Text(Quantity.unitLabel(balance.baseUnit)).foregroundStyle(Color.quiet).accessibilityHidden(true)
                }
            } header: {
                // In the title a long name would be cut between the two buttons.
                VStack(alignment: .leading, spacing: 4) {
                    Text(balance.name).font(.headline).foregroundStyle(Color.primary)
                    Text("What is actually on the shelf")
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("recovery-ingredient")
            } footer: {
                Text(OwnerWords.recoveryCount(typed: amount, restored: balance.onHand, unit: balance.baseUnit))
                    .foregroundStyle(!amount.isEmpty && Quantity.parseInput(amount) == nil ? Color.statusCritical : Color.quiet)
                    .accessibilityIdentifier("recovery-effect")
            }
        }
    }

    private func submit() async -> Bool {
        guard let quantity = Quantity.parseInput(amount) else { return false }
        let ok = await runner.run("count") { try await send(quantity) }
        if ok { done() }
        return ok
    }
}
