import SwiftUI

/// A new owner names the business and its first location. Businesses and locations are separate:
/// a business can gain locations later without being rebuilt.
struct CreateRestaurantView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    /// The first screen of a new account also offers the demo. Opened from the demo it is a sheet.
    var offersDemo = true
    @StateObject private var runner = ActionRunner()
    @State private var businessName = ""
    @State private var locationName = ""
    @State private var timezone = TimeZone.current.identifier
    @State private var cutoff = Date(timeIntervalSince1970: 4 * 3600)
    @State private var confirmSignOut = false

    private var valid: Bool {
        !businessName.trimmingCharacters(in: .whitespaces).isEmpty && !locationName.trimmingCharacters(in: .whitespaces).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                FormSection {
                    TextField("Business name", text: $businessName).properName().accessibilityIdentifier("business-name")
                    TextField("First location, e.g. Main kitchen", text: $locationName).properName().accessibilityIdentifier("location-name")
                } header: {
                    Text("Your restaurant")
                }
                FormSection {
                    NavigationLink {
                        TimeZonePicker(selection: $timezone)
                    } label: {
                        ValueRow(label: String(localized: "Time zone"), value: timezone.replacingOccurrences(of: "_", with: " "))
                    }
                    DatePicker("Service day starts at", selection: $cutoff, displayedComponents: .hourAndMinute)
                        .environment(\.timeZone, ServiceDay.utc)
                } footer: {
                    Text("Earlier orders count toward the day before.")
                }
                FormSection {
                    ActionButton(title: String(localized: "Create restaurant"), pending: runner.isPending("create"), disabled: !valid) {
                        Task {
                            await runner.run("create") {
                                try await model.createRestaurant(businessName: businessName.trimmingCharacters(in: .whitespaces),
                                                                 locationName: locationName.trimmingCharacters(in: .whitespaces),
                                                                 timezone: timezone, cutoff: cutoffText) {
                                    // As a sheet it closes first: the place under it is about to change, and would leave it open and empty.
                                    if !offersDemo {
                                        dismiss()
                                        await afterTheSlide {}
                                    }
                                }
                            }
                        }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("create-restaurant")
                }
                if offersDemo {
                    OpenDemoSection(runner: runner)
                    FormSection {
                        NavigationLink("My account") { MyAccountScreen() }
                            .accessibilityIdentifier("my-account")
                        Button("Sign out") {
                            // Nothing typed is kept after signing out, so ask first once there is something to lose.
                            if businessName.isEmpty, locationName.isEmpty {
                                Task { await model.signOut() }
                            } else {
                                confirmSignOut = true
                            }
                        }
                        .frame(minHeight: 44)
                    }
                }
            }
            .confirmationDialog("Sign out without creating the restaurant?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await model.signOut() } }
                Button("Keep editing", role: .cancel) {}
            } message: {
                Text("What you typed here isn’t saved.")
            }
            .navigationTitle("Set up")
            .toolbar {
                if !offersDemo {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }.disabled(runner.busy)
                    }
                }
            }
            .actionFeedback(runner)
            // Not while the answer is on its way: it could no longer be shown.
            .interactiveDismissDisabled(runner.busy)
        }
    }

    private var cutoffText: String {
        let seconds = Int(cutoff.timeIntervalSince1970) % 86400
        return String(format: "%02d:%02d", seconds / 3600, (seconds % 3600) / 60)
    }
}

