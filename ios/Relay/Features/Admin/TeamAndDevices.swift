import SwiftUI

enum PermissionText {
    static func label(_ permission: String) -> String {
        switch permission {
        case "business.manage": return String(localized: "Manage the business")
        case "team.manage": return String(localized: "Invite people and change access")
        case "devices.manage": return String(localized: "Pair and remove devices")
        case "pos.manage": return String(localized: "Connect and manage the POS")
        case "config.manage": return String(localized: "Change stations, routing and settings")
        case "recipes.manage": return String(localized: "Publish recipes")
        case "inventory.view": return String(localized: "See stock")
        case "inventory.manage": return String(localized: "Receive stock, record spoilage and count")
        case "inventory.correct": return String(localized: "Finalize counts and reverse stock entries")
        case "kitchen.view": return String(localized: "See the whole kitchen")
        case "kitchen.work": return String(localized: "Start and finish tickets")
        case "expedite.view": return String(localized: "See the pass")
        case "kitchen.handoff": return String(localized: "Hand off orders")
        case "kitchen.resolve": return String(localized: "Decide on changed items")
        case "kitchen.remake": return String(localized: "Order remakes and replacement runs")
        case "orders.view": return String(localized: "See orders and history")
        case "exceptions.manage": return String(localized: "Resolve exceptions")
        case "audit.view": return String(localized: "See the audit log")
        case "export.run": return String(localized: "Export records")
        case "diagnostics.view": return String(localized: "See diagnostics")
        default: return Format.humanize(permission)
        }
    }
}

/// People with access to this location, and invitations that have not been accepted yet.
struct TeamScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<Team>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var inviting = false
    @State private var code: IdentifiedText?
    @State private var editing: Team.Member?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { team in
            List {
                Section("People") {
                    ForEach(team.members) { member in
                        Button {
                            editing = member
                        } label: {
                            memberRow(member, team)
                        }
                        .disabled(member.role == "owner" || member.isYou)
                        .accessibilityIdentifier("member-\(member.displayName)")
                    }
                }
                Section {
                    if team.invitations.isEmpty {
                        Text("No open invitations.").foregroundStyle(.secondary)
                    }
                    ForEach(team.invitations) { invitation in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(invitation.displayName).font(.headline)
                            Text("\(Format.role(invitation.role)) · \(invitation.email)").font(.subheadline).foregroundStyle(.secondary)
                            Text("Code expires \(Format.dateTime(invitation.expiresAt, timeZone: workspace.timeZone)) · invited by \(invitation.createdBy)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if let reason = invitation.reason { Text("Reason: \(reason)").font(.caption).foregroundStyle(.secondary) }
                        }
                        .accessibilityElement(children: .combine)
                        .swipeActions {
                            Button("Cancel", role: .destructive) {
                                Task {
                                    await runner.run("revoke-invite") {
                                        try await model.command("access.revokeInvitation", ["invitationId": .string(invitation.id)])
                                    }
                                    await load()
                                }
                            }
                        }
                    }
                } header: {
                    Text("Invitations")
                } footer: {
                    Text("Relay doesn’t send the invitation. Give the code to the person yourself; it works once.")
                }
            }
            .refreshable { await load() }
            .sheet(isPresented: $inviting) {
                InviteSheet(team: team) { shownCode in
                    code = IdentifiedText(text: shownCode)
                    Task { await load() }
                }
            }
            .sheet(item: $editing) { member in
                MemberSheet(member: member, team: team) { Task { await load() } }
            }
        }
        .navigationTitle("Team")
        .managerToolbar()
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { inviting = true } label: { Label("Invite", systemImage: "person.badge.plus") }
                    .disabled(loader.value == nil)
                    .accessibilityIdentifier("invite-person")
            }
        }
        .sheet(item: $code) { code in
            OneTimeCodeView(title: String(localized: "Invitation code"),
                            explanation: String(localized: "Give this code to the person you invited. They enter it in Relay under “I have an invitation code”."),
                            code: code.text)
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    private func memberRow(_ member: Team.Member, _ team: Team) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(member.displayName).font(.headline).foregroundStyle(.primary)
                if member.isYou { Text("You").font(.caption).foregroundStyle(.secondary) }
                Spacer()
                StatusBadge(text: Format.role(member.role), tone: .neutral, symbol: "person.fill")
            }
            Text(member.email).font(.subheadline).foregroundStyle(.secondary)
            if let stationIds = member.stationIds, !stationIds.isEmpty {
                Text("Stations: \(stationIds.compactMap { id in team.stations.first { $0.id == id }?.label }.joined(separator: ", "))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if !member.hasPin, member.role != "support" {
                Label("No PIN yet: can’t unlock kitchen devices", systemImage: "number").font(.caption).foregroundStyle(Color.statusWarning)
            }
            if let expires = member.expiresAt {
                Label(member.expired ? String(localized: "Access ended \(Format.dateTime(expires, timeZone: workspace.timeZone))") : String(localized: "Access ends \(Format.dateTime(expires, timeZone: workspace.timeZone))"),
                      systemImage: "clock")
                    .font(.caption)
                    .foregroundStyle(member.expired ? Color.statusCritical : Color.secondary)
            }
            if let reason = member.reason { Text("Reason: \(reason)").font(.caption).foregroundStyle(.secondary) }
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        await loader.load { try await model.get("/team") }
    }
}

