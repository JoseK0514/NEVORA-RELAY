#if DEBUG
import SwiftUI

// Development control panel for the Simulated POS. Compiled into debug builds only.
// Everything here goes to the simulator, which owns its own order state and delivers events
// through the same signed webhook path a real provider would use. Nothing here writes tickets
// or stock directly.

struct SimState: Decodable {
    struct CatalogItem: Decodable, Identifiable {
        let id: String
        let title: String
        let soldBy: String?
    }
    struct CatalogModifier: Decodable, Identifiable {
        let id: String
        let title: String
    }
    struct Catalog: Decodable {
        let items: [CatalogItem]
        let modifiers: [CatalogModifier]
    }
    struct Hold: Decodable {
        let type: String
    }
    struct Mod: Decodable {
        let id: String?
        let title: String?
    }
    struct Line: Decodable, Identifiable {
        let uid: String
        let title: String
        let qty: String
        let fired_qty: String
        let hold: Hold
        let mods: [Mod]
        let voided: Bool
        var id: String { uid }
    }
    struct Order: Decodable, Identifiable {
        let id: String
        let rev: Int
        let ticket: String
        let status: String
        let payment: String
        let table: String?
        let items: [Line]
    }
    struct Event: Decodable, Identifiable {
        let id: String
        let orderId: String?
        let rev: Int?
        let summary: String
        let status: String
        let attempts: Int
        let lastResponse: String?
    }
    let simulated: Bool
    let name: String
    let deliveryMode: String
    let credentialsValid: Bool
    let catalog: Catalog
    let orders: [Order]
    let events: [Event]
}

struct SimulatedPOSScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<SimState>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var composing = false
    @State private var changing: SimState.Order?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { state in
            List {
                FormSection {
                    Label("Simulated POS · synthetic tickets only", systemImage: "hammer.fill")
                        .font(.headline)
                        .foregroundStyle(Color.statusWarning)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("simpos-label")
                    Text("Tickets sent here travel the real intake path: signed webhook, stored before it is acknowledged, then applied by the worker.")
                        .font(.subheadline)
                        .foregroundStyle(Color.quiet)
                }
                FormSection {
                    Picker("Delivery", selection: Binding(get: { state.deliveryMode }, set: { mode in
                        Task { await post("/settings", ["deliveryMode": .string(mode)], key: "mode") }
                    })) {
                        Text("Deliver immediately").tag("auto")
                        Text("Hold events").tag("hold")
                    }
                    .quietChoice()
                    .accessibilityIdentifier("simpos-delivery")
                    Toggle("Credentials valid", isOn: Binding(get: { state.credentialsValid }, set: { valid in
                        Task { await post("/settings", ["credentialsValid": .bool(valid)], key: "credentials") }
                    }))
                    Button("Deliver held events in order") { Task { await post("/flush", ["order": "fifo"], key: "flush") } }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("simpos-flush")
                    Button("Deliver held events newest first") { Task { await post("/flush", ["order": "reverse"], key: "flush-reverse") } }
                        .frame(minHeight: 44)
                    Button("Release scheduled items that are due") { Task { await post("/tick", [:], key: "tick") } }
                        .frame(minHeight: 44)
                } header: {
                    Text("Delivery")
                } footer: {
                    Text("Hold events to test missed, repeated or out-of-order deliveries. “Check for missed tickets” under POS connection recovers skipped events.")
                }
                FormSection("Tickets") {
                    Button {
                        composing = true
                    } label: {
                        Label("New ticket", systemImage: "plus.circle.fill")
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("simpos-new-ticket")
                    ForEach(state.orders) { order in
                        Button {
                            changing = order
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: "#\(order.ticket) · \(order.status) · \(order.payment) · rev \(order.rev)").font(.headline).foregroundStyle(.primary)
                                ForEach(order.items) { line in
                                    Text(verbatim: "\(line.qty) × \(line.title)\(line.voided ? " (voided)" : "") · released \(line.fired_qty) · \(line.hold.type)")
                                        .font(.subheadline)
                                        .foregroundStyle(Color.quiet)
                                }
                            }
                        }
                        .accessibilityIdentifier("simpos-order-\(order.ticket)")
                    }
                }
                FormSection("Events") {
                    if state.events.isEmpty { Text("No events yet.").foregroundStyle(Color.quiet) }
                    ForEach(state.events) { event in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(verbatim: "\(event.id) · \(event.summary)")
                            Text(verbatim: "\(event.status) · attempts \(event.attempts)" + (event.lastResponse.map { " · \($0)" } ?? ""))
                                .font(.caption)
                                .foregroundStyle(Color.quiet)
                            SideBySide(spacing: 8) {
                                eventButton("Deliver", event.id, "deliver")
                                eventButton("Resend", event.id, "resend")
                                eventButton("Skip", event.id, "skip")
                            }
                            .buttonStyle(.bordered)
                        }
                    }
                }
            }
            .refreshable { await load() }
            .sheet(isPresented: $composing) {
                SimTicketSheet(catalog: state.catalog) { Task { await load() } }
            }
            .sheet(item: $changing) { order in
                SimOrderSheet(order: order, catalog: state.catalog) { Task { await load() } }
            }
        }
        .navigationTitle("Simulated POS")
        .managerToolbar()
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    /// The height is on each button's own label: around them it would only add room beside the buttons.
    private func eventButton(_ title: LocalizedStringKey, _ id: String, _ step: String) -> some View {
        Button { Task { await post("/events/\(id)/\(step)", [:], key: id) } } label: { Text(title).frame(minHeight: 30) }
            .accessibilityIdentifier("sim-event-\(step)-\(id)")
    }

    private func post(_ path: String, _ body: JSONValue, key: String) async {
        await runner.run(key) {
            let _: JSONValue = try await model.post("/dev/simpos\(path)", body: body)
        }
        await load()
    }

    private func load() async {
        await loader.load { try await model.get("/dev/simpos/state") }
    }
}

