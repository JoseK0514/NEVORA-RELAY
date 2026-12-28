import SwiftUI

struct StockStatusBadge: View {
    let status: String

    var body: some View {
        switch status {
        case "negative": StatusBadge(text: String(localized: "Below zero"), tone: .critical, symbol: "minus.circle.fill")
        case "low": StatusBadge(text: String(localized: "Low"), tone: .warning)
        default: StatusBadge(text: String(localized: "In stock"), tone: .good)
        }
    }
}

/// Stock by ingredient. On hand, reserved and available are always three separate numbers.
struct InventoryScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<InventoryList>("/inventory")
    let workspace: Workspace
    @StateObject private var feedback = ActionRunner()
    @State private var adding = false
    @State private var filter: String
    @State private var search = ""

    /// `alertsOnly`: opened from a count of what runs low, so that is what is listed first.
    init(workspace: Workspace, alertsOnly: Bool = false) {
        self.workspace = workspace
        _filter = State(initialValue: alertsOnly ? "attention" : "all")
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { inventory in
            List {
                FormSection {
                    Picker("Show", selection: $filter) {
                        Text("All").tag("all")
                        Text("Stock alerts").tag("attention")
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("inventory-filter")
                    if workspace.canAny(["recipes.manage", "config.manage", "inventory.view"]) {
                        NavigationLink {
                            RecipesScreen(workspace: workspace)
                        } label: {
                            Label("Recipes", systemImage: "book")
                        }
                        .accessibilityIdentifier("inventory-recipes")
                    }
                }
                let words = search.trimmingCharacters(in: .whitespaces)
                let shown = inventory.ingredients.filter { ingredient in
                    (filter == "all" || ingredient.status != "ok" || ingredient.quarantined || ingredient.openCountId != nil)
                        && (words.isEmpty || ingredient.name.localizedStandardContains(words))
                }
                if inventory.ingredients.isEmpty {
                    FormSection {
                        ContentUnavailableView {
                            Label("No ingredients yet", systemImage: "shippingbox")
                        } description: {
                            Text("Add the ingredients your recipes use, with what you have on hand today.").foregroundStyle(Color.quiet)
                        } actions: {
                            if workspace.can("inventory.manage") {
                                Button("Add ingredient") { adding = true }.buttonStyle(.bordered).controlSize(.large).accessibilityIdentifier("add-first-ingredient")
                            }
                        }
                    }
                } else if shown.isEmpty, !words.isEmpty {
                    FormSection { NothingFound(words: words) }
                } else if shown.isEmpty {
                    FormSection {
                        // About ingredients only: menu items that still need setting up are listed below.
                        Label("No stock alerts", systemImage: "checkmark.circle").foregroundStyle(Color.quiet)
                    }
                } else {
                    FormSection {
                        ForEach(shown) { ingredient in
                            NavigationLink {
                                IngredientDetailScreen(workspace: workspace, row: ingredient)
                            } label: {
                                IngredientRow(ingredient: ingredient)
                            }
                            .accessibilityIdentifier("ingredient-\(ingredient.name)")
                        }
                    } footer: {
                        Text("These are estimates until you count.")
                    }
                }
                if !inventory.missingCoverage.isEmpty {
                    FormSection {
                        ForEach(inventory.missingCoverage) { item in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.name).font(.headline)
                                if item.missingRecipe {
                                    Label("No recipe: selling this doesn’t change stock", systemImage: "questionmark.circle").font(.subheadline)
                                }
                                if item.unrouted {
                                    Label("No station: tickets for this are blocked", systemImage: "arrow.triangle.branch").font(.subheadline)
                                }
                            }
                            .accessibilityElement(children: .combine)
                        }
                        if workspace.canAny(["recipes.manage", "config.manage"]) {
                            NavigationLink("Fix in Menu and routing") { MenuRoutingScreen(workspace: workspace) }
                        }
                    } header: {
                        Text("Menu items not fully set up")
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Inventory")
        .searchable(text: $search, prompt: Text("Ingredient"))
        .toolbar {
            if workspace.can("inventory.manage") {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        adding = true
                    } label: {
                        Label("Add ingredient", systemImage: "plus")
                    }
                    .accessibilityIdentifier("add-ingredient")
                }
            }
        }
        .sheet(isPresented: $adding) {
            AddIngredientSheet {
                feedback.confirm(String(localized: "Ingredient added"))
                Task { await load() }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    private func load() async {
        await loader.load { try await model.get("/inventory") }
    }
}

struct IngredientRow: View {
    let ingredient: InventoryList.Ingredient

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            NameAndMore {
                Text(ingredient.name).font(.headline)
            } more: {
                // Only a level that needs attention gets a badge; a list of "In stock" says nothing.
                if ingredient.status == "negative" || ingredient.status == "low" {
                    StockStatusBadge(status: ingredient.status)
                }
            }
            // What can still be promised reads first; how it is made up sits underneath.
            Text("\(Quantity.display(ingredient.available, unit: ingredient.baseUnit)) available")
                .monospacedDigit()
            Text("\(Quantity.display(ingredient.onHand, unit: ingredient.baseUnit)) on hand · \(Quantity.display(ingredient.reserved, unit: ingredient.baseUnit)) reserved")
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(Color.quiet)
            if ingredient.openCountId != nil {
                StatusBadge(text: String(localized: "Count in progress"), tone: .info, symbol: "number.circle.fill")
            }
            if ingredient.quarantined {
                StatusBadge(text: String(localized: "Needs recovery review"), tone: .critical)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct AddIngredientSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let done: () -> Void
    @State private var name = ""
    @State private var unit = Quantity.usualWeight()
    @State private var opening = ""
    @State private var threshold = ""

    private let units = Quantity.trackingUnits

    private var valid: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty
            && (opening.isEmpty || Quantity.parseInput(opening) != nil)
            && (threshold.isEmpty || Quantity.parseInput(threshold) != nil)
    }

    var body: some View {
        FormSheet(title: String(localized: "Add ingredient"), confirmTitle: String(localized: "Add"), confirmDisabled: !valid, staysPut: true, runner: runner, confirm: submit) {
            FormSection {
                TextField("Name", text: $name).accessibilityIdentifier("ingredient-name")
                UnitButtons(label: String(localized: "Tracked in"), units: units, unit: $unit)
            } footer: {
                Text("You can’t change this unit later. You can add pack sizes.")
            }
            FormSection {
                amountField(String(localized: "On hand now (\(Quantity.unitLabel(unit)))"), text: $opening, identifier: "ingredient-opening")
                amountField(String(localized: "Warn when below (\(Quantity.unitLabel(unit)))"), text: $threshold, identifier: "ingredient-threshold")
            } footer: {
                // Under the last field: said above, it would move the field being typed in.
                if [opening, threshold].contains(where: Quantity.isWrong) {
                    Text("Enter a number, for example 5 or 2.5.").foregroundStyle(Color.statusCritical)
                } else if name.trimmingCharacters(in: .whitespaces).isEmpty, !(opening.isEmpty && threshold.isEmpty) {
                    Text("Type a name to add it.").foregroundStyle(Color.statusCritical)
                }
            }
        }
    }

    /// Named above, like the unit buttons: the name stays when a number is typed, and has the whole
    /// width at every text size.
    private func amountField(_ label: String, text: Binding<String>, identifier: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            TextField(label, text: text, prompt: Text(verbatim: "0"))
                .keyboardType(.decimalPad)
                .frame(minHeight: 44)
                .accessibilityIdentifier(identifier)
        }
    }

    private func submit() async -> Bool {
        var payload: [String: JSONValue] = ["name": .string(name.trimmingCharacters(in: .whitespaces)), "baseUnit": .string(unit)]
        if let value = Quantity.parseInput(opening) {
            payload["openingQuantity"] = .string(value)
            payload["openingUnit"] = .string(unit)
        }
        if let value = Quantity.parseInput(threshold) { payload["lowStockThreshold"] = .string(value) }
        let ok = await runner.run("add") { try await model.command("inventory.createIngredient", .object(payload)) }
        if ok { done() }
        return ok
    }
}

/// One ingredient: balances, what is holding stock, and every change with who made it and why.
struct IngredientDetailScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader: Loader<IngredientDetail>
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    let ingredientId: String
    /// What the tapped row called it, so the page has its title from the start.
    private let name: String?
    /// The everyday screen (figures and the three things people record) or the records behind it.
    private let mode: Mode
    @State private var sheet: StockSheet?
    @State private var correcting: IngredientDetail.Movement?
    @State private var voiding: IngredientDetail.Count?
    /// Earlier history loaded with "Show older entries".
    @State private var older: [IngredientDetail.Movement] = []
    @State private var olderCursor: Int?
    @Environment(\.dynamicTypeSize) private var typeSize

    enum Mode { case summary, records }

    init(workspace: Workspace, ingredientId: String, name: String?, mode: Mode = .summary) {
        self.workspace = workspace
        self.ingredientId = ingredientId
        self.name = name
        self.mode = mode
        _loader = StateObject(wrappedValue: Loader("/inventory/\(ingredientId)"))
    }

    /// From the stock list, whose row already has the figures.
    init(workspace: Workspace, row: InventoryList.Ingredient) {
        self.workspace = workspace
        ingredientId = row.id
        name = row.name
        mode = .summary
        // The row is newer than what this page showed last time: opening with the old figures would change them in sight.
        let last: IngredientDetail? = KeptAnswers.last("/inventory/\(row.id)")
        if let old = last?.ingredient, (old.onHand, old.reserved, old.available, old.status) != (row.onHand, row.reserved, row.available, row.status) {
            KeptAnswers.drop("/inventory/\(row.id)")
        }
        _loader = StateObject(wrappedValue: Loader("/inventory/\(row.id)", known: IngredientDetail(row)))
    }

    enum StockSheet: Identifiable {
        case receive, spoilage, countNow, record(IngredientDetail.Count), conversion, threshold, rename

        var id: String {
            switch self {
            case .receive: return "receive"
            case .spoilage: return "spoilage"
            case .countNow: return "count-now"
            case let .record(count): return "record-\(count.id)"
            case .conversion: return "conversion"
            case .threshold: return "threshold"
            case .rename: return "rename"
            }
        }
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { detail in
            let ingredient = detail.ingredient
            List {
                if mode == .summary {
                    FormSection {
                        StockFigures(onHand: ingredient.onHand, reserved: ingredient.reserved, available: ingredient.available, unit: ingredient.baseUnit)
                        SideBySide(spacing: 8) {
                            StockStatusBadge(status: ingredient.status)
                            if ingredient.quarantined { StatusBadge(text: String(localized: "Needs recovery review"), tone: .critical) }
                        }
                        if ingredient.status == "negative" {
                            Label("More was used than recorded as received. Count this ingredient to correct it.", systemImage: "exclamationmark.triangle.fill")
                                .font(.subheadline)
                                .foregroundStyle(Color.statusCritical)
                        }
                        if workspace.can("inventory.manage") {
                            recordButtons(detail)
                                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                        }
                        if let used = ingredient.usedToday, let wasted = ingredient.wastedToday {
                            // Two facts, not one sentence: no dot is left hanging when they take two lines.
                            SideBySide(spacing: 16) {
                                Text("Used today \(Quantity.display(used, unit: ingredient.baseUnit))")
                                Text("Wasted today \(Quantity.display(wasted, unit: ingredient.baseUnit))")
                            }
                            .font(.subheadline)
                            .monospacedDigit()
                            .foregroundStyle(Color.quiet)
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("stock-today")
                        } else if loader.partial {
                            // Its place is kept, so the rows under it stay where they are.
                            Text("Used today \(Quantity.display("0", unit: ingredient.baseUnit))")
                                .font(.subheadline)
                                .hidden()
                        }
                    } footer: {
                        if ingredient.estimated {
                            Text("An estimate until you count.")
                        }
                    }
                } else {
                    FormSection {
                        if let threshold = ingredient.lowStockThreshold {
                            ValueRow(label: String(localized: "Low-stock warning"), value: String(localized: "Below \(Quantity.display(threshold, unit: ingredient.baseUnit))"))
                        }
                        if workspace.can("inventory.manage") {
                            Button { sheet = .threshold } label: {
                                Label(ingredient.lowStockThreshold == nil ? "Set a low-stock warning" : "Change low-stock warning", systemImage: "bell")
                            }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("action-threshold")
                        } else if ingredient.lowStockThreshold == nil {
                            Text("No warning level set").foregroundStyle(Color.quiet)
                        }
                    } header: {
                        Text("Warning level")
                    }
                    if workspace.can("inventory.manage") {
                        FormSection("Name") {
                            Text(ingredient.name)
                            Button { sheet = .rename } label: { Label("Rename", systemImage: "pencil") }
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("action-rename")
                        }
                    }
                    if workspace.can("inventory.manage"), !detail.counts.contains(where: { $0.status == "open" }) {
                        FormSection {
                            Button {
                                startLongCount()
                            } label: {
                                Label("Count while stock is moving", systemImage: "number.circle")
                            }
                            .frame(minHeight: 44)
                            .disabled(runner.busy)
                            .accessibilityIdentifier("action-count-long")
                        } footer: {
                            Text("For a long count. Relay keeps the deliveries and tickets that come in meanwhile.")
                        }
                    }
                }

                ForEach(detail.counts.filter { $0.status == "open" }) { count in
                    FormSection {
                        ValueRow(label: String(localized: "Expected when the count started"), value: Quantity.display(count.expectedAtCutoff, unit: ingredient.baseUnit))
                        if let observed = count.observedQuantity {
                            ValueRow(label: String(localized: "Counted"), value: Quantity.display(observed, unit: ingredient.baseUnit))
                            if count.timing == "ambiguous" {
                                Label("Stock moved during the count and it’s unclear whether it was included.", systemImage: "questionmark.circle.fill")
                                    .font(.subheadline)
                                    .foregroundStyle(Color.statusWarning)
                            }
                        }
                        if workspace.can("inventory.manage") {
                            Button { sheet = .record(count) } label: {
                                Label(count.observedQuantity == nil ? "Enter counted amount" : "Change counted amount", systemImage: "pencil")
                            }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("count-record")
                        }
                        if workspace.can("inventory.manage") {
                            Button("Discard this count", role: .destructive) { voiding = count }
                                .frame(minHeight: 44)
                        }
                    } header: {
                        Text("Count in progress")
                    }
                    FormSection {
                        if count.observedQuantity != nil, !workspace.can("inventory.correct") {
                            Text("An owner or manager finalizes this count.").foregroundStyle(Color.quiet)
                        }
                        if workspace.can("inventory.correct"), count.observedQuantity != nil {
                            ActionButton(title: String(localized: "Finalize count"), symbol: "checkmark.seal", pending: runner.isPending("finalize")) {
                                Task {
                                    var receipt: CommandReceipt?
                                    let ok = await runner.run("finalize") {
                                        receipt = try await model.command("inventory.finalizeCount", ["countId": .string(count.id)])
                                    }
                                    if ok { runner.confirm(Self.countFinalized(receipt, unit: ingredient.baseUnit)) }
                                    await load()
                                }
                            }
                            .formButton()
                            .accessibilityIdentifier("count-finalize")
                        }
                    } footer: {
                        Text("Relay keeps what you received or used after the count started.")
                    }
                }

                if mode == .summary {
                    FormSection {
                        NavigationLink {
                            IngredientDetailScreen(workspace: workspace, ingredientId: ingredientId, name: ingredient.name, mode: .records)
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Details")
                                Text("History, pack sizes, warning level, recipes")
                                    .font(.footnote)
                                    .foregroundStyle(Color.quiet)
                            }
                        }
                        .accessibilityIdentifier("ingredient-details")
                    }
                }

                if mode == .records, !detail.reservations.isEmpty {
                    FormSection("Reserved for tickets") {
                        ForEach(detail.reservations) { reservation in
                            RowLink(allowed: workspace.can("orders.view")) {
                                OrderDetailScreen(workspace: workspace, orderId: reservation.orderId, reference: reservation.orderReference)
                            } label: {
                                ValueRow(label: ["#\(reservation.orderReference)", reservation.itemName, String(localized: "portion \(reservation.portionNo)")]
                                             .compactMap { $0 }.joined(separator: " · "),
                                         value: Quantity.display(reservation.quantity, unit: ingredient.baseUnit))
                            }
                        }
                    }
                }

                if mode == .records {
                FormSection {
                    if detail.movements.isEmpty {
                        Text("No stock changes recorded yet.").foregroundStyle(Color.quiet)
                    }
                    let firstPage = Set(detail.movements.map(\.id))
                    ForEach(detail.movements + older.filter { !firstPage.contains($0.id) }) { movement in
                        movementRow(movement, unit: ingredient.baseUnit)
                    }
                    if let cursor = older.isEmpty ? detail.nextBeforeSequence : olderCursor {
                        Button {
                            Task { await loadOlder(before: cursor) }
                        } label: {
                            HStack {
                                Text("Show older entries")
                                Spacer()
                                if runner.isPending("older") { ProgressView() }
                            }
                            .frame(minHeight: 44)
                        }
                        .disabled(runner.busy)
                        .accessibilityIdentifier("history-older")
                    }
                } header: {
                    Text("History")
                } footer: {
                    Text("History is never edited. A correction adds a new entry linked to the one it reverses.")
                }

                let closed = detail.counts.filter { $0.status != "open" }
                if !closed.isEmpty {
                    FormSection("Past counts") {
                        ForEach(closed) { count in
                            VStack(alignment: .leading, spacing: 4) {
                                NameAndMore {
                                    countBadge(count)
                                } more: {
                                    if let at = count.finalizedAt {
                                        Text(Format.dateTime(at, timeZone: workspace.timeZone)).font(.caption).foregroundStyle(Color.quiet)
                                    }
                                }
                                Text(String(localized: "Expected \(Quantity.display(count.expectedAtCutoff, unit: ingredient.baseUnit)) · counted \(Quantity.display(count.observedQuantity, unit: ingredient.baseUnit))") + (count.adjustment.map { " · " + String(localized: "adjusted \(Quantity.signed($0, unit: ingredient.baseUnit))") } ?? ""))
                                    .font(.subheadline)
                                    .monospacedDigit()
                                if let reason = count.statusReason { Text(reason).font(.subheadline).foregroundStyle(Color.quiet) }
                                if let by = count.finalizedBy { Text("By \(by)").font(.caption).foregroundStyle(Color.quiet) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }

                FormSection {
                    ForEach(detail.conversions) { conversion in
                        ValueRow(label: "1 \(conversion.fromUnit)", value: Quantity.display(conversion.basePerUnit, unit: ingredient.baseUnit))
                    }
                    if workspace.can("inventory.manage") {
                        Button { sheet = .conversion } label: { Label("Add a pack size", systemImage: "plus") }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("action-conversion")
                    }
                } header: {
                    Text("Pack sizes")
                }

                if !detail.usedByRecipes.isEmpty {
                    FormSection("Used in") {
                        ForEach(detail.usedByRecipes) { recipe in Text(recipe.name) }
                    }
                }
                }
            }
            .refreshable { await load() }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .receive:
                    StockEntrySheet(kind: .receive, ingredient: ingredient, conversions: detail.conversions) { receipt in saved(Self.withOnHand(String(localized: "Stock added."), receipt, unit: ingredient.baseUnit)) }
                case .spoilage:
                    StockEntrySheet(kind: .spoilage, ingredient: ingredient, conversions: detail.conversions) { receipt in saved(Self.withOnHand(String(localized: "Waste recorded."), receipt, unit: ingredient.baseUnit)) }
                case .countNow:
                    StockEntrySheet(kind: .countNow, ingredient: ingredient, conversions: detail.conversions) { receipt in
                        saved(Self.withOnHand(Self.countSaved(receipt, unit: ingredient.baseUnit), receipt, unit: ingredient.baseUnit))
                    }
                case let .record(count):
                    StockEntrySheet(kind: .count(count.id), ingredient: ingredient, conversions: detail.conversions) { _ in
                        saved(String(localized: "Counted amount saved. Finalize the count to apply it."))
                    }
                case .conversion:
                    ConversionSheet(ingredient: ingredient) { saved(String(localized: "Pack size saved")) }
                case .threshold:
                    ThresholdSheet(ingredient: ingredient) { saved(String(localized: "Low-stock warning saved")) }
                case .rename:
                    RenameIngredientSheet(ingredient: ingredient) { saved(String(localized: "Renamed to \($0)")) }
                }
            }
        }
        .navigationTitle(mode == .records ? String(localized: "Details") : loader.value?.ingredient.name ?? name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
        .sheet(item: $correcting) { movement in
            ReasonSheet(title: String(localized: "Reverse this entry?"),
                        message: OwnerWords.reversal(of: Format.movement(movement.kind), quantity: movement.quantity, unit: loader.value?.ingredient.baseUnit ?? ""),
                        confirmTitle: String(localized: "Reverse"),
                        suggestions: [String(localized: "Entered twice"), String(localized: "Wrong amount"), String(localized: "Wrong ingredient")],
                        submit: { reason in
                            try await model.command("inventory.correctMovement", ["movementId": .string(movement.id), "reason": .string(reason)])
                        }, done: { saved(String(localized: "Entry reversed")) })
        }
        .confirmationDialog("Discard this count?", isPresented: Binding(get: { voiding != nil }, set: { if !$0 { voiding = nil } }), titleVisibility: .visible, presenting: voiding) { count in
            Button("Discard count", role: .destructive) {
                Task {
                    await runner.run("void", success: String(localized: "Count discarded. On hand stays as it was.")) {
                        try await model.command("inventory.voidCount", ["countId": .string(count.id), "reason": .string(String(localized: "Discarded before finalizing"))])
                    }
                    await load()
                }
            }
            Button("Keep counting", role: .cancel) {}
        } message: { _ in
            Text("On hand stays as it is. Relay doesn’t use what you counted.")
        }
    }

    /// The three things people record about an ingredient, side by side; one under another at the
    /// largest text sizes, where three labels no longer fit across.
    @ViewBuilder private func recordButtons(_ detail: IngredientDetail) -> some View {
        let open = detail.counts.first { $0.status == "open" }
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            recordButton(String(localized: "Add stock"), symbol: "plus.circle", id: "action-receive") { sheet = .receive }
            recordButton(String(localized: "Count"), symbol: "number.circle", id: "action-count") {
                if let open {
                    sheet = .record(open)
                } else if workspace.can("inventory.correct") {
                    // Someone who may correct stock counts in one step: what is on the shelf now.
                    sheet = .countNow
                } else {
                    startLongCount()
                }
            }
            recordButton(String(localized: "Waste"), symbol: "trash", id: "action-spoilage") { sheet = .spoilage }
        }
        .disabled(runner.busy)
    }

    private func recordButton(_ title: String, symbol: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: symbol).font(.title3).accessibilityHidden(true)
                // One word stays in one piece: it gets a little smaller before it would be divided.
                Text(title).font(.subheadline.weight(.semibold)).multilineTextAlignment(.center)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : title.contains(" ") ? 2 : 1)
                    .minimumScaleFactor(typeSize.isAccessibilitySize ? 1 : 0.7)
            }
            .frame(maxWidth: .infinity, minHeight: 52)
        }
        .buttonStyle(.bordered)
        .accessibilityIdentifier(id)
    }

    /// A count in three steps (start, enter, finalize), for counting while deliveries and tickets
    /// keep moving stock. Starting one is always followed by entering it, so go straight there.
    private func startLongCount() {
        Task {
            let started = await runner.run("open-count") {
                try await model.command("inventory.openCount", ["ingredientId": .string(ingredientId)])
            }
            await load()
            if started, let count = loader.value?.counts.first(where: { $0.status == "open" }) {
                sheet = .record(count)
            }
        }
    }

    /// What was done, with what is on hand now when the server said so.
    static func withOnHand(_ said: String, _ receipt: CommandReceipt?, unit: String) -> String {
        guard let onHand = receipt?.result["onHand"]?.stringValue, Quantity.decimal(onHand) != nil else { return said }
        return said + " " + String(localized: "\(Quantity.display(onHand, unit: unit)) on hand now.")
    }

    /// What a one-step count did, in the words of the person who counted.
    static func countSaved(_ receipt: CommandReceipt?, unit: String) -> String {
        guard let adjustment = receipt?.result["adjustment"]?.stringValue, let value = Quantity.decimal(adjustment) else {
            return String(localized: "Count saved.")
        }
        if value == 0 { return String(localized: "Count saved. It matched.") }
        return String(localized: "Count saved. On hand changed by \(Quantity.signed(adjustment, unit: unit)).")
    }

    static func countFinalized(_ receipt: CommandReceipt?, unit: String) -> String {
        if receipt?.result["status"]?.stringValue == "needs_recount" {
            return String(localized: "Stock count marked for recount. On hand stays as it was.")
        }
        return withOnHand(String(localized: "Count finalized."), receipt, unit: unit)
    }

    @ViewBuilder private func countBadge(_ count: IngredientDetail.Count) -> some View {
        switch count.status {
        case "finalized": StatusBadge(text: String(localized: "Finalized"), tone: .good)
        case "needs_recount": StatusBadge(text: String(localized: "Needs recount"), tone: .warning, symbol: "arrow.counterclockwise.circle.fill")
        case "void": StatusBadge(text: String(localized: "Discarded"), tone: .neutral, symbol: "xmark.circle")
        default: StatusBadge(text: Format.humanize(count.status), tone: .neutral)
        }
    }

    @ViewBuilder private func movementRow(_ movement: IngredientDetail.Movement, unit: String) -> some View {
        let content = VStack(alignment: .leading, spacing: 3) {
            NameAndMore {
                Text(Format.movement(movement.kind)).font(.headline)
            } more: {
                Text(Quantity.signed(movement.quantity, unit: unit)).monospacedDigit().font(.headline)
            }
            Text(trace(movement)).font(.subheadline).foregroundStyle(Color.quiet)
            if let reason = movement.reason, !reason.isEmpty {
                Text("Reason: \(reason)").font(.subheadline).foregroundStyle(Color.quiet)
            }
            Text("On hand after: \(Quantity.display(movement.onHandAfter, unit: unit))").font(.caption).monospacedDigit().foregroundStyle(Color.quiet)
            if movement.correctedByMovementId != nil {
                StatusBadge(text: String(localized: "Reversed by a later entry"), tone: .neutral, symbol: "arrow.uturn.backward")
            }
            if movement.correctsMovementId != nil {
                StatusBadge(text: String(localized: "Reverses an earlier entry"), tone: .neutral, symbol: "arrow.uturn.backward")
            }
        }
        .accessibilityElement(children: .combine)

        Group {
            if let orderId = movement.orderId, workspace.can("orders.view") {
                NavigationLink { OrderDetailScreen(workspace: workspace, orderId: orderId, reference: movement.orderReference) } label: { content }
            } else if canCorrect(movement) {
                HStack(alignment: .top) {
                    content
                    Spacer(minLength: 8)
                    RowMenu(label: String(localized: "Options for this entry"), identifier: "movement-options-\(movement.sequence)") {
                        Button { correcting = movement } label: { Label("Reverse this entry", systemImage: "arrow.uturn.backward") }
                    }
                }
                .accessibilityElement(children: .contain)
            } else {
                content
            }
        }
        .accessibilityIdentifier("movement-\(movement.kind)-\(movement.sequence)")
        .swipeActions(edge: .trailing) {
            if canCorrect(movement) {
                Button("Reverse") { correcting = movement }.tint(Color.statusWarning)
            }
        }
    }

    private func canCorrect(_ movement: IngredientDetail.Movement) -> Bool {
        workspace.can("inventory.correct") && ["receipt", "spoilage", "opening"].contains(movement.kind)
            && movement.correctedByMovementId == nil && movement.correctsMovementId == nil
    }

    private func trace(_ movement: IngredientDetail.Movement) -> String {
        var parts: [String] = []
        if let reference = movement.orderReference {
            var text = String(localized: "Ticket #\(reference)")
            if let item = movement.itemName { text += " · \(item)" }
            if let portion = movement.portionNo { text += " · " + String(localized: "portion \(portion)") }
            if let attempt = movement.attemptNumber, attempt > 1 { text += " · " + OrderDetailScreen.remakeName(attempt) }
            parts.append(text)
        }
        if let entered = movement.enteredQuantity, let unit = movement.enteredUnit, movement.kind != "consumption" {
            parts.append(String(localized: "Entered as \(Quantity.display(entered)) \(unit)"))
        }
        parts.append(movement.actor.map(Format.actor) ?? String(localized: "System"))
        if let device = movement.device { parts.append(device) }
        parts.append(Format.dateTime(movement.occurredAt, timeZone: workspace.timeZone))
        return parts.joined(separator: " · ")
    }

    private func load() async {
        let before = loader.value?.movements ?? []
        await loader.load { try await model.get("/inventory/\(ingredientId)", query: ["limit": "100"]) }
        guard !older.isEmpty, let fresh = loader.value?.movements else { return }
        // New entries push the oldest of the first page out of it. They move to the older list, so
        // no entry goes missing between the two. If the pages no longer meet, start again.
        let freshIds = Set(fresh.map(\.id))
        if before.contains(where: { freshIds.contains($0.id) }) {
            older = before.filter { !freshIds.contains($0.id) } + older
        } else {
            older = []
            olderCursor = nil
        }
    }

    /// A sheet finished its work: say so on this screen and show the new figures.
    private func saved(_ text: String) {
        runner.confirm(text)
        Task { await load() }
    }

    private func loadOlder(before cursor: Int) async {
        await runner.run("older") {
            let page: IngredientDetail = try await model.get("/inventory/\(ingredientId)", query: ["limit": "100", "beforeSequence": String(cursor)])
            older += page.movements
            olderCursor = page.nextBeforeSequence
        }
    }
}

