import SwiftUI

enum PermissionText {
    static func label(_ permission: String) -> String {
        switch permission {
        case "business.manage": return String(localized: "Manage the business")
        case "team.manage": return String(localized: "Invite people and change access")
        case "team.kitchen": return String(localized: "Look after kitchen and pass staff: PINs and removing access")
        case "devices.manage": return String(localized: "Pair and remove devices")
        case "pos.manage": return String(localized: "Connect and manage the POS")
        case "config.manage": return String(localized: "Change stations, menu and settings")
        case "recipes.manage": return String(localized: "Publish recipes")
        case "inventory.view": return String(localized: "See stock")
        case "inventory.manage": return String(localized: "Add stock, record waste and count")
        case "inventory.correct": return String(localized: "Finalize counts and reverse stock entries")
        case "kitchen.view": return String(localized: "See the whole kitchen")
        case "kitchen.work": return String(localized: "Start and finish tickets")
        case "expedite.view": return String(localized: "See the pass")
        case "kitchen.handoff": return String(localized: "Hand off orders")
        case "kitchen.resolve": return String(localized: "Decide on changed items")
        case "kitchen.remake": return String(localized: "Order remakes and replacements")
        case "orders.view": return String(localized: "See orders and history")
        case "exceptions.manage": return String(localized: "Close problems")
        case "audit.view": return String(localized: "See the audit log")
        case "export.run": return String(localized: "Export records")
        case "diagnostics.view": return String(localized: "See diagnostics")
        default: return Format.humanize(permission)
        }
    }
}