struct SimTicketSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let catalog: SimState.Catalog
    let done: () -> Void
    @State private var quantities: [String: Int] = [:]
    @State private var mods: Set<String> = []
    @State private var hold = "NONE"
    @State private var table = ""
    @State private var note = ""

    var body: some View {
        FormSheet(title: String(localized: "New ticket"), confirmTitle: String(localized: "Send"),
                  confirmDisabled: quantities.values.reduce(0, +) == 0, staysPut: true, runner: runner, confirm: submit) {
            FormSection("Items") {
                ForEach(catalog.items) { item in
                    Stepper(value: Binding(get: { quantities[item.id] ?? 0 }, set: { quantities[item.id] = $0 }), in: 0 ... 20) {
                        Text(verbatim: "\(quantities[item.id] ?? 0) × \(item.title)")
                    }
                    .accessibilityIdentifier("sim-qty-\(item.id)")
                }
            }
            FormSection("Modifiers on every item") {
                ForEach(catalog.modifiers) { modifier in
                    Toggle(modifier.title, isOn: Binding(
                        get: { mods.contains(modifier.id) },
                        set: { if $0 { mods.insert(modifier.id) } else { mods.remove(modifier.id) } }
                    ))
                }
            }
            FormSection {
                Picker("Kitchen release", selection: $hold) {
                    Text("Release now").tag("NONE")
                    Text("Hold").tag("HOLD")
                    Text("Schedule in 2 minutes").tag("SCHEDULED")
                }
                .quietChoice()
                .accessibilityIdentifier("sim-hold")
                TextField("Table", text: $table).accessibilityIdentifier("sim-table")
                TextField("Note", text: $note)
            }
        }
    }

    private func submit() async -> Bool {
        let fireAt = ISO8601DateFormatter().string(from: Date().addingTimeInterval(120))
        let items: [JSONValue] = catalog.items.compactMap { item in
            guard let quantity = quantities[item.id], quantity > 0 else { return nil }
            var value: [String: JSONValue] = [
                "catalogId": .string(item.id), "qty": .string(String(quantity)), "hold": .string(hold),
                "mods": .array(mods.sorted().map { ["id": .string($0)] }),
            ]
            if hold == "SCHEDULED" { value["fireAt"] = .string(fireAt) }
            if !note.isEmpty { value["note"] = .string(note) }
            return .object(value)
        }
        var body: [String: JSONValue] = ["items": .array(items)]
        if !table.isEmpty { body["table"] = .string(table) }
        let ok = await runner.run("send") {
            let _: JSONValue = try await model.post("/dev/simpos/orders", body: .object(body))
        }
        if ok { done() }
        return ok
    }
}

struct SimOrderSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let order: SimState.Order
    let catalog: SimState.Catalog
    let done: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                FormSection("Whole order") {
                    actionButton("Release everything", ["action": "fire_all"], id: "sim-fire-all")
                    actionButton("Mark paid", ["action": "pay"], id: "sim-pay")
                    actionButton("Refund payment only", ["action": "refund"], id: "sim-refund")
                    actionButton("Close", ["action": "close"], id: "sim-close")
                    actionButton("Cancel order", ["action": "cancel"], id: "sim-cancel")
                }
                ForEach(order.items) { line in
                    FormSection {
                        actionButton("Release 1", ["action": "fire", "uid": .string(line.uid), "qty": "1"], id: "sim-fire-\(line.uid)")
                        actionButton("Quantity +1", ["action": "set_qty", "uid": .string(line.uid), "qty": .string(String((Int(line.qty) ?? 1) + 1))], id: "sim-inc-\(line.uid)")
                        if (Int(line.qty) ?? 1) > 1 {
                            actionButton("Quantity −1", ["action": "set_qty", "uid": .string(line.uid), "qty": .string(String((Int(line.qty) ?? 2) - 1))], id: "sim-dec-\(line.uid)")
                        }
                        ForEach(catalog.modifiers) { modifier in
                            let has = line.mods.contains { $0.id == modifier.id }
                            actionButton(has ? "Remove “\(modifier.title)”" : "Add “\(modifier.title)”",
                                         ["action": "set_mods", "uid": .string(line.uid), "mods": .array(toggled(line, modifier.id))], id: "sim-mod-\(line.uid)-\(modifier.id)")
                        }
                        actionButton("Void this item", ["action": "void_item", "uid": .string(line.uid)], id: "sim-void-\(line.uid)")
                    } header: {
                        Text(verbatim: "\(line.qty) × \(line.title) · released \(line.fired_qty)")
                    }
                }
            }
            .navigationTitle(Text(verbatim: "#\(order.ticket)"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(runner.busy) }
            }
            .actionFeedback(runner)
            // Not while the answer is on its way: it could no longer be shown.
            .interactiveDismissDisabled(runner.busy)
        }
    }

    private func toggled(_ line: SimState.Line, _ modifierId: String) -> [JSONValue] {
        var ids = Set(line.mods.compactMap(\.id))
        if ids.contains(modifierId) { ids.remove(modifierId) } else { ids.insert(modifierId) }
        return ids.sorted().map { ["id": .string($0)] }
    }

    private func actionButton(_ title: String, _ body: JSONValue, id: String) -> some View {
        Button(title) {
            Task {
                let ok = await runner.run(id) {
                    let _: JSONValue = try await model.post("/dev/simpos/orders/\(order.id)/actions", body: body)
                }
                if ok {
                    done()
                    dismiss()
                }
            }
        }
        .frame(minHeight: 44)
        .disabled(runner.busy)
        .accessibilityIdentifier(id)
    }
}
#endif