/// Entering a quantity for a receipt, spoilage or count, in the base unit or a pack size.
struct StockEntrySheet: View {
    enum Kind {
        case receive, spoilage, count(String)
        /// A count recorded and applied in one step.
        case countNow
    }

    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let kind: Kind
    let ingredient: IngredientDetail.Ingredient
    let conversions: [IngredientDetail.Conversion]
    /// Called with what the server answered once the entry is saved.
    let done: (CommandReceipt?) -> Void
    @State private var quantity = ""
    @State private var unit = ""
    @State private var note = ""
    @State private var ambiguous = false

    private var units: [String] { Quantity.entryUnits(for: ingredient.baseUnit, packs: conversions.map(\.fromUnit)) }
    private var parsed: String? { Quantity.parseInput(quantity) }
    private var onHand: String { Quantity.display(ingredient.onHand, unit: ingredient.baseUnit) }

    private var title: String {
        switch kind {
        case .receive: return String(localized: "Add stock")
        case .spoilage: return String(localized: "Record waste")
        case .count: return String(localized: "Counted amount")
        case .countNow: return String(localized: "Count")
        }
    }

    private var valid: Bool {
        guard parsed != nil else { return false }
        if case .spoilage = kind { return ReasonField.valid(note) }
        return true
    }

    var body: some View {
        FormSheet(title: title, confirmTitle: String(localized: "Save"), confirmDisabled: !valid, staysPut: true, runner: runner, confirm: submit) {
            FormSection {
                TextField("Quantity", text: $quantity)
                    .keyboardType(.decimalPad)
                    .accessibilityIdentifier("quantity-field")
                if units.count > 1 {
                    UnitButtons(units: units, unit: $unit)
                } else {
                    ValueRow(label: String(localized: "Unit"), value: Quantity.unitLabel(unit))
                }
            } header: {
                Text(ingredient.name)
            } footer: {
                if Quantity.isWrong(quantity) {
                    Text("Enter a number, for example 5 or 2.5.").foregroundStyle(Color.statusCritical)
                }
            }
            switch kind {
            case .receive:
                FormSection {
                    TextField("Note (optional)", text: $note).accessibilityIdentifier("note-field")
                } footer: {
                    Text("Added to what is on hand now: \(onHand).").accessibilityIdentifier("stock-effect")
                }
            case .spoilage:
                FormSection {
                    ReasonField(text: $note, suggestions: [
                        String(localized: "Out of date"), String(localized: "Dropped"), String(localized: "Damaged on delivery"),
                        String(localized: "Left out too long"),
                    ])
                } footer: {
                    Text("On hand now: \(onHand). For raw ingredients. Report cooked food on its ticket, so stock isn’t taken twice.")
                }
            case .count:
                FormSection {
                    Toggle("Stock moved while I was counting and I’m not sure it’s included", isOn: $ambiguous)
                        .accessibilityIdentifier("count-ambiguous")
                } footer: {
                    Text("Not sure? Relay marks the count “Needs recount”.")
                }
            case .countNow:
                FormSection {} footer: {
                    Text("On hand becomes this number. Stock held for tickets stays held.")
                }
            }
        }
        .onAppear { if unit.isEmpty { unit = ingredient.baseUnit } }
    }

