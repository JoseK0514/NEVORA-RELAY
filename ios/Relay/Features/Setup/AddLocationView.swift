import SwiftUI

/// Another location of the same restaurant. It starts empty, with its own stations, menu, stock,
/// tickets, devices and team. Once it exists the app opens it: every screen is made anew for the
/// new location, so nothing of the first one is left on them.
struct AddLocationScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    private let workspace: Workspace
    @State private var name = ""
    @State private var timezone: String
    @State private var cutoff: Date
    @FocusState private var typing: Bool

    /// Most second locations are in the same city and keep the same hours, so the form starts there.
    init(workspace: Workspace) {
        self.workspace = workspace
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
                    .focused($typing)
                    .accessibilityIdentifier("new-location-name")
            } footer: {
                Text("A new location of \(workspace.businessName). It starts empty.")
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
                Text("Earlier orders count toward the day before.")
            }
            FormSection {
                ActionButton(title: String(localized: "Add location"), symbol: "plus", pending: runner.isPending("add-location"), disabled: cleanName.isEmpty) {
                    // The page goes away with its field; a keyboard left open would cover the tabs of the new location.
                    typing = false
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
                Text("To come back to this location, open Setup, then Switch location.")
            }
        }
        .navigationTitle("Add location")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
    }

    private var cutoffText: String {
        let seconds = Int(cutoff.timeIntervalSince1970) % 86400
        return String(format: "%02d:%02d", seconds / 3600, (seconds % 3600) / 60)
    }
}