/// Choosing which of the server-offered permissions a person gets.
struct PermissionToggles: View {
    let allowed: [String]
    @Binding var selection: Set<String>

    var body: some View {
        ForEach(allowed, id: \.self) { permission in
            Toggle(PermissionText.label(permission), isOn: Binding(
                get: { selection.contains(permission) },
                set: { if $0 { selection.insert(permission) } else { selection.remove(permission) } }
            ))
            .accessibilityIdentifier("permission-\(permission)")
        }
    }
}

struct StationToggles: View {
    let stations: [StationRef]
    @Binding var selection: Set<String>

    var body: some View {
        ForEach(stations) { station in
            Toggle(station.label, isOn: Binding(
                get: { selection.contains(station.id) },
                set: { if $0 { selection.insert(station.id) } else { selection.remove(station.id) } }
            ))
            .accessibilityIdentifier("station-toggle-\(station.label)")
        }
    }
}

struct InviteSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let team: Team
    let done: (String) -> Void
    @State private var name = ""
    @State private var email = ""
    @State private var role = "kitchen"
    @State private var permissions: Set<String> = []
    @State private var stations: Set<String> = []
    @State private var reason = ""
    @State private var hours = 24

    private var option: Team.RoleOption? { team.roles.first { $0.role == role } }
    private var isSupport: Bool { role == "support" }

    private var valid: Bool {
        guard !name.trimmingCharacters(in: .whitespaces).isEmpty, email.contains("@") else { return false }
        if isSupport { return reason.trimmingCharacters(in: .whitespaces).count >= 3 }
        return !permissions.isEmpty
    }

    var body: some View {
        FormSheet(title: String(localized: "Invite"), confirmTitle: String(localized: "Create code"), confirmDisabled: !valid, runner: runner, confirm: submit) {
            Section {
                TextField("Name", text: $name).accessibilityIdentifier("invite-name")
                TextField("Email", text: $email)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("invite-email")
                Picker("Role", selection: $role) {
                    ForEach(team.roles, id: \.role) { Text(Format.role($0.role)).tag($0.role) }
                }
                .accessibilityIdentifier("invite-role")
            } footer: {
                Text("The email identifies the account. Relay doesn’t send anything to it.")
            }
            if isSupport {
                Section {
                    TextField("Why is this access needed?", text: $reason, axis: .vertical)
                        .accessibilityIdentifier("invite-reason")
                    Stepper("Ends after \(hours) hours", value: $hours, in: 1 ... 72)
                } header: {
                    Text("Temporary diagnostic access")
                } footer: {
                    Text("Support can see diagnostics only. The access ends on its own and is recorded in the audit log.")
                }
            } else if let option {
                Section("Can do") {
                    PermissionToggles(allowed: option.allowed, selection: $permissions)
                }
                if role == "kitchen", !team.stations.isEmpty {
                    Section {
                        StationToggles(stations: team.stations, selection: $stations)
                    } header: {
                        Text("Stations")
                    } footer: {
                        Text("Leave all off to allow every station.")
                    }
                }
            }
        }
        .onAppear { applyDefaults() }
        .onChange(of: role) { _, _ in applyDefaults() }
    }

    private func applyDefaults() {
        permissions = Set(option?.defaults ?? [])
        stations = []
    }

    private func submit() async -> Bool {
        var payload: [String: JSONValue] = [
            "displayName": .string(name.trimmingCharacters(in: .whitespaces)), "email": .string(email.trimmingCharacters(in: .whitespaces)), "role": .string(role),
        ]
        if isSupport {
            payload["reason"] = .string(reason.trimmingCharacters(in: .whitespaces))
            payload["accessHours"] = .int(hours)
        } else {
            payload["permissions"] = .array(permissions.sorted().map { .string($0) })
            if !stations.isEmpty { payload["stationIds"] = .array(stations.sorted().map { .string($0) }) }
        }
        var shown: String?
        let ok = await runner.run("invite") {
            let receipt = try await model.command("access.invite", .object(payload))
            shown = receipt.shownOnceCode
        }
        if ok, let shown { done(shown) }
        return ok
    }
}

