import SwiftUI

/// Another location of the same restaurant. It starts empty, with its own stations, menu, stock,
/// tickets, devices and team. Once it exists the app opens it: every screen is made anew for the
/// new location, so nothing of the first one is left on them.
struct AddLocationScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var name = ""
    @State private var timezone: String
    @State private var cutoff: Date

    /// Most second locations are in the same city and keep the same hours, so the form starts there.
    init(workspace: Workspace) {
        _timezone = State(initialValue: workspace.location.timezone)
        let parts = workspace.location.serviceDayCutoff.split(separator: ":").compactMap { Int($0) }
        let seconds = parts.count >= 2 ? parts[0] * 3600 + parts[1] * 60 : 4 * 3600
        _cutoff = State(initialValue: Date(timeIntervalSince1970: TimeInterval(seconds)))
    }

    private var cleanName: String { name.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        Form {
            FormSection {
                TextField("Name, e.g. Harbor branch", text: $name)
                    .properName()
                    .accessibilityIdentifier("new-location-name")
            } footer: {
                Text("The new location starts empty, with its own menu, stations, stock, devices and team. Nothing changes at the others.")
            }
            FormSection {
                NavigationLink {
                    TimeZonePicker(selection: $timezone)
                } label: {
                    ValueRow(label: String(localized: "Time zone"), value: timezone.replacingOccurrences(of: "_", with: " "))
                }
                .accessibilityIdentifier("new-location-timezone")
                DatePicker("Service day starts at", selection: $cutoff, displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, ServiceDay.utc)
            } footer: {
                Text("Orders placed after midnight but before this time count toward the previous day. You can change both later.")
            }
            FormSection {
                ActionButton(title: String(localized: "Add location"), symbol: "plus", pending: runner.isPending("add-location"), disabled: cleanName.isEmpty) {
                    Task {
                        await runner.run("add-location") {
                            try await model.createLocation(name: cleanName, timezone: timezone, cutoff: cutoffText)
                        }
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("create-location")
            } footer: {
                Text("Relay opens the new location when it is ready. Go back to this one under Setup, then Switch location.")
            }
        }
        .navigationTitle("Add location")
        .navigationBarTitleDisplayMode(.inline)
        .managerToolbar()
        .actionFeedback(runner)
    }

    private var cutoffText: String {
        let seconds = Int(cutoff.timeIntervalSince1970) % 86400
        return String(format: "%02d:%02d", seconds / 3600, (seconds % 3600) / 60)
    }
}
