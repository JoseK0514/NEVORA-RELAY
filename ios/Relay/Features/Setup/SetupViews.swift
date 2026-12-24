import SwiftUI

/// A new owner names the business and its first location. Businesses and locations are separate:
/// a business can gain locations later without being rebuilt.
struct CreateRestaurantView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var businessName = ""
    @State private var locationName = ""
    @State private var timezone = TimeZone.current.identifier
    @State private var cutoff = Date(timeIntervalSince1970: 4 * 3600)

    private var valid: Bool {
        !businessName.trimmingCharacters(in: .whitespaces).isEmpty && !locationName.trimmingCharacters(in: .whitespaces).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Business name", text: $businessName).accessibilityIdentifier("business-name")
                    TextField("First location, e.g. Main kitchen", text: $locationName).accessibilityIdentifier("location-name")
                } header: {
                    Text("Your restaurant")
                }
                Section {
                    Picker("Time zone", selection: $timezone) {
                        ForEach(TimeZone.knownTimeZoneIdentifiers, id: \.self) { Text($0.replacingOccurrences(of: "_", with: " ")).tag($0) }
                    }
                    .pickerStyle(.navigationLink)
                    DatePicker("Service day starts at", selection: $cutoff, displayedComponents: .hourAndMinute)
                        .environment(\.timeZone, TimeZone(identifier: "UTC")!)
                } footer: {
                    Text("Orders placed after midnight but before this time count toward the previous day. You can change both later.")
                }
                Section {
                    ActionButton(title: String(localized: "Create restaurant"), pending: runner.isPending("create"), disabled: !valid) {
                        Task {
                            await runner.run("create") {
                                try await model.createRestaurant(businessName: businessName.trimmingCharacters(in: .whitespaces),
                                                                 locationName: locationName.trimmingCharacters(in: .whitespaces),
                                                                 timezone: timezone, cutoff: cutoffText)
                            }
                        }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("create-restaurant")
                }
                Section {
                    Button("Sign out") { Task { await model.signOut() } }.frame(minHeight: 44)
                }
            }
            .navigationTitle("Set up")
            .toolbar {
                if let label = model.environmentLabel {
                    ToolbarItem(placement: .topBarTrailing) { EnvironmentBadge(label: label) }
                }
            }
            .actionFeedback(runner)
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
    @StateObject private var loader = Loader<SetupProgress>()
    let workspace: Workspace
    @State private var connecting = false

    var body: some View {
        LoadedContent(loader: loader, retry: load) { setup in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        ProgressView(value: Double(setup.completedCount), total: Double(max(setup.steps.count, 1)))
                            .accessibilityLabel(Text("Setup progress"))
                            .accessibilityValue(Text("\(setup.completedCount) of \(setup.steps.count) steps done"))
                        Text(setup.complete ? String(localized: "Setup is complete. The kitchen is ready for tickets.") : String(localized: "\(setup.completedCount) of \(setup.steps.count) steps done"))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("setup-progress")
                    }
                }
                Section {
                    ForEach(setup.steps) { step in
                        stepRow(step, isNext: step.key == setup.nextStep)
                    }
                } footer: {
                    Text("You can leave at any point. Progress is saved as you go.")
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Setup checklist")
        .managerToolbar()
        .sheet(isPresented: $connecting) {
            ConnectPOSSheet { Task { await load() } }
        }
        .task(id: live.changeCount) { await load() }
    }

    @ViewBuilder private func stepRow(_ step: SetupProgress.Step, isNext: Bool) -> some View {
        let label = HStack(alignment: .top, spacing: 12) {
            Image(systemName: step.done ? "checkmark.circle.fill" : (isNext ? "arrow.right.circle.fill" : "circle"))
                .foregroundStyle(step.done ? Color.statusGood : (isNext ? Color.accentColor : Color.secondary))
                .font(.title3)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(step.title).font(.headline).foregroundStyle(.primary)
                Text(step.detail).font(.subheadline).foregroundStyle(.secondary)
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
        case "ingredients": InventoryScreen(workspace: workspace)
        case "recipes": RecipesScreen(workspace: workspace)
        case "mapping": MenuRoutingScreen(workspace: workspace)
        case "team": TeamScreen(workspace: workspace)
        case "device": DevicesScreen(workspace: workspace)
        default: LocationSettingsScreen(workspace: workspace)
        }
    }

    private func load() async {
        await loader.load { try await model.get("/setup") }
    }
}
