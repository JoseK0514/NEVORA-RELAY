import SwiftUI

// MARK: - POS connection

/// The POS connection, saying exactly how far it has been proven: connected, mapped, verified or degraded.
struct IntegrationScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<IntegrationStatus>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var choices: ProviderLocations?
    @State private var connecting = false
    @State private var confirmDisconnect = false
    @State private var disconnectReason = ""

    var body: some View {
        LoadedContent(loader: loader, retry: load) { status in
            List {
                if let connection = status.connection {
                    Section {
                        HStack {
                            Text(connection.displayName).font(.headline)
                            Spacer()
                            IntegrationBadge(status: connection.status)
                        }
                        Text(statusExplanation(connection.status)).font(.subheadline).foregroundStyle(.secondary)
                        if let name = connection.externalLocationName {
                            ValueRow(label: String(localized: "POS location"), value: name)
                        }
                        if let at = connection.lastEventAt {
                            ValueRow(label: String(localized: "Last event received"), value: Format.dateTime(at, timeZone: workspace.timeZone))
                        }
                        if let at = connection.lastAppliedAt {
                            ValueRow(label: String(localized: "Last ticket applied"), value: Format.dateTime(at, timeZone: workspace.timeZone))
                        }
                        if let at = connection.lastReconciledAt {
                            ValueRow(label: String(localized: "Last full check"), value: Format.dateTime(at, timeZone: workspace.timeZone))
                        }
                        if let error = connection.lastError {
                            Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Color.statusWarning)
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
                    if let intake = status.intake {
                        Section("Events from the POS") {
                            ValueRow(label: String(localized: "Applied"), value: "\(intake.applied)")
                            ValueRow(label: String(localized: "Repeated deliveries ignored"), value: "\(intake.duplicate)")
                            ValueRow(label: String(localized: "Out-of-date deliveries ignored"), value: "\(intake.stale)")
                            ValueRow(label: String(localized: "Waiting"), value: "\(intake.pending)")
                            ValueRow(label: String(localized: "Failed"), value: "\(intake.failed)", tone: intake.failed > 0 ? .critical : .neutral)
                        }
                    }
                    if workspace.canAny(["pos.manage", "exceptions.manage"]) {
                        Section {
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
                            Text("Asks the POS for every order changed since the last check and applies anything that was missed.")
                        }
                    }
                    if !status.failedWork.isEmpty {
                        Section("Failed work") {
                            ForEach(status.failedWork) { job in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(Format.humanize(job.type)).font(.headline)
                                    if let error = job.lastError { Text(error).font(.subheadline) }
                                    Text("Tried \(job.attempts) of \(job.maxAttempts) times").font(.caption).foregroundStyle(.secondary)
                                    if workspace.can("exceptions.manage") {
                                        Button("Try again") {
                                            Task {
                                                await runner.run("retry-\(job.id)") { try await model.command("pos.retryJob", ["jobId": .string(job.id)]) }
                                                await load()
                                            }
                                        }
                                        .buttonStyle(.bordered)
                                        .frame(minHeight: 44)
                                    }
                                }
                            }
                        }
                    }
                    if !status.recentEvents.isEmpty {
                        Section("Recent events") {
                            ForEach(status.recentEvents) { event in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(Format.humanize(event.eventType))" + (event.externalOrderId.map { " · \($0)" } ?? ""))
                                    Text("\(Format.humanize(event.outcome ?? event.state)) · \(Format.dateTime(event.receivedAt, timeZone: workspace.timeZone))")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                    if workspace.can("pos.manage") {
                        Section {
                            Button("Disconnect", role: .destructive) { confirmDisconnect = true }.frame(minHeight: 44)
                        }
                    }
                } else {
                    Section {
                        ContentUnavailableView {
                            Label("No POS connected", systemImage: "bolt.slash")
                        } description: {
                            Text("Tickets reach the kitchen through a POS connection.")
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
                    Section {
                        ValueRow(label: String(localized: "Provider"), value: capabilities.displayName)
                        ValueRow(label: String(localized: "Support level"), value: Format.humanize(capabilities.supportLevel))
                        ValueRow(label: String(localized: "Sends readiness back to the POS"), value: capabilities.fulfillmentWriteBack ? String(localized: "Yes") : String(localized: "No"))
                        ForEach(capabilities.limitations, id: \.self) { limitation in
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
        .managerToolbar()
        .sheet(isPresented: $connecting) {
            ConnectPOSSheet { Task { await load() } }
        }
        .alert("Disconnect the POS?", isPresented: $confirmDisconnect) {
            TextField("Reason", text: $disconnectReason)
            Button("Disconnect", role: .destructive) {
                guard let id = loader.value?.connection?.id else { return }
                let reason = disconnectReason
                Task {
                    await runner.run("disconnect") { try await model.command("pos.disconnect", ["connectionId": .string(id), "reason": .string(reason)]) }
                    await load()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("New tickets stop arriving. Give a reason of at least three letters.")
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    /// Shown until a POS location is chosen: tickets only arrive for the location picked here.
    @ViewBuilder private func locationChoice(_ connection: IntegrationStatus.Connection) -> some View {
        Section {
            if let choices {
                if choices.locations.isEmpty {
                    Text("The POS account has no locations yet.").foregroundStyle(.secondary)
                }
                ForEach(choices.locations) { location in
                    Button {
                        Task {
                            await runner.run("map-\(location.id)", success: String(localized: "POS location chosen")) {
                                try await model.command("pos.mapLocation", ["connectionId": .string(connection.id), "externalLocationId": .string(location.externalLocationId)])
                                // Bring in the menu straight away so setup can carry on.
                                try await model.command("pos.importMenu", ["connectionId": .string(connection.id)])
                            }
                            await load()
                        }
                    } label: {
                        HStack {
                            Label(location.name, systemImage: "mappin.and.ellipse")
                            Spacer()
                            if runner.isPending("map-\(location.id)") { ProgressView() }
                        }
                        .frame(minHeight: 32)
                    }
                    .disabled(runner.busy)
                    .accessibilityIdentifier("pos-location-\(location.name)")
                }
            } else {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Asking the POS for its locations…").foregroundStyle(.secondary)
                }
            }
        } header: {
            Text("Choose the POS location")
        } footer: {
            Text("Tickets from the location you choose arrive in this kitchen. Its menu is imported at the same time.")
        }
    }

    @ViewBuilder private func menuSection(_ connection: IntegrationStatus.Connection) -> some View {
        Section {
            ActionButton(title: String(localized: "Update the menu from the POS"), symbol: "arrow.down.circle", prominent: false, pending: runner.isPending("import-menu")) {
                Task {
                    await runner.run("import-menu", success: String(localized: "Menu updated")) {
                        try await model.command("pos.importMenu", ["connectionId": .string(connection.id)])
                    }
                    await load()
                }
            }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("import-menu")
        } footer: {
            Text("Adds new POS items and keeps the recipes and stations you already set.")
        }
    }

    private func statusExplanation(_ status: String) -> String {
        switch status {
        case "connected": return String(localized: "Signed in to the POS. Choose which POS location this kitchen serves.")
        case "mapped": return String(localized: "Linked to a POS location. No ticket has been received and applied yet.")
        case "verified": return String(localized: "A ticket from the POS has been received and applied.")
        case "degraded": return String(localized: "Recent events failed or stopped arriving. Tickets may be missing until this is fixed.")
        case "disconnected": return String(localized: "Not connected. New tickets are not arriving.")
        default: return Format.humanize(status)
        }
    }

    private func load() async {
        await loader.load { try await model.get("/integration") }
        // Only a connection without a chosen location needs the provider's list.
        if workspace.can("pos.manage"), let connection = loader.value?.connection, connection.externalLocationId == nil {
            choices = try? await model.get("/integration/provider-locations")
        }
    }
}

/// Connects the development simulator, maps the location and imports its menu.
struct ConnectPOSSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let done: () -> Void
    @State private var merchantId = ""
    @State private var apiKey = ""
    @State private var signingSecret = ""
    @State private var useExisting = false

    var body: some View {
        FormSheet(title: String(localized: "Connect POS"), confirmTitle: String(localized: "Connect"),
                  confirmDisabled: useExisting && (merchantId.isEmpty || apiKey.isEmpty || signingSecret.isEmpty), runner: runner, confirm: submit) {
            Section {
                ValueRow(label: String(localized: "Provider"), value: model.meta?.provider.label ?? String(localized: "Simulated POS"))
            } footer: {
                Text("This build connects to the Simulated POS only. It sends synthetic tickets through the same path a real POS would use. No real POS is contacted.")
            }
            Section {
                Toggle("Use an existing simulator merchant", isOn: $useExisting)
                if useExisting {
                    TextField("Merchant ID", text: $merchantId).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("API key", text: $apiKey)
                    SecureField("Signing secret", text: $signingSecret)
                }
            } footer: {
                Text(useExisting ? String(localized: "Credentials are stored encrypted on the server and never shown again.") : String(localized: "A new synthetic merchant with a sample menu is created for this location."))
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
        let ok = await runner.run("connect", success: String(localized: "POS connected")) {
            let receipt = try await model.command("pos.connect", .object(payload))
            guard let connectionId = receipt.result["connectionId"]?.stringValue else { return }
            // One POS location: map it and bring in its menu so setup can continue.
            if let locations = receipt.result["locations"]?.arrayValue, locations.count == 1,
               let externalId = locations[0]["externalLocationId"]?.stringValue {
                try await model.command("pos.mapLocation", ["connectionId": .string(connectionId), "externalLocationId": .string(externalId)])
                try await model.command("pos.importMenu", ["connectionId": .string(connectionId)])
            }
        }
        if ok { done() }
        return ok
    }
}

// MARK: - Exceptions

struct ExceptionsScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<ExceptionList>()
    let workspace: Workspace
    @State private var status = "open"
    @State private var resolving: ExceptionList.Item?

    private struct Trigger: Equatable {
        let change: Int
        let status: String
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            List {
                Section {
                    Picker("Show", selection: $status) {
                        Text("Open").tag("open")
                        Text("Resolved").tag("resolved")
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("exceptions-filter")
                }
                if list.exceptions.isEmpty {
                    Section {
                        Label(status == "open" ? "Nothing needs attention" : "Nothing has been resolved yet", systemImage: "checkmark.circle")
                            .foregroundStyle(.secondary)
                    }
                }
                ForEach(list.exceptions) { item in
                    Section {
                        Text(item.summary)
                        ValueRow(label: String(localized: "Raised"), value: Format.dateTime(item.createdAt, timeZone: workspace.timeZone))
                        if let orderId = item.orderId, let reference = item.orderReference, workspace.can("orders.view") {
                            NavigationLink("Open order #\(reference)") { OrderDetailScreen(workspace: workspace, orderId: orderId) }
                        }
                        if item.status == "open" {
                            if workspace.can("exceptions.manage") {
                                Button("Resolve…") { resolving = item }
                                    .frame(minHeight: 44)
                                    .accessibilityIdentifier("resolve-exception")
                            }
                        } else {
                            ValueRow(label: String(localized: "Resolution"), value: Format.humanize(item.resolution ?? item.status))
                            if let note = item.resolutionNote { ValueRow(label: String(localized: "Note"), value: note) }
                            if let by = item.resolvedBy, let at = item.resolvedAt {
                                ValueRow(label: String(localized: "Resolved by"), value: "\(by) · \(Format.dateTime(at, timeZone: workspace.timeZone))")
                            }
                        }
                    } header: {
                        Text(Format.humanize(item.type.lowercased()))
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Exceptions")
        .managerToolbar()
        .sheet(item: $resolving) { item in
            ResolveExceptionSheet(item: item) { Task { await load() } }
        }
        .task(id: Trigger(change: live.changeCount, status: status)) { await load() }
    }

    private func load() async {
        await loader.load { try await model.get("/exceptions", query: ["status": status]) }
    }
}

struct ResolveExceptionSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let item: ExceptionList.Item
    let done: () -> Void
    @State private var resolution = "fixed"
    @State private var note = ""

    var body: some View {
        FormSheet(title: String(localized: "Resolve"), confirmTitle: String(localized: "Resolve"),
                  confirmDisabled: note.trimmingCharacters(in: .whitespaces).count < 3, runner: runner, confirm: submit) {
            Section { Text(item.summary) }
            Section {
                Picker("Outcome", selection: $resolution) {
                    Text("Fixed the cause").tag("fixed")
                    Text("Accepted as is").tag("accepted")
                    Text("Not a problem").tag("dismissed")
                }
                .pickerStyle(.inline)
                TextField("What was done", text: $note, axis: .vertical)
                    .lineLimit(2 ... 4)
                    .accessibilityIdentifier("resolution-note")
            } footer: {
                Text("The outcome and note stay in the resolution history.")
            }
        }
    }

    private func submit() async -> Bool {
        let ok = await runner.run("resolve", success: String(localized: "Resolved")) {
            try await model.command("exceptions.resolve", [
                "exceptionId": .string(item.id), "resolution": .string(resolution), "note": .string(note.trimmingCharacters(in: .whitespaces)),
            ])
        }
        if ok { done() }
        return ok
    }
}

// MARK: - Audit

struct AuditScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var loader = Loader<AuditLog>()
    let workspace: Workspace

    var body: some View {
        LoadedContent(loader: loader, retry: load) { log in
            List {
                if log.events.isEmpty {
                    ContentUnavailableView("No activity recorded", systemImage: "doc.text.magnifyingglass")
                }
                ForEach(log.events) { event in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(Format.humanize(event.action)).font(.headline)
                        Text([event.actor, event.device, Format.dateTime(event.at, timeZone: workspace.timeZone)].compactMap { $0 }.joined(separator: " · "))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        if let reason = event.reason { Text("Reason: \(reason)").font(.subheadline) }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Audit log")
        .managerToolbar()
        .task { await load() }
    }

    private func load() async {
        await loader.load { try await model.get("/audit", query: ["limit": "100"]) }
    }
}

// MARK: - Daily review

struct DailyReviewScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var loader = Loader<DailyReview>()
    let workspace: Workspace
    @State private var serviceDay: String?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { review in
            List {
                Section {
                    HStack {
                        Button {
                            shift(review.serviceDay, by: -1)
                        } label: {
                            Label("Previous day", systemImage: "chevron.left").labelStyle(.iconOnly)
                        }
                        .frame(minWidth: 44, minHeight: 44)
                        Spacer()
                        VStack {
                            Text(Format.serviceDay(review.serviceDay)).font(.headline)
                            if review.isToday { Text("Today so far").font(.caption).foregroundStyle(.secondary) }
                        }
                        .accessibilityElement(children: .combine)
                        Spacer()
                        Button {
                            shift(review.serviceDay, by: 1)
                        } label: {
                            Label("Next day", systemImage: "chevron.right").labelStyle(.iconOnly)
                        }
                        .frame(minWidth: 44, minHeight: 44)
                        .disabled(review.isToday)
                    }
                    .buttonStyle(.borderless)
                } footer: {
                    Text("A service day runs from \(review.window.cutoff) to \(review.window.cutoff) (\(review.window.timezone)).")
                }
                Section("Kitchen") {
                    ValueRow(label: String(localized: "Orders"), value: "\(review.kitchen.orders)")
                    ValueRow(label: String(localized: "Handoffs"), value: "\(review.kitchen.handoffs)")
                    ValueRow(label: String(localized: "Portions started"), value: "\(review.kitchen.portionsStarted)")
                    ValueRow(label: String(localized: "Remakes"), value: "\(review.kitchen.remakes)")
                    ValueRow(label: String(localized: "Replacement runs"), value: "\(review.kitchen.replacementRuns)")
                    ValueRow(label: String(localized: "Cancelled orders"), value: "\(review.kitchen.canceledOrders)")
                    if let seconds = review.kitchen.averagePrepSeconds {
                        ValueRow(label: String(localized: "Average start to ready"), value: Format.elapsed(since: Date(timeIntervalSinceNow: -Double(seconds))))
                    }
                }
                Section {
                    if review.usage.isEmpty { Text("No stock moved.").foregroundStyle(.secondary) }
                    ForEach(review.usage) { usage in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(usage.name).font(.headline)
                            Text("Used \(Quantity.display(usage.consumed, unit: usage.baseUnit)) · received \(Quantity.display(usage.received, unit: usage.baseUnit)) · spoiled \(Quantity.display(usage.spoiled, unit: usage.baseUnit)) · adjusted \(Quantity.display(usage.adjusted, unit: usage.baseUnit))")
                                .font(.subheadline)
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Stock")
                }
                Section("Prepared food not served") {
                    if review.preparedFood.dispositions.isEmpty, review.preparedFood.unclassified == 0 {
                        Text("None.").foregroundStyle(.secondary)
                    }
                    ForEach(review.preparedFood.dispositions, id: \.classification) { entry in
                        ValueRow(label: Format.humanize(entry.classification), value: "\(entry.portions)")
                    }
                    if review.preparedFood.unclassified > 0 {
                        ValueRow(label: String(localized: "Not classified yet"), value: "\(review.preparedFood.unclassified)", tone: .warning)
                    }
                }
                Section("Exceptions") {
                    ValueRow(label: String(localized: "Raised"), value: "\(review.exceptions.opened)")
                    ValueRow(label: String(localized: "Still open"), value: "\(review.exceptions.stillOpen)", tone: review.exceptions.stillOpen > 0 ? .warning : .neutral)
                }
                Section {
                    NavigationLink("Orders for this day") { OrdersScreen(workspace: workspace, serviceDay: review.serviceDay) }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Daily review")
        .managerToolbar()
        .task(id: serviceDay) { await load() }
    }

    private func shift(_ day: String, by days: Int) {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        guard let date = formatter.date(from: day), let moved = formatter.calendar.date(byAdding: .day, value: days, to: date) else { return }
        serviceDay = formatter.string(from: moved)
    }

    private func load() async {
        await loader.load { try await model.get("/daily-review", query: ["serviceDay": serviceDay]) }
    }
}

// MARK: - Export

/// Exports go through the system share sheet. Each export is recorded in the audit log.
struct ExportScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var file: SharedFile?

    private let kinds: [(String, String, String)] = [
        ("orders", String(localized: "Orders"), "list.bullet.rectangle"),
        ("stock-movements", String(localized: "Stock movements"), "shippingbox"),
        ("audit", String(localized: "Audit log"), "doc.text.magnifyingglass"),
    ]

    var body: some View {
        List {
            Section {
                ForEach(kinds, id: \.0) { kind in
                    Button {
                        Task {
                            await runner.run(kind.0) {
                                let url = try await model.download("/exports/\(kind.0)")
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
                Text("Creates a CSV file for this location and opens the share sheet. Who exported what, and when, is kept in the audit log.")
            }
        }
        .navigationTitle("Export")
        .managerToolbar()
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
                    Label("Share file", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 28)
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
    @State private var saved = false

    var body: some View {
        Form {
            Section("Location") {
                TextField("Name", text: $name).accessibilityIdentifier("location-name")
                Picker("Time zone", selection: $timezone) {
                    ForEach(TimeZone.knownTimeZoneIdentifiers, id: \.self) { Text($0.replacingOccurrences(of: "_", with: " ")).tag($0) }
                }
                .pickerStyle(.navigationLink)
            }
            Section {
                DatePicker("Service day starts at", selection: $cutoff, displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, TimeZone(identifier: "UTC")!)
            } footer: {
                Text("Orders placed after midnight but before this time count toward the previous day.")
            }
            Section {
                ActionButton(title: String(localized: "Save"), pending: runner.isPending("save"), disabled: name.trimmingCharacters(in: .whitespaces).isEmpty) {
                    Task {
                        saved = await runner.run("save", success: String(localized: "Settings saved")) {
                            try await model.command("config.updateLocation", [
                                "name": .string(name.trimmingCharacters(in: .whitespaces)), "timezone": .string(timezone), "serviceDayCutoff": .string(cutoffText),
                            ])
                        }
                        if saved { await model.reloadSession() }
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("save-settings")
                if saved { Label("Saved", systemImage: "checkmark.circle.fill").foregroundStyle(Color.statusGood) }
            }
            Section("About this build") {
                ValueRow(label: String(localized: "Environment"), value: model.environmentLabel ?? "—")
                ValueRow(label: String(localized: "POS provider"), value: model.meta?.provider.label ?? "—")
                ValueRow(label: String(localized: "Data"), value: model.session?.environment.synthetic == true ? String(localized: "Synthetic test data") : String(localized: "Live"))
            }
        }
        .navigationTitle("Location settings")
        .managerToolbar()
        .onAppear {
            name = workspace.location.name
            timezone = workspace.location.timezone
            let parts = workspace.location.serviceDayCutoff.split(separator: ":").compactMap { Int($0) }
            if parts.count >= 2 { cutoff = Date(timeIntervalSince1970: TimeInterval(parts[0] * 3600 + parts[1] * 60)) }
        }
        .actionFeedback(runner)
    }

    private var cutoffText: String {
        let seconds = Int(cutoff.timeIntervalSince1970) % 86400
        return String(format: "%02d:%02d", seconds / 3600, (seconds % 3600) / 60)
    }
}

// MARK: - Recovery

/// After a restore from backup, each open order and stock balance is reviewed before work resumes.
struct RecoveryScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<RecoveryStatus>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var counting: RecoveryStatus.Balance?
    @State private var counted = ""

    var body: some View {
        LoadedContent(loader: loader, retry: load) { status in
            List {
                if let recovery = status.recoveryCase, recovery.status == "open" {
                    Section {
                        Label("This location was restored from a backup.", systemImage: "cross.case.fill").foregroundStyle(Color.statusCritical)
                        Text("Anything done after the backup was taken may be missing. Confirm each order and stock balance below, then resume.")
                            .font(.subheadline)
                        ValueRow(label: String(localized: "Restored"), value: Format.dateTime(recovery.openedAt, timeZone: workspace.timeZone))
                        ValueRow(label: String(localized: "Authority"), value: String(localized: "Epoch \(recovery.oldEpoch) → \(recovery.newEpoch)"))
                    }
                    Section("Orders to confirm") {
                        if status.orders.isEmpty { Label("All confirmed", systemImage: "checkmark.circle").foregroundStyle(.secondary) }
                        ForEach(status.orders) { order in
                            VStack(alignment: .leading, spacing: 6) {
                                Text("#\(order.displayReference) · \(Format.humanize(order.kitchenState))").font(.headline)
                                Button("Confirm this is the real state") {
                                    Task { await decide(recovery.id, "order", order.id, "confirm_state", nil) }
                                }
                                .buttonStyle(.bordered)
                                .frame(minHeight: 44)
                                .disabled(runner.busy)
                            }
                        }
                    }
                    Section("Stock to confirm") {
                        if status.balances.isEmpty { Label("All confirmed", systemImage: "checkmark.circle").foregroundStyle(.secondary) }
                        ForEach(status.balances) { balance in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(balance.name).font(.headline)
                                Text("Restored balance: \(Quantity.display(balance.onHand, unit: balance.baseUnit)) on hand").font(.subheadline).monospacedDigit()
                                HStack {
                                    Button("Accept") { Task { await decide(recovery.id, "stock", balance.ingredientId, "accept_balance", nil) } }
                                    Button("Enter a count") {
                                        counted = ""
                                        counting = balance
                                    }
                                }
                                .buttonStyle(.bordered)
                                .frame(minHeight: 44)
                                .disabled(runner.busy)
                            }
                        }
                    }
                    if workspace.canAny(["business.manage", "exceptions.manage"]) {
                        Section {
                            ActionButton(title: String(localized: "Resume service"), symbol: "play.fill", pending: runner.isPending("resume"),
                                         disabled: !status.orders.isEmpty || !status.balances.isEmpty) {
                                Task {
                                    await runner.run("resume", success: String(localized: "Service resumed")) {
                                        try await model.command("recovery.resume", ["caseId": .string(recovery.id), "note": "Reviewed after restore"])
                                    }
                                    await load()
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
                        Text("If this location is ever restored from a backup, the orders and stock to review appear here.")
                    }
                }
                if let decisions = status.decisions, !decisions.isEmpty {
                    Section("Decisions recorded") {
                        ForEach(Array(decisions.enumerated()), id: \.offset) { _, decision in
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(Format.humanize(decision.subjectType)) · \(Format.humanize(decision.decision))")
                                Text("\(decision.actor ?? "—") · \(Format.dateTime(decision.at, timeZone: workspace.timeZone)) · \(decision.note)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Recovery")
        .managerToolbar()
        .alert("Counted amount", isPresented: Binding(get: { counting != nil }, set: { if !$0 { counting = nil } }), presenting: counting) { balance in
            TextField("Amount in \(Quantity.unitLabel(balance.baseUnit))", text: $counted).keyboardType(.decimalPad)
            Button("Save") {
                guard let value = Quantity.parseInput(counted), let caseId = loader.value?.recoveryCase?.id else { return }
                Task { await decide(caseId, "stock", balance.ingredientId, "set_counted", value) }
            }
            Button("Cancel", role: .cancel) {}
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    private func decide(_ caseId: String, _ type: String, _ id: String, _ decision: String, _ counted: String?) async {
        var payload: [String: JSONValue] = [
            "caseId": .string(caseId), "subjectType": .string(type), "subjectId": .string(id), "decision": .string(decision), "note": "Reviewed after restore",
        ]
        if let counted { payload["countedQuantity"] = .string(counted) }
        await runner.run("decide-\(id)") { try await model.command("recovery.decide", .object(payload)) }
        await load()
    }

    private func load() async {
        await loader.load { try await model.get("/recovery") }
    }
}
