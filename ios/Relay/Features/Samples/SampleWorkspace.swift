#if RELAY_SAMPLES || DEBUG
import SwiftUI

/// Practice uses the same four tabs and controls, with its own in-memory kitchen.
/// Leaving this view discards the local edits. It never has access to a signed-in workspace.
struct SampleWorkspace: View {
    @State private var kitchen: SampleKitchen
    @State private var tab: ManagerTab = .today
    @State private var editor: SampleEditor.Kind?
    @Environment(\.horizontalSizeClass) private var sizeClass
    @ScaledMetric(relativeTo: .body) private var rowGap: CGFloat = 4
    let exit: () -> Void

    init(_ account: SampleAccount, exit: @escaping () -> Void) {
        _kitchen = State(initialValue: SampleKitchen(account))
        self.exit = exit
    }

    var body: some View {
        TabView(selection: $tab) {
            Tab("Today", systemImage: "sun.max", value: ManagerTab.today) {
                NavigationStack { today }.environment(\.horizontalSizeClass, sizeClass)
            }
            Tab("Kitchen", systemImage: "flame", value: ManagerTab.kitchen) {
                NavigationStack { board }.environment(\.horizontalSizeClass, sizeClass)
            }
            Tab("Inventory", systemImage: "shippingbox", value: ManagerTab.inventory) {
                NavigationStack { inventory }.environment(\.horizontalSizeClass, sizeClass)
            }
            Tab("Setup", systemImage: "gearshape", value: ManagerTab.setup) {
                NavigationStack { setup }.environment(\.horizontalSizeClass, sizeClass)
            }
        }
        .tabViewStyle(.tabBarOnly)
        .environment(\.horizontalSizeClass, .compact)
        .sheet(item: $editor) { kind in
            SampleEditor(kind: kind, kitchen: $kitchen)
        }
    }