/// Everybody and every screen that can open this kitchen, on one page. A manager who only looks after
/// the kitchen and pass staff sees those people, and nothing to invite with.
struct TeamAndDevicesScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    /// Both halves are read before either is drawn, so nothing arrives under a finger.
    private struct Snapshot {
        let team: Team?
        let devices: DeviceList?
    }
    @Environment(\.dynamicTypeSize) private var typeSize
    @StateObject private var loader = Loader<Snapshot>("/team-and-devices")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var sheet: Sheet?
    @State private var canceling: Team.Invitation?
    @State private var revoking: DeviceList.Device?
    @State private var showsRemoved = false

    private enum Sheet: Identifiable {
        case invite(Team), member(Team.Member, Team), addScreen(DeviceList)

        var id: String {
            switch self {
            case .invite: return "invite"
            case let .member(member, _): return member.id
            case .addScreen: return "add-screen"
            }
        }
    }

    private var seesTeam: Bool { workspace.canAny(["team.manage", "team.kitchen"]) }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { all in
            List {
                if let team = all.team { people(team) }
                if let team = all.team, !team.invitations.isEmpty { invitations(team) }
                if let devices = all.devices { screens(devices) }
            }
            .refreshable { await load() }
        }
        .navigationTitle(seesTeam ? Text("Team and devices") : Text("Devices"))
        // In larger text the big title is cut on a phone; the small one is whole.
        .navigationBarTitleDisplayMode(typeSize > .large ? .inline : .automatic)
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case let .invite(team):
                InviteSheet(team: team) { Task { await load() } }
            case let .member(member, team):
                MemberSheet(member: member, team: team) { message in
                    if let message { runner.confirm(message) }
                    Task { await load() }
                }
            case let .addScreen(devices):
                AddScreenSheet(list: devices) { Task { await load() } }
            }
        }
        .confirmationDialog("Cancel this invitation?", isPresented: Binding(get: { canceling != nil }, set: { if !$0 { canceling = nil } }),
                            titleVisibility: .visible, presenting: canceling) { invitation in
            Button("Cancel invitation", role: .destructive) {
                Task {
                    await runner.run("revoke-invite", success: String(localized: "Invitation canceled")) {
                        try await model.command("access.revokeInvitation", ["invitationId": .string(invitation.id)])
                    }
                    await load()
                }
            }
            Button("Keep it", role: .cancel) {}
        } message: { invitation in
            Text("The code for \(invitation.displayName) stops working. You can invite them again later.")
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
        } message: { device in
            Text("Anyone using \(device.label) is signed out right away, and it stops showing tickets. To use it again, pair it with a new code.")
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    // MARK: People

    private func people(_ team: Team) -> some View {
        let managesAll = team.canManageAll ?? true
        return FormSection {
            if team.members.isEmpty {
                Text("Nobody yet. The owner invites kitchen and pass staff.").foregroundStyle(Color.quiet)
            }
            ForEach(team.members) { member in
                let opens = member.role != "owner" && !member.isYou && (member.canSetPin != false || member.canRemove != false)
                RowButton(allowed: opens) {
                    sheet = .member(member, team)
                } label: {
                    HStack(spacing: 8) {
                        memberRow(member, team)
                        if opens {
                            // The owner's own row does not open, and nothing else tells the two apart.
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color(.tertiaryLabel)).accessibilityHidden(true)
                        }
                    }
                }
                .accessibilityIdentifier("member-\(member.displayName)")
            }
            if managesAll, workspace.can("team.manage") {
                Button { sheet = .invite(team) } label: { Label("Invite someone", systemImage: "person.badge.plus") }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("invite-person")
            }
        } header: {
            Text(managesAll ? "People" : "Kitchen and pass staff")
        } footer: {
            if !managesAll {
                Text("Only the owner can invite people or change what they can do.")
            }
        }
    }

    private func invitations(_ team: Team) -> some View {
        FormSection {
            ForEach(team.invitations) { invitation in
                HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(invitation.displayName).font(.headline)
                    Text("\(Format.role(invitation.role)) · \(Format.email(invitation.email))").font(.subheadline).foregroundStyle(Color.quiet)
                        .accessibilityLabel(Text("\(Format.role(invitation.role)) · \(invitation.email)"))
                    Text("Code expires \(Format.dateTime(invitation.expiresAt, timeZone: workspace.timeZone)) · invited by \(invitation.createdBy)")
                        .font(.caption)
                        .foregroundStyle(Color.quiet)
                    if let reason = invitation.reason { Text("Reason: \(reason)").font(.caption).foregroundStyle(Color.quiet) }
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 8)
                RowMenu(label: String(localized: "Options for \(invitation.displayName)"), identifier: "invitation-options-\(invitation.displayName)") {
                    Button(role: .destructive) { canceling = invitation } label: { Label("Cancel invitation", systemImage: "xmark.circle") }
                }
                }
                // A swipe never cancels on its own: the code would stop working with no way back.
                .swipeActions(allowsFullSwipe: false) {
                    Button("Cancel invitation", role: .destructive) { canceling = invitation }
                }
            }
        } header: {
            Text("Invitations")
        } footer: {
            Text("Give the code to the person yourself. It works once.")
        }
    }

    private func memberRow(_ member: Team.Member, _ team: Team) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            NameAndMore {
                HStack(alignment: .firstTextBaseline) {
                    Text(member.displayName).font(.headline).foregroundStyle(.primary)
                    if member.isYou { Text("You").font(.caption).foregroundStyle(Color.quiet) }
                }
            } more: {
                StatusBadge(text: Format.role(member.role), tone: .neutral, symbol: "person.fill")
            }
            if let email = member.email { Text(Format.email(email)).font(.subheadline).foregroundStyle(Color.quiet).accessibilityLabel(Text(verbatim: email)) }
            if let stationIds = member.stationIds, !stationIds.isEmpty {
                Text("Stations: \(stationIds.compactMap { id in team.stations.first { $0.id == id }?.label }.joined(separator: ", "))")
                    .font(.caption)
                    .foregroundStyle(Color.quiet)
            }
            if !member.hasPin, member.role != "support" {
                Label(noPin(member), systemImage: "number").font(.caption).foregroundStyle(Color.statusWarning)
            }
            if let expires = member.expiresAt {
                Label(member.expired ? String(localized: "Access ended \(Format.dateTime(expires, timeZone: workspace.timeZone))") : String(localized: "Access ends \(Format.dateTime(expires, timeZone: workspace.timeZone))"),
                      systemImage: "clock")
                    .font(.caption)
                    .foregroundStyle(member.expired ? Color.statusCritical : Color.quiet)
            }
            if let reason = member.reason { Text("Reason: \(reason)").font(.caption).foregroundStyle(Color.quiet) }
        }
        .accessibilityElement(children: .combine)
    }

    /// Where a missing PIN is set, for whoever reads it.
    private func noPin(_ member: Team.Member) -> String {
        if member.isYou { return workspace.isSharedDevice ? String(localized: "No PIN yet. Set it under Setup, then My PIN.") : String(localized: "No PIN yet. Set it under Setup, then My account.") }
        return member.canSetPin != false && member.role != "owner"
            ? String(localized: "No PIN yet. Tap to set one.")
            : String(localized: "No PIN yet: can’t unlock kitchen devices")
    }

    // MARK: Screens

    @ViewBuilder private func screens(_ list: DeviceList) -> some View {
        FormSection {
            ForEach(list.devices.filter { $0.status == "active" }) { device in
                HStack(alignment: .top) {
                    deviceRow(device, list)
                    Spacer(minLength: 8)
                    RowMenu(label: String(localized: "Options for \(device.label)"), identifier: "device-options-\(device.label)") {
                        Button(role: .destructive) { revoking = device } label: { Label("Remove device", systemImage: "trash") }
                    }
                }
                .swipeActions(allowsFullSwipe: false) {
                    Button("Remove", role: .destructive) { revoking = device }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("device-\(device.label)")
            }
            Button { sheet = .addScreen(list) } label: { Label("Add a kitchen screen", systemImage: "plus") }
                .frame(minHeight: 44)
                .accessibilityIdentifier("pair-device")
        } header: {
            Text("Kitchen screens")
        }
        if !list.pendingEnrollments.isEmpty {
            FormSection("Waiting for their code") {
                ForEach(list.pendingEnrollments) { pending in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(pending.label).font(.headline)
                        Text("\(modeText(pending.mode)) · code expires \(Format.time(pending.expiresAt, timeZone: workspace.timeZone))")
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        let removed = list.devices.filter { $0.status != "active" }
        if !removed.isEmpty {
            FormSection {
                FoldingRow(title: String(localized: "Removed screens"), id: "devices-removed", open: $showsRemoved) {
                    ForEach(removed) { device in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(device.label)
                            if let at = device.revokedAt {
                                Text("Removed \(Format.dateTime(at, timeZone: workspace.timeZone))").font(.caption).foregroundStyle(Color.quiet)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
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
            // A screen named after its station says it once.
            Text(stations.isEmpty || stations == [device.label] ? modeText(device.mode) : "\(modeText(device.mode)) · \(stations.joined(separator: ", "))")
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
            if let who = device.unlockedBy {
                Label("In use by \(who)", systemImage: "person.fill").font(.caption)
            } else {
                Label("Locked", systemImage: "lock.fill").font(.caption).foregroundStyle(Color.quiet)
            }
            if let seen = device.lastSeenAt {
                Text("Last seen \(Format.dateTime(seen, timeZone: workspace.timeZone))")
                    .font(.caption)
                    .foregroundStyle(Color.quiet)
            }
            Text("Paired by \(device.enrolledBy) on \(Format.dateTime(device.enrolledAt, timeZone: workspace.timeZone))")
                .font(.caption)
                .foregroundStyle(Color.quiet)
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        await loader.load {
            var team: Team?, devices: DeviceList?
            if seesTeam { team = try await model.get("/team") as Team }
            if workspace.can("devices.manage") { devices = try await model.get("/devices") as DeviceList }
            return Snapshot(team: team, devices: devices)
        }
    }
}

/// Diagnostics for somebody from support, for a limited time. Apart from the team, because it is rare.
struct SupportAccessScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<Team>("/team")
    let workspace: Workspace
    @State private var giving = false

    var body: some View {
        LoadedContent(loader: loader, retry: load) { team in
            List {
                let people = team.members.filter { $0.role == "support" }
                let waiting = team.invitations.filter { $0.role == "support" }
                FormSection {
                    if people.isEmpty, waiting.isEmpty { Text("Nobody from support has access.").foregroundStyle(Color.quiet) }
                    ForEach(people) { person in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(person.displayName).font(.headline)
                            if let ends = person.expiresAt {
                                Text(person.expired ? String(localized: "Access ended \(Format.dateTime(ends, timeZone: workspace.timeZone))") : String(localized: "Access ends \(Format.dateTime(ends, timeZone: workspace.timeZone))"))
                                    .font(.subheadline)
                                    .foregroundStyle(Color.quiet)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    ForEach(waiting) { invitation in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(invitation.displayName).font(.headline)
                            Text("Code expires \(Format.dateTime(invitation.expiresAt, timeZone: workspace.timeZone))").font(.subheadline).foregroundStyle(Color.quiet)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    if team.roles.contains(where: { $0.role == "support" }) {
                        Button { giving = true } label: { Label("Give support access", systemImage: "person.badge.plus") }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("give-support")
                    }
                } footer: {
                    Text("Support sees diagnostics only. Access ends on its own. To end it now, open the person under Team and devices.")
                }
            }
            .refreshable { await load() }
            .sheet(isPresented: $giving) { InviteSheet(team: team, support: true) { Task { await load() } } }
        }
        .navigationTitle("Support access")
        .task(id: live.changeCount) { await load() }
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
    let done: () -> Void
    @State private var name = ""
    @State private var email = ""
    @State private var role: String
    @State private var code: IdentifiedText?
    /// A code was made and its answer lost: another tap would make another one.
    @State private var lost = false
    @State private var showsChoices = false
    @State private var showsStations = false
    @State private var permissions: Set<String> = []
    @State private var stations: Set<String> = []
    @State private var reason = ""
    @State private var hours = 24

    private var option: Team.RoleOption? { team.roles.first { $0.role == role } }
    private var isSupport: Bool { role == "support" }

    private enum Field { case name, email, reason }
    @FocusState private var focus: Field?

    init(team: Team, support: Bool = false, done: @escaping () -> Void) {
        self.team = team
        self.done = done
        // The first role this person may give: a cook, where that is one of them.
        let given = team.roles.map(\.role).filter { $0 != "support" }
        _role = State(initialValue: support ? "support" : (given.contains("kitchen") ? "kitchen" : given.first ?? "kitchen"))
    }

    private var requirements: InvitationRequirements {
        InvitationRequirements(name: name, email: email, support: isSupport, reason: reason, hasPermission: !permissions.isEmpty)
    }

    private func guidance(_ words: String?, id: String) -> some View {
        // Its line stays when there is nothing to say, so the fields below do not move while someone types.
        ZStack(alignment: .topLeading) {
            Text(verbatim: " ").accessibilityHidden(true)
            if let words {
                Text(words).foregroundStyle(Color.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(id)
            }
        }
        .font(.footnote)
    }

    var body: some View {
        Group {
            if let code { invitation(code) } else { form }
        }
        .fullHeight(true)
    }

    /// In the same sheet: closing one to open another would flash the page behind them.
    private func invitation(_ code: IdentifiedText) -> some View {
        OneTimeCodeView(title: String(localized: "Invitation code"),
                        explanation: String(localized: "Give this code to \(name.trimmingCharacters(in: .whitespacesAndNewlines)). On their own phone they open Relay and tap “I have a code”."),
                        code: code.text)
    }

    private var form: some View {
        FormSheet(title: isSupport ? String(localized: "Support access") : String(localized: "Invite"), confirmTitle: String(localized: "Create code"), confirmDisabled: !requirements.ready || lost, staysPut: true, runner: runner, confirm: submit) {
            FormSection {
                VStack(alignment: .leading, spacing: 5) {
                    TextField("Name", text: $name)
                        .focused($focus, equals: .name)
                        .submitLabel(.next)
                        .onSubmit { focus = .email }
                        .accessibilityIdentifier("invite-name")
                    guidance(requirements.nameProblem, id: "invite-name-help")
                }
                VStack(alignment: .leading, spacing: 5) {
                    TextField("Email", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focus, equals: .email)
                        .onSubmit { focus = isSupport ? .reason : nil }
                        .accessibilityIdentifier("invite-email")
                    guidance(requirements.emailProblem, id: "invite-email-help")
                }
                if !isSupport {
                    Picker("Role", selection: $role) {
                        ForEach(team.roles.filter { $0.role != "support" }, id: \.role) { Text(Format.role($0.role)).tag($0.role) }
                    }
                    .quietChoice()
                    .accessibilityIdentifier("invite-role")
                }
            } footer: {
                Text("Relay doesn’t email the invitation. You give them the code.")
            }
            if isSupport {
                FormSection {
                    VStack(alignment: .leading, spacing: 5) {
                        TextField("Why is this access needed?", text: $reason, axis: .vertical)
                            .focused($focus, equals: .reason)
                            .accessibilityIdentifier("invite-reason")
                        guidance(requirements.reasonProblem, id: "invite-reason-help")
                    }
                    Stepper(hours == 1 ? "Ends after 1 hour" : "Ends after \(hours) hours", value: $hours, in: 1 ... 72)
                } header: {
                    Text("Temporary diagnostic access")
                } footer: {
                    Text("Support sees diagnostics only. Access ends on its own.")
                }
            } else if let option {
                // The role is enough for nearly everyone. The rest waits behind one row.
                FormSection {
                    FoldingRow(title: String(localized: "Change what they can do"), id: "invite-choices", open: $showsChoices) {
                        PermissionToggles(allowed: option.allowed, selection: $permissions)
                    }
                    if role == "kitchen", !team.stations.isEmpty {
                        FoldingRow(title: String(localized: "Only some stations"), id: "invite-stations", open: $showsStations) {
                            StationToggles(stations: team.stations, selection: $stations)
                        }
                    }
                } footer: {
                    if showsChoices || requirements.permissionProblem != nil { guidance(requirements.permissionProblem, id: "invite-permissions-help") }
                }
            }
        }
        .onAppear { applyDefaults() }
        .onChange(of: role) { _, _ in focus = nil; applyDefaults() }
    }

    private func applyDefaults() {
        permissions = Set(option?.defaults ?? [])
        stations = []
    }

    private func submit() async -> Bool {
        guard requirements.ready else { return false }
        var payload: [String: JSONValue] = [
            "displayName": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)), "email": .string(email.trimmingCharacters(in: .whitespacesAndNewlines)), "role": .string(role),
        ]
        if isSupport {
            payload["reason"] = .string(reason.trimmingCharacters(in: .whitespacesAndNewlines))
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
        guard ok else { return false }
        done()
        if let shown {
            // The sheet stays, and shows the code.
            code = IdentifiedText(text: shown)
        } else {
            // The answer with the code was lost, and it is given once. A second tap would make a second invitation.
            lost = true
            runner.failure = ActionRunner.Failure(title: String(localized: "The code couldn’t be shown"),
                                                  message: String(localized: "The invitation is in the list without its code. Cancel it there, then invite them again."), reasons: [])
        }
        return false
    }
}

struct MemberSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let member: Team.Member
    let team: Team
    /// Called after each change, with what to confirm on the Team screen once this sheet has closed.
    let done: (String?) -> Void
    @State private var permissions: Set<String> = []
    @State private var stations: Set<String> = []
    @State private var pin = ""
    /// Set with this sheet, though the rest of it may still be refused.
    @State private var pinSaved = false
    @State private var code: IdentifiedText?
    @State private var confirmRemove = false
    @State private var removed = false
    @State private var stillElsewhere = false
    @Environment(\.dismiss) private var dismiss

    private var option: Team.RoleOption? { team.roles.first { $0.role == member.role } }
    /// False for a manager who only looks after the kitchen and pass staff: a PIN and removing, no more.
    private var managesAll: Bool { team.canManageAll ?? true }
    private var pinValid: Bool { pin.count >= 4 && pin.count <= 8 && pin.allSatisfy(\.isNumber) }

    var body: some View {
        form
            .onAppear {
                permissions = Set(member.permissions ?? [])
                stations = Set(member.stationIds ?? [])
            }
            .sheet(item: $code) { code in
                OneTimeCodeView(title: String(localized: "Password code"),
                                explanation: String(localized: "Give this code to \(member.displayName) in person. On the sign-in screen they choose “Forgot password?”, then “I have a code from the owner”, enter it and choose a new password. It works once, for one hour."),
                                code: code.text)
            }
            .sheet(isPresented: $confirmRemove, onDismiss: {
                // Close this sheet only after the reason sheet has gone, so the two never fight.
                guard removed else { return }
                done(OwnerWords.removed(member.displayName, stillElsewhere: stillElsewhere))
                dismiss()
            }) {
                ReasonSheet(title: String(localized: "Remove \(member.displayName)’s access?"),
                            message: String(localized: "They lose access to this location immediately, on every device. The reason is kept in the audit log."),
                            confirmTitle: String(localized: "Remove access"),
                            suggestions: [String(localized: "No longer works here"), String(localized: "Changed role"), String(localized: "Added by mistake")],
                            submit: { reason in
                                let receipt = try await model.command("access.revokeMember", ["membershipId": .string(member.membershipId), "reason": .string(reason)])
                                stillElsewhere = receipt.result["stillAtAnotherLocation"]?.boolValue ?? false
                            }, done: { removed = true })
            }
    }

    @ViewBuilder private var form: some View {
        if managesAll {
            FormSheet(title: member.displayName, confirmTitle: String(localized: "Save"), confirmDisabled: permissions.isEmpty || (!pin.isEmpty && !pinValid), runner: runner, confirm: save) {
                FormSection {
                    ValueRow(label: String(localized: "Role"), value: Format.role(member.role))
                    if let email = member.email { ValueRow(label: String(localized: "Email"), value: Format.email(email), spoken: email) }
                }
                if let option {
                    FormSection("Can do") {
                        PermissionToggles(allowed: Array(Set(option.allowed).union(member.permissions ?? [])).sorted(), selection: $permissions)
                    }
                }
                if member.role == "kitchen", !team.stations.isEmpty {
                    FormSection {
                        StationToggles(stations: team.stations, selection: $stations)
                    } header: {
                        Text("Stations")
                    } footer: {
                        Text("Leave all off to allow every station.")
                    }
                }
                if member.canSetPin ?? true {
                    FormSection {
                        pinField
                    } header: {
                        Text("PIN")
                    } footer: {
                        pinFooter
                    }
                } else {
                    pinElsewhere
                }
                if member.canResetPassword == true { passwordSection }
                if member.canRemove ?? true { removeSection }
            }
        } else {
            // Without a PIN to set there is only Remove access, and the button just closes the sheet.
            FormSheet(title: member.displayName, confirmTitle: member.canSetPin == false ? String(localized: "Done") : String(localized: "Set PIN"),
                      confirmDisabled: member.canSetPin != false && !pinValid, runner: runner, confirm: {
                if member.canSetPin == false { return true }
                let ok = await setPin()
                if ok { done(String(localized: "New PIN set for \(member.displayName)")) }
                return ok
            }) {
                FormSection {
                    ValueRow(label: String(localized: "Role"), value: Format.role(member.role))
                }
                if member.canSetPin ?? true {
                    FormSection {
                        pinField
                    } header: {
                        Text("New PIN")
                    } footer: {
                        pinFooter
                    }
                } else {
                    pinElsewhere
                }
                if member.canRemove ?? true { removeSection }
            }
        }
    }

    private var pinField: some View {
        SecureField("New PIN (4 to 8 digits)", text: $pin)
            .keyboardType(.numberPad)
            .accessibilityIdentifier("member-pin")
    }

    /// Their PIN is the same everywhere, so only somebody who looks after them everywhere may choose it.
    private var pinElsewhere: some View {
        FormSection("PIN") {
            Text("\(member.displayName) also works at a location you don’t manage, and their PIN opens the screens there too. Ask the owner to set a new one.")
                .foregroundStyle(Color.quiet)
                .accessibilityIdentifier("member-pin-elsewhere")
        }
    }

    private var pinFooter: some View {
        // Both keep their place, so nothing moves while the PIN is typed.
        ZStack(alignment: .topLeading) {
            let short = !pin.isEmpty && !pinValid
            Text(pinSaved ? String(localized: "New PIN set for \(member.displayName)") : String(localized: "A new PIN signs them out of kitchen devices."))
                .opacity(short ? 0 : 1)
                .accessibilityHidden(short)
            Text(managesAll ? "A PIN has 4 to 8 digits. Clear it to keep the old one." : "A PIN has 4 to 8 digits.")
                .foregroundStyle(Color.statusWarning)
                .opacity(short ? 1 : 0)
                .accessibilityHidden(!short)
                .accessibilityIdentifier("member-pin-help")
        }
    }

    /// For someone who signs in with a password and forgot it. Making a code changes nothing until it is used.
    private var passwordSection: some View {
        FormSection {
            Button {
                Task {
                    var shown: String?
                    let ok = await runner.run("password-code") {
                        shown = try await model.command("access.createPasswordReset", ["membershipId": .string(member.membershipId)]).shownOnceCode
                    }
                    guard ok else { return }
                    if let shown {
                        code = IdentifiedText(text: shown)
                    } else {
                        // The answer with the code was lost, and it is given once. Another code replaces it.
                        runner.failure = ActionRunner.Failure(title: String(localized: "The code couldn’t be shown"), message: String(localized: "Tap Create a password code again to make a new one."), reasons: [])
                    }
                }
            } label: {
                HStack {
                    Label("Create a password code", systemImage: "key")
                    Spacer()
                    if runner.isPending("password-code") { ProgressView() }
                }
                .frame(minHeight: 44)
            }
            .disabled(runner.busy)
            .accessibilityIdentifier("password-code")
        } header: {
            Text("Forgot their password?")
        } footer: {
            Text("It works once, for one hour.")
        }
    }

    private var removeSection: some View {
        FormSection {
            Button("Remove access", role: .destructive) { confirmRemove = true }
                .frame(minHeight: 44)
                .disabled(runner.busy)
                .accessibilityIdentifier("remove-access")
        } footer: {
            Text("Takes effect immediately on every device.")
        }
    }

    private func setPin() async -> Bool {
        await runner.run("pin") {
            try await model.command("access.setPin", ["membershipId": .string(member.membershipId), "pin": .string(pin)])
        }
    }

    private func save() async -> Bool {
        var payload: [String: JSONValue] = ["membershipId": .string(member.membershipId), "permissions": .array(permissions.sorted().map { .string($0) })]
        if member.role == "kitchen" { payload["stationIds"] = .array(stations.sorted().map { .string($0) }) }
        // The typed PIN goes with everything else on this sheet. If the rest is refused the sheet stays
        // and says that the PIN is set, and the next Save doesn't send it again.
        if !pin.isEmpty {
            guard await setPin() else { return false }
            pin = ""
            pinSaved = true
        }
        let ok = await runner.run("grant") {
            try await model.command("access.updateGrant", .object(payload))
        }
        if ok { done(pinSaved ? String(localized: "New PIN set for \(member.displayName)") : String(localized: "Access updated for \(member.displayName)")) }
        return ok
    }
}

// MARK: - Devices

/// One tap on a station makes the code. Relay names the screen after the station.
struct AddScreenSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @StateObject private var runner = ActionRunner()
    let list: DeviceList
    let done: () -> Void
    @State private var selected: Set<String> = []
    @State private var several = false
    @State private var code: IdentifiedText?
    /// A code was made and its answer lost: another tap would make another one.
    @State private var lost = false

    private var taken: [String] { list.devices.filter { $0.status == "active" }.map(\.label) + list.pendingEnrollments.map(\.label) }

    var body: some View {
        if let code {
            // In the same sheet: closing one to open another would flash the page behind them.
            OneTimeCodeView(title: String(localized: "Code for the screen"),
                            explanation: String(localized: "On that screen, open Relay, tap “I have a code” and enter this one."),
                            code: code.text)
        } else {
            NavigationStack {
                List {
                    FormSection {
                        if list.stations.isEmpty {
                            Text("There are no stations yet. Add one under Setup, then Menu.").foregroundStyle(Color.quiet)
                        }
                        ForEach(list.stations) { station in
                            choice(station.label, symbol: "flame", id: "screen-\(station.label)") {
                                await make("screen-\(station.label)", named: station.label, mode: "station", stations: [station.id])
                            }
                        }
                        choice(String(localized: "Pass"), symbol: "checkmark.rectangle", id: "screen-pass") { await make("screen-pass", named: String(localized: "Pass"), mode: "expediter") }
                    } header: {
                        Text("Where will the screen stand?").formIntroduction()
                    }
                    FormSection {
                        if list.stations.count > 1 {
                            FoldingRow(title: String(localized: "More than one station"), id: "screen-several", open: $several) {
                                StationToggles(stations: list.stations, selection: $selected)
                                Button {
                                    let chosen = list.stations.filter { selected.contains($0.id) }
                                    Task { await make("screen-several-create", named: chosen.map(\.label).joined(separator: " + "), mode: "station", stations: chosen.map(\.id)) }
                                } label: {
                                    HStack {
                                        Text("Create code").fontWeight(.semibold)
                                        Spacer()
                                        if runner.isPending("screen-several-create") { ProgressView() }
                                    }
                                    .tapRow()
                                }
                                .disabled(selected.isEmpty || runner.busy || lost)
                                .accessibilityIdentifier("screen-several-create")
                            }
                        }
                        choice(String(localized: "A manager’s device"), symbol: "person.badge.key", id: "screen-manager") { await make("screen-manager", named: String(localized: "Manager"), mode: "manager") }
                    } footer: {
                        Text("A station or pass screen can only do kitchen work, whoever unlocks it.")
                    }
                }
                .navigationTitle("Add a kitchen screen")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(runner.busy) }
                }
                .actionFeedback(runner)
            }
            // Not while the code is being made: it is shown only once.
            .interactiveDismissDisabled(runner.busy)
        }
    }

    private func choice(_ title: String, symbol: String, id: String, _ action: @escaping () async -> Void) -> some View {
        Button { Task { await action() } } label: {
            HStack {
                Label { Text(title).foregroundStyle(Color.primary) } icon: { Image(systemName: symbol) }
                Spacer(minLength: 8)
                if runner.isPending(id) { ProgressView() }
            }
            .tapRow()
        }
        .disabled(runner.busy || lost)
        .accessibilityIdentifier(id)
    }

    private func make(_ key: String, named name: String, mode: String, stations: [String] = []) async {
        var payload: [String: JSONValue] = ["label": .string(ScreenName.next(name, taken: taken)), "mode": .string(mode)]
        if !stations.isEmpty { payload["stationIds"] = .array(stations.map { .string($0) }) }
        var shown: String?
        let ok = await runner.run(key) {
            shown = try await model.command("access.createEnrollment", .object(payload)).shownOnceCode
        }
        guard ok else { return }
        done()
        if let shown {
            code = IdentifiedText(text: shown)
        } else {
            // The answer with the code was lost, and it is given once. The unused one expires.
            lost = true
            runner.failure = ActionRunner.Failure(title: String(localized: "The code couldn’t be shown"), message: String(localized: "Close this page and add the screen again. The code nobody saw expires by itself."), reasons: [])
        }
    }
}