    private func submit() async -> Bool {
        guard let parsed else { return false }
        var receipt: CommandReceipt?
        let ok = await runner.run("stock") {
            switch kind {
            case .receive:
                var payload: [String: JSONValue] = ["ingredientId": .string(ingredient.id), "quantity": .string(parsed), "unit": .string(unit)]
                if !note.isEmpty { payload["note"] = .string(note) }
                receipt = try await model.command("inventory.receive", .object(payload))
            case .spoilage:
                receipt = try await model.command("inventory.recordSpoilage", [
                    "ingredientId": .string(ingredient.id), "quantity": .string(parsed), "unit": .string(unit),
                    "reason": .string(ReasonField.clean(note)),
                ])
            case let .count(countId):
                receipt = try await model.command("inventory.recordCount", [
                    "countId": .string(countId), "observedQuantity": .string(parsed), "unit": .string(unit),
                    "timing": .string(ambiguous ? "ambiguous" : "confirmed"),
                ])
            case .countNow:
                receipt = try await model.command("inventory.countNow", [
                    "ingredientId": .string(ingredient.id), "observedQuantity": .string(parsed), "unit": .string(unit),
                ])
            }
        }
        if ok { done(receipt) }
        return ok
    }
}

struct ConversionSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let ingredient: IngredientDetail.Ingredient
    let done: () -> Void
    @State private var name = ""
    @State private var amount = ""

    var body: some View {
        FormSheet(title: String(localized: "Pack size"), confirmTitle: String(localized: "Save"),
                  confirmDisabled: name.trimmingCharacters(in: .whitespaces).isEmpty || Quantity.parseInput(amount) == nil, runner: runner, confirm: submit) {
            FormSection {
                TextField("Pack name, e.g. case", text: $name)
                    .textInputAutocapitalization(.never)
                    .accessibilityIdentifier("pack-name")
                TextField("\(Quantity.unitLabel(ingredient.baseUnit)) in one pack", text: $amount)
                    .keyboardType(.decimalPad)
                    .accessibilityIdentifier("pack-amount")
            } footer: {
                if Quantity.isWrong(amount) {
                    Text("Enter a number, for example 5 or 2.5.").foregroundStyle(Color.statusCritical)
                } else {
                    Text("Receive and count \(ingredient.name) by the pack. Relay still keeps stock in \(Quantity.unitLabel(ingredient.baseUnit)).")
                }
            }
        }
    }

    private func submit() async -> Bool {
        guard let value = Quantity.parseInput(amount) else { return false }
        let ok = await runner.run("conversion") {
            try await model.command("inventory.setConversion", [
                "ingredientId": .string(ingredient.id), "fromUnit": .string(name.trimmingCharacters(in: .whitespaces)), "basePerUnit": .string(value),
            ])
        }
        if ok { done() }
        return ok
    }
}