    private var today: some View {
        List {
            FormSection {
                VStack(spacing: rowGap) {
                    Text(Date.now.formatted(.dateTime.weekday(.wide).month(.wide).day())).font(.headline)
                    Text(kitchen.account.title).font(.subheadline).foregroundStyle(Color.quiet)
                }
                .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                .accessibilityElement(children: .combine)
            }
            FormSection("Needs you") {
                if kitchen.stock.isEmpty {
                    row(practice("Add your first ingredient"), "shippingbox") { editor = .ingredient }
                } else if kitchen.menu.isEmpty {
                    row(practice("Create your first dish"), "menucard") { editor = .dish }
                } else if kitchen.active.isEmpty {
                    row(practice("Send an order"), "plus.circle") { editor = .order }
                } else {
                    row(String(localized: "Open the kitchen"), "flame") { tab = .kitchen }
                }
            }
            FormSection("The day so far") {
                let count = kitchen.orders.count
                let done = count - kitchen.active.count
                NavigationLink {
                    List(kitchen.orders) { ticket in
                        ticketSummary(ticket)
                    }
                    .overlay {
                        if kitchen.orders.isEmpty { ContentUnavailableView(practice("No orders yet"), systemImage: "list.bullet.rectangle") }
                    }
                    .navigationTitle("Orders")
                } label: {
                    TodayNumber(title: String(localized: "Orders"), caption: String(localized: "\(done) handed off"),
                                value: "\(count)", symbol: "list.bullet.rectangle", quiet: count == 0)
                }
                .accessibilityValue(Text(verbatim: "\(count)")).accessibilityIdentifier("sample-total")
                Button { tab = .kitchen } label: {
                    TodayNumber(title: String(localized: "In the kitchen"), value: "\(kitchen.active.count)", symbol: "flame",
                                quiet: kitchen.active.isEmpty)
                }
                .buttonStyle(.plain).accessibilityValue(Text(verbatim: "\(kitchen.active.count)"))
                Button { tab = .inventory } label: {
                    TodayNumber(title: String(localized: "Inventory"), value: "\(kitchen.stock.count)", symbol: "shippingbox",
                                quiet: kitchen.stock.isEmpty)
                }
                .buttonStyle(.plain).accessibilityValue(Text(verbatim: "\(kitchen.stock.count)"))
            }
        }
        .navigationTitle("Today")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(action: exit) {
                    Label(practice("Leave kitchen"), systemImage: "rectangle.portrait.and.arrow.right")
                }
                .accessibilityHint(Text(practice("Practice changes are cleared when you leave.")))
            }
        }
    }

    private func row(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol).multilineTextAlignment(.leading).frame(minHeight: 44)
        }
    }

    private var board: some View {
        List {
            if kitchen.active.isEmpty {
                FormSection {
                    Label(practice("No open orders"), systemImage: "checkmark.circle")
                        .foregroundStyle(Color.quiet).frame(minHeight: 44)
                }
            }
            ForEach(kitchen.active) { ticket in
                FormSection {
                    VStack(alignment: .leading, spacing: rowGap * 3.5) {
                        ticketSummary(ticket)
                        let pending = ticket.stage == .waiting
                        if pending, let missing = kitchen.stock.first(where: { ticket.dish.ingredients.contains($0.id) && $0.count == 0 }) {
                            row(practice("Add stock") + " · " + missing.name, "plus.circle") { editor = .restock(missing.id) }
                        } else {
                            let ready = ticket.stage == .ready
                            let action = pending ? "start" : ready ? "handoff" : "ready"
                            let title = pending ? String(localized: "Start") : ready ? String(localized: "Hand off") : String(localized: "Ready")
                            ActionButton(title: title, symbol: pending ? "flame" : ready ? "checkmark.seal" : "checkmark",
                                         fill: ticket.stage == .cooking ? .readyFill : .actionFill) {
                                _ = kitchen.advance(ticket.id, from: ticket.stage)
                            }
                            .accessibilityHint(Text(verbatim: "#\(ticket.id) · \(ticket.dish.name)"))
                            .accessibilityIdentifier("sample-\(action)-\(ticket.id)")
                        }
                    }
                    .padding(.vertical, 6)
                }
            }
            FormSection {
                if kitchen.stock.isEmpty {
                    row(practice("Add your first ingredient"), "shippingbox") { editor = .ingredient }
                } else if kitchen.menu.isEmpty {
                    row(practice("Create your first dish"), "menucard") { editor = .dish }
                } else {
                    row(practice("Send an order"), "plus.circle") { editor = .order }
                        .accessibilityIdentifier("sample-send")
                }
            }
        }
        .navigationTitle("Kitchen")
    }

    private func ticketSummary(_ ticket: SampleKitchen.Ticket) -> some View {
        VStack(alignment: .leading, spacing: rowGap * 2) {
            Text(verbatim: "#\(ticket.id)").font(.title2.bold()).monospacedDigit()
            Text(ticket.dish.name).font(.headline)
            switch ticket.stage {
            case .waiting: StatusBadge(text: practice("To make"), symbol: "clock")
            case .cooking: StatusBadge(text: String(localized: "Being made"), tone: .warning, symbol: "flame")
            case .ready: StatusBadge(text: String(localized: "Ready"), tone: .good)
            case .served: StatusBadge(text: String(localized: "Handed off"), tone: .info, symbol: "checkmark.seal")
            }
        }
    }

    private var inventory: some View {
        List {
            if !kitchen.stock.isEmpty {
                FormSection {
                    ForEach(kitchen.stock) { ingredient in
                        Button { editor = .restock(ingredient.id) } label: {
                            TodayNumber(title: ingredient.name, caption: String(localized: "On hand"),
                                        value: "\(ingredient.count)", symbol: "shippingbox", tone: ingredient.count == 0 ? .warning : .neutral)
                        }
                        .buttonStyle(.plain).accessibilityValue(Text(verbatim: "\(ingredient.count)"))
                        .accessibilityHint(Text(practice("Add stock")))
                        .accessibilityIdentifier("sample-stock-\(ingredient.id)")
                    }
                }
            }
            FormSection {
                row(practice("Add ingredient"), "plus.circle") { editor = .ingredient }
                    .accessibilityIdentifier("sample-add-stock")
                if !kitchen.stock.isEmpty {
                    row(practice("Add dish"), "menucard") { editor = .dish }
                        .accessibilityIdentifier("sample-add-dish")
                }
            } footer: {
                Text(practice("Starting an order uses one of each ingredient in the dish."))
            }
        }
        .navigationTitle("Inventory")
    }

    private var setup: some View {
        List {
            FormSection {
                Label(kitchen.account.title, systemImage: "storefront").font(.headline)
                row(practice("Leave kitchen"), "rectangle.portrait.and.arrow.right", action: exit)
                    .accessibilityIdentifier("sample-exit")
            } footer: {
                Text(practice("Practice changes are cleared when you leave."))
            }
            FormSection("Menu") {
                ForEach(kitchen.menu) { dish in
                    VStack(alignment: .leading, spacing: rowGap) {
                        Text(dish.name).font(.headline)
                        Text(kitchen.stock.filter { dish.ingredients.contains($0.id) }.map(\.name).formatted(.list(type: .and)))
                            .font(.subheadline).foregroundStyle(Color.quiet)
                    }
                }
                if kitchen.stock.isEmpty {
                    row(practice("Add your first ingredient"), "shippingbox") { editor = .ingredient }
                } else {
                    row(practice("Add dish"), "plus.circle") { editor = .dish }
                }
            }
        }
        .navigationTitle("Setup")
    }
}
#endif