struct MemberSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let member: Team.Member
    let team: Team
    let done: () -> Void
    @State private var permissions: Set<String> = []
    @State private var stations: Set<String> = []
    @State private var pin = ""
    @State private var confirmRemove = false
    @State private var removeReason = ""
    @Environment(\.dismiss) private var dismiss

    private var option: Team.RoleOption? { team.roles.first { $0.role == member.role } }

    var body: some View {
        FormSheet(title: member.displayName, confirmTitle: String(localized: "Save"), confirmDisabled: permissions.isEmpty, runner: runner, confirm: save) {
            Section {
                ValueRow(label: String(localized: "Role"), value: Format.role(member.role))
                ValueRow(label: String(localized: "Email"), value: member.email)
            }
            if let option {
                Section("Can do") {
                    PermissionToggles(allowed: Array(Set(option.allowed).union(member.permissions ?? [])).sorted(), selection: $permissions)
                }
            }
            if member.role == "kitchen", !team.stations.isEmpty {
                Section {
                    StationToggles(stations: team.stations, selection: $stations)
                } header: {
                    Text("Stations")
                } footer: {
                    Text("Leave all off to allow every station.")
                }
            }
            Section {
                SecureField("New PIN (4 to 8 digits)", text: $pin).keyboardType(.numberPad)
                Button("Set PIN") {
                    Task {
                        let ok = await runner.run("pin", success: String(localized: "PIN set")) {
                            try await model.command("access.setPin", ["membershipId": .string(member.membershipId), "pin": .string(pin)])
                        }
                        if ok { pin = ""; done() }
                    }
                }
                .frame(minHeight: 44)
                .disabled(pin.count < 4 || pin.count > 8 || !pin.allSatisfy(\.isNumber) || runner.busy)
            } header: {
                Text("PIN")
            } footer: {
                Text("Setting a new PIN signs this person out of any device they’re using.")
            }
            Section {
                Button("Remove access", role: .destructive) { confirmRemove = true }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("remove-access")
            } footer: {
                Text("Takes effect immediately on every device.")
            }
        }
        .onAppear {
            permissions = Set(member.permissions ?? [])
            stations = Set(member.stationIds ?? [])
        }
        .alert("Remove \(member.displayName)’s access?", isPresented: $confirmRemove) {
            TextField("Reason", text: $removeReason)
            Button("Remove", role: .destructive) {
                let reason = removeReason
                Task {
                    let ok = await runner.run("remove") {
                        try await model.command("access.revokeMember", ["membershipId": .string(member.membershipId), "reason": .string(reason)])
                    }
                    if ok { done(); dismiss() }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("They are signed out everywhere. Give a reason of at least three letters; it’s kept in the audit log.")
        }
    }

    private func save() async -> Bool {
        var payload: [String: JSONValue] = ["membershipId": .string(member.membershipId), "permissions": .array(permissions.sorted().map { .string($0) })]
        if member.role == "kitchen" { payload["stationIds"] = .array(stations.sorted().map { .string($0) }) }
        let ok = await runner.run("grant", success: String(localized: "Access updated")) {
            try await model.command("access.updateGrant", .object(payload))
        }
        if ok { done() }
        return ok
    }
}

// MARK: - Devices

struct DevicesScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<DeviceList>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var pairing = false
    @State private var code: IdentifiedText?
    @State private var revoking: DeviceList.Device?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            List {
                Section {
                    let active = list.devices.filter { $0.status == "active" }
                    if active.isEmpty {
                        Text("No devices are paired yet.").foregroundStyle(.secondary)
                    }
                    ForEach(active) { device in
                        deviceRow(device, list)
                            .swipeActions {
                                Button("Remove", role: .destructive) { revoking = device }
                            }
                            .contextMenu {
                                Button(role: .destructive) { revoking = device } label: { Label("Remove device", systemImage: "trash") }
                            }
                            .accessibilityIdentifier("device-\(device.label)")
                    }
                } header: {
                    Text("Paired devices")
                } footer: {
                    Text("Swipe a device to remove it. Removing signs it out immediately; it must be paired again to be used.")
                }
                if !list.pendingEnrollments.isEmpty {
                    Section("Waiting to be paired") {
                        ForEach(list.pendingEnrollments) { pending in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(pending.label).font(.headline)
                                Text("\(modeText(pending.mode)) · code expires \(Format.time(pending.expiresAt, timeZone: workspace.timeZone))")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
                let removed = list.devices.filter { $0.status != "active" }
                if !removed.isEmpty {
                    Section("Removed") {
                        ForEach(removed) { device in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(device.label)
                                if let at = device.revokedAt {
                                    Text("Removed \(Format.dateTime(at, timeZone: workspace.timeZone))").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .refreshable { await load() }
            .sheet(isPresented: $pairing) {
                EnrollmentSheet(stations: list.stations) { shownCode in
                    code = IdentifiedText(text: shownCode)
                    Task { await load() }
                }
            }
        }
        .navigationTitle("Devices")
        .managerToolbar()
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { pairing = true } label: { Label("Pair a device", systemImage: "plus") }
                    .disabled(loader.value == nil)
                    .accessibilityIdentifier("pair-device")
            }
        }
        .sheet(item: $code) { code in
            OneTimeCodeView(title: String(localized: "Pairing code"),
                            explanation: String(localized: "On the device to pair, open Relay, choose “Pair this device with a kitchen” and enter this code."),
                            code: code.text)
        }
        .confirmationDialog("Remove this device?", isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }), titleVisibility: .visible, presenting: revoking) { device in
            Button("Remove \(device.label)", role: .destructive) {
                Task {
                    await runner.run("revoke", success: String(localized: "Device removed")) {
                        try await model.command("access.revokeDevice", ["deviceId": .string(device.id)])
                    }
                    await load()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Anyone using it is signed out right away.")
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    private func modeText(_ mode: String) -> String {
        switch mode {
        case "station": return String(localized: "Station screen")
        case "expediter": return String(localized: "Pass screen")
        default: return String(localized: "Manager device")
        }
    }

    private func deviceRow(_ device: DeviceList.Device, _ list: DeviceList) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(device.label).font(.headline)
            let stations = device.stationIds.compactMap { id in list.stations.first { $0.id == id }?.label }
            Text(stations.isEmpty ? modeText(device.mode) : "\(modeText(device.mode)) · \(stations.joined(separator: ", "))")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            if let who = device.unlockedBy {
                Label("In use by \(who)", systemImage: "person.fill").font(.caption)
            } else {
                Label("Locked", systemImage: "lock.fill").font(.caption).foregroundStyle(.secondary)
            }
            if let seen = device.lastSeenAt {
                Text("Last seen \(Format.dateTime(seen, timeZone: workspace.timeZone))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text("Paired by \(device.enrolledBy) on \(Format.dateTime(device.enrolledAt, timeZone: workspace.timeZone))")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        await loader.load { try await model.get("/devices") }
    }
}

struct EnrollmentSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let stations: [StationRef]
    let done: (String) -> Void
    @State private var label = ""
    @State private var mode = "station"
    @State private var selected: Set<String> = []

    private var valid: Bool {
        !label.trimmingCharacters(in: .whitespaces).isEmpty && (mode != "station" || !selected.isEmpty)
    }

    var body: some View {
        FormSheet(title: String(localized: "Pair a device"), confirmTitle: String(localized: "Create code"), confirmDisabled: !valid, runner: runner, confirm: submit) {
            Section {
                TextField("Device name, e.g. Grill tablet", text: $label).accessibilityIdentifier("device-label")
                Picker("Used as", selection: $mode) {
                    Text("Station screen").tag("station")
                    Text("Pass screen").tag("expediter")
                    Text("Manager device").tag("manager")
                }
                .accessibilityIdentifier("device-mode")
            } footer: {
                Text("A station or pass screen can only ever do kitchen work, whoever unlocks it.")
            }
            if mode == "station" {
                Section("Shows tickets for") {
                    if stations.isEmpty {
                        Text("Add stations first.").foregroundStyle(.secondary)
                    }
                    StationToggles(stations: stations, selection: $selected)
                }
            }
        }
    }

    private func submit() async -> Bool {
        var payload: [String: JSONValue] = ["label": .string(label.trimmingCharacters(in: .whitespaces)), "mode": .string(mode)]
        if mode == "station" { payload["stationIds"] = .array(stations.map(\.id).filter(selected.contains).map { .string($0) }) }
        var shown: String?
        let ok = await runner.run("enroll") {
            let receipt = try await model.command("access.createEnrollment", .object(payload))
            shown = receipt.shownOnceCode
        }
        if ok, let shown { done(shown) }
        return ok
    }
}