/// Setup progress lives on the server, so it survives closing the app and continues on any device.
struct SetupScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<SetupProgress>("/setup")
    @StateObject private var feedback = ActionRunner()
    let workspace: Workspace
    @State private var connecting = false

    var body: some View {
        LoadedContent(loader: loader, retry: load) { setup in
            List {
                FormSection {
                    VStack(alignment: .leading, spacing: 8) {
                        ProgressView(value: Double(setup.completedCount), total: Double(max(setup.steps.count, 1)))
                            .accessibilityLabel(Text("Setup progress"))
                            .accessibilityValue(Text("\(setup.completedCount) of \(setup.steps.count) steps done"))
                        Text(Self.summary(setup))
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                            .accessibilityIdentifier("setup-progress")
                    }
                }
                ForEach(setup.parts) { part in
                    FormSection {
                        ForEach(part.steps) { step in
                            stepRow(step, isNext: step.key == setup.nextStep)
                        }
                    } header: {
                        NameAndMore {
                            Text(Self.partTitle(part))
                        } more: {
                            if part.done {
                                Label("Done", systemImage: "checkmark.circle.fill").labelStyle(.titleAndIcon).foregroundStyle(Color.statusGood)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("setup-part-\(part.key)")
                    } footer: {
                        if part.key != "kitchen" { Text("An item without a recipe still goes to the kitchen.") }
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Setup checklist")
        .sheet(isPresented: $connecting) {
            ConnectPOSSheet { outcome in
                switch outcome {
                case .ready:
                    feedback.confirm(String(localized: "POS connected and menu imported"))
                case .needsLocation, .locationNotChosen:
                    feedback.confirm(String(localized: "POS connected. Next: choose its location."))
                case .menuNotImported:
                    feedback.failure = ActionRunner.Failure(
                        title: String(localized: "Location chosen. Menu not imported."),
                        message: String(localized: "The POS is connected and its location is saved. Open “Import the menu” below to try the menu again."),
                        reasons: []
                    )
                }
                Task { await load() }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    @ViewBuilder private func stepRow(_ step: SetupProgress.Step, isNext: Bool) -> some View {
        let label = HStack(alignment: .top, spacing: 12) {
            Image(systemName: step.done ? "checkmark.circle.fill" : (isNext ? "arrow.right.circle.fill" : "circle"))
                .foregroundStyle(step.done ? Color.statusGood : (isNext ? Color.accentColor : Color.quiet))
                .font(.title3)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(step.title).font(.headline).foregroundStyle(.primary)
                if isNext { Text("Next step").font(.subheadline.weight(.semibold)).foregroundStyle(Color.accentColor).accessibilityHidden(true) }
                if let detail = Self.detail(step) { Text(detail).font(.subheadline).foregroundStyle(Color.quiet) }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(step.done ? Text("Done") : (isNext ? Text("Next step") : Text("Not done")))

        if step.key == "pos_connect", !step.done {
            Button { connecting = true } label: { label }
                .accessibilityIdentifier("setup-\(step.key)")
        } else {
            NavigationLink { destination(step.key) } label: { label }
                .accessibilityIdentifier("setup-\(step.key)")
        }
    }

    @ViewBuilder private func destination(_ key: String) -> some View {
        switch key {
        case "pos_connect", "pos_map", "menu": IntegrationScreen(workspace: workspace)
        case "stations": StationsScreen(workspace: workspace)
        case "routing": CategoryRoutingScreen(workspace: workspace)
        case "test_ticket": TestTicketScreen(workspace: workspace)
        case "recipes": BestSellersScreen(workspace: workspace)
        case "opening_count": OpeningCountScreen(workspace: workspace)
        case "team": TeamScreen(workspace: workspace)
        case "device": DevicesScreen(workspace: workspace)
        default: LocationSettingsScreen(workspace: workspace)
        }
    }

    /// One line for where setup stands: the kitchen first, then stock.
    static func summary(_ setup: SetupProgress) -> String {
        if setup.complete { return String(localized: "Setup is complete. The kitchen is live and stock is being tracked.") }
        if setup.kitchenLive { return String(localized: "The kitchen is live. Stock is next: \(setup.completedCount) of \(setup.steps.count) steps done.") }
        return String(localized: "\(setup.completedCount) of \(setup.steps.count) steps done")
    }

    /// What is there already. "0 of 14" says no more than the open circle, and the hour is written as on this device.
    static func detail(_ step: SetupProgress.Step) -> String? {
        guard !step.detail.isEmpty, !step.detail.hasPrefix("0 ") else { return nil }
        // Done or not says it all. The POS screen has the rest.
        if step.key == "pos_connect" || step.key == "pos_map" { return nil }
        guard step.key == "location", let hour = step.detail.range(of: "[0-9]{2}:[0-9]{2}", options: .regularExpression) else { return step.detail }
        return step.detail.replacingCharacters(in: hour, with: Format.clockTime(String(step.detail[hour])))
    }

    static func partTitle(_ part: SetupProgress.Part) -> String {
        switch part.key {
        case "kitchen": String(localized: "Part 1 · The kitchen is live")
        case "stock": String(localized: "Part 2 · Every ingredient accounted for")
        default: part.title
        }
    }

    private func load() async {
        await loader.load { try await model.get("/setup") }
    }
}