struct ThresholdSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let ingredient: IngredientDetail.Ingredient
    let done: () -> Void
    @State private var amount = ""

    var body: some View {
        FormSheet(title: String(localized: "Low-stock warning"), confirmTitle: String(localized: "Save"),
                  confirmDisabled: !amount.isEmpty && Quantity.parseInput(amount) == nil, runner: runner, confirm: submit) {
            FormSection {
                TextField("Warn when available is below (\(Quantity.unitLabel(ingredient.baseUnit)))", text: $amount)
                    .keyboardType(.decimalPad)
            } footer: {
                if Quantity.isWrong(amount) {
                    Text("Enter a number, for example 5 or 2.5.").foregroundStyle(Color.statusCritical)
                } else {
                    Text("Leave empty to turn the warning off.")
                }
            }
        }
        .onAppear {
            if let current = ingredient.lowStockThreshold { amount = Quantity.inputText(current) }
        }
    }

    private func submit() async -> Bool {
        let value: JSONValue = Quantity.parseInput(amount).map { .string($0) } ?? .null
        let ok = await runner.run("threshold") {
            try await model.command("inventory.updateIngredient", ["ingredientId": .string(ingredient.id), "lowStockThreshold": value])
        }
        if ok { done() }
        return ok
    }
}

/// Another name for the same ingredient. The server refuses a name that another one has.
struct RenameIngredientSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let ingredient: IngredientDetail.Ingredient
    /// Called with the new name.
    let done: (String) -> Void
    @State private var name: String

    init(ingredient: IngredientDetail.Ingredient, done: @escaping (String) -> Void) {
        self.ingredient = ingredient
        self.done = done
        _name = State(initialValue: ingredient.name)
    }

    private var typed: String { name.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        FormSheet(title: String(localized: "Rename"), confirmTitle: String(localized: "Save"),
                  confirmDisabled: typed.isEmpty || typed == ingredient.name, runner: runner, confirm: submit) {
            FormSection {
                TextField("Name", text: $name).accessibilityIdentifier("rename-ingredient")
            }
        }
    }

    private func submit() async -> Bool {
        let ok = await runner.run("rename") {
            try await model.command("inventory.updateIngredient", ["ingredientId": .string(ingredient.id), "name": .string(typed)])
        }
        if ok { done(typed) }
        return ok
    }
}
