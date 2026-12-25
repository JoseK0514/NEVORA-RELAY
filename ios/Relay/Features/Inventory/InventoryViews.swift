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
    @StateObject private var loader = Loader<InventoryList>()
    let workspace: Workspace
    @StateObject private var feedback = ActionRunner()
    @State private var adding = false
    @State private var filter = "all"
    @State private var search = ""

    var body: some View {
        LoadedContent(loader: loader, retry: load) { inventory in
            List {
                Section {
                    Picker("Show", selection: $filter) {
                        Text("All").tag("all")
                        Text("Stock alerts").tag("attention")
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("inventory-filter")
                }
                let words = search.trimmingCharacters(in: .whitespaces)
                let shown = inventory.ingredients.filter { ingredient in
                    (filter == "all" || ingredient.status != "ok" || ingredient.quarantined || ingredient.openCountId != nil)
                        && (words.isEmpty || ingredient.name.localizedCaseInsensitiveContains(words))
                }
                if inventory.ingredients.isEmpty {
                    Section {
                        ContentUnavailableView {
                            Label("No ingredients yet", systemImage: "shippingbox")
                        } description: {
                            Text("Add the ingredients your recipes use, with what you have on hand today.")
                        }
                    }
                } else if shown.isEmpty, !words.isEmpty {
                    Section { ContentUnavailableView.search(text: words) }
                } else if shown.isEmpty {
                    Section {
                        // About ingredients only: menu items that still need setting up are listed below.
                        Label("No stock alerts", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                    }
                } else {
                    Section {
                        ForEach(shown) { ingredient in
                            NavigationLink {
                                IngredientDetailScreen(workspace: workspace, ingredientId: ingredient.id)
                            } label: {
                                IngredientRow(ingredient: ingredient)
                            }
                            .accessibilityIdentifier("ingredient-\(ingredient.name)")
                        }
                    } footer: {
                        Text("Balances are estimates worked out from recipes and recorded stock changes. Count to confirm.")
                    }
                }
                if !inventory.missingCoverage.isEmpty {
                    Section {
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
        .managerToolbar()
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
            HStack(alignment: .firstTextBaseline) {
                Text(ingredient.name).font(.headline)
                Spacer()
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
                .foregroundStyle(.secondary)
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
    @State private var unit = "kg"
    @State private var opening = ""
    @State private var threshold = ""

    private let units = ["kg", "g", "l", "ml", "each"]

    private var valid: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty
            && (opening.isEmpty || Quantity.parseInput(opening) != nil)
            && (threshold.isEmpty || Quantity.parseInput(threshold) != nil)
    }

    var body: some View {
        FormSheet(title: String(localized: "Add ingredient"), confirmTitle: String(localized: "Add"), confirmDisabled: !valid, runner: runner, confirm: submit) {
            Section {
                TextField("Name", text: $name).accessibilityIdentifier("ingredient-name")
                Picker("Tracked in", selection: $unit) {
                    ForEach(units, id: \.self) { Text(Quantity.unitLabel($0)).tag($0) }
                }
                .accessibilityIdentifier("ingredient-unit")
            } footer: {
                Text("Stock for this ingredient is always kept in this unit. Pack sizes like “case” can be added afterwards.")
            }
            Section {
                TextField("On hand now (\(Quantity.unitLabel(unit)))", text: $opening)
                    .keyboardType(.decimalPad)
                    .accessibilityIdentifier("ingredient-opening")
                TextField("Warn when below (\(Quantity.unitLabel(unit)))", text: $threshold)
                    .keyboardType(.decimalPad)
                    .accessibilityIdentifier("ingredient-threshold")
            } footer: {
                if !opening.isEmpty, Quantity.parseInput(opening) == nil {
                    Text("Enter a number, for example 5 or 2.5.").foregroundStyle(Color.statusCritical)
                }
            }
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
    @StateObject private var loader = Loader<IngredientDetail>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    let ingredientId: String
    @State private var sheet: StockSheet?
    @State private var correcting: IngredientDetail.Movement?
    @State private var voiding: IngredientDetail.Count?
    /// Earlier history loaded with "Show older entries".
    @State private var older: [IngredientDetail.Movement] = []
    @State private var olderCursor: Int?

    enum StockSheet: Identifiable {
        case receive, spoilage, record(IngredientDetail.Count), conversion, threshold

        var id: String {
            switch self {
            case .receive: return "receive"
            case .spoilage: return "spoilage"
            case let .record(count): return "record-\(count.id)"
            case .conversion: return "conversion"
            case .threshold: return "threshold"
            }
        }
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { detail in
            let ingredient = detail.ingredient
            List {
                Section {
                    StockFigures(onHand: ingredient.onHand, reserved: ingredient.reserved, available: ingredient.available, unit: ingredient.baseUnit)
                    HStack {
                        StockStatusBadge(status: ingredient.status)
                        if ingredient.quarantined { StatusBadge(text: String(localized: "Needs recovery review"), tone: .critical) }
                    }
                    if ingredient.status == "negative" {
                        Label("More was used than recorded as received. Count this ingredient to correct it.", systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline)
                            .foregroundStyle(Color.statusCritical)
                    }
                    if let threshold = ingredient.lowStockThreshold {
                        ValueRow(label: String(localized: "Low-stock warning"), value: String(localized: "Below \(Quantity.display(threshold, unit: ingredient.baseUnit))"))
                    }
                    if workspace.can("inventory.manage") {
                        Button { sheet = .threshold } label: {
                            Label(ingredient.lowStockThreshold == nil ? "Set a low-stock warning" : "Change low-stock warning", systemImage: "bell")
                        }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("action-threshold")
                    }
                } footer: {
                    if ingredient.estimated {
                        Text("Estimate. Recipe quantities are averages, so the real amount on the shelf can differ until you count.")
                    }
                }

                if workspace.can("inventory.manage") {
                    Section("Record") {
                        Button { sheet = .receive } label: { Label("Receive stock", systemImage: "arrow.down.circle") }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("action-receive")
                        Button { sheet = .spoilage } label: { Label("Record spoilage", systemImage: "trash") }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("action-spoilage")
                        if !detail.counts.contains(where: { $0.status == "open" }) {
                            Button {
                                Task {
                                    let started = await runner.run("open-count") {
                                        try await model.command("inventory.openCount", ["ingredientId": .string(ingredientId)])
                                    }
                                    await load()
                                    // Starting a count is always followed by entering it, so go straight there.
                                    if started, let count = loader.value?.counts.first(where: { $0.status == "open" }) {
                                        sheet = .record(count)
                                    }
                                }
                            } label: {
                                Label("Start a count", systemImage: "number.circle")
                            }
                            .frame(minHeight: 44)
                            .disabled(runner.busy)
                            .accessibilityIdentifier("action-count")
                        }
                    }
                }

                ForEach(detail.counts.filter { $0.status == "open" }) { count in
                    Section {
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
                        if workspace.can("inventory.correct"), count.observedQuantity != nil {
                            ActionButton(title: String(localized: "Finalize count"), symbol: "checkmark.seal", pending: runner.isPending("finalize")) {
                                Task {
                                    await runner.run("finalize", success: String(localized: "Count finalized")) {
                                        try await model.command("inventory.finalizeCount", ["countId": .string(count.id)])
                                    }
                                    await load()
                                }
                            }
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                            .accessibilityIdentifier("count-finalize")
                        }
                        if workspace.can("inventory.manage") {
                            Button("Discard this count", role: .destructive) { voiding = count }
                                .frame(minHeight: 44)
                        }
                    } header: {
                        Text("Count in progress")
                    } footer: {
                        Text("Stock received or used after the count started is kept: finalizing adjusts only the difference found at the moment the count began.")
                    }
                }

                if !detail.reservations.isEmpty {
                    Section("Reserved for tickets") {
                        ForEach(detail.reservations) { reservation in
                            NavigationLink {
                                OrderDetailScreen(workspace: workspace, orderId: reservation.orderId)
                            } label: {
                                ValueRow(label: "#\(reservation.orderReference) · \(reservation.itemName ?? "") · portion \(reservation.portionNo)",
                                         value: Quantity.display(reservation.quantity, unit: ingredient.baseUnit))
                            }
                            .disabled(!workspace.can("orders.view"))
                        }
                    }
                }

                Section {
                    if detail.movements.isEmpty {
                        Text("No stock changes recorded yet.").foregroundStyle(.secondary)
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
                    Text(workspace.can("inventory.correct")
                        ? String(localized: "History is never edited. To undo a delivery, spoilage or opening amount, touch and hold it and choose “Reverse this entry”.")
                        : String(localized: "History is never edited. A correction adds a new entry linked to the one it reverses."))
                }

                let closed = detail.counts.filter { $0.status != "open" }
                if !closed.isEmpty {
                    Section("Past counts") {
                        ForEach(closed) { count in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    countBadge(count)
                                    Spacer()
                                    if let at = count.finalizedAt {
                                        Text(Format.dateTime(at, timeZone: workspace.timeZone)).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                Text("Expected \(Quantity.display(count.expectedAtCutoff, unit: ingredient.baseUnit)) · counted \(Quantity.display(count.observedQuantity, unit: ingredient.baseUnit))" + (count.adjustment.map { " · adjusted \(Quantity.signed($0, unit: ingredient.baseUnit))" } ?? ""))
                                    .font(.subheadline)
                                    .monospacedDigit()
                                if let reason = count.statusReason { Text(reason).font(.subheadline).foregroundStyle(.secondary) }
                                if let by = count.finalizedBy { Text("By \(by)").font(.caption).foregroundStyle(.secondary) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }

                Section {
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
                    Section("Used in") {
                        ForEach(detail.usedByRecipes) { recipe in Text(recipe.name) }
                    }
                }
            }
            .refreshable { await load() }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .receive:
                    StockEntrySheet(kind: .receive, ingredient: ingredient, conversions: detail.conversions) { saved(String(localized: "Stock received")) }
                case .spoilage:
                    StockEntrySheet(kind: .spoilage, ingredient: ingredient, conversions: detail.conversions) { saved(String(localized: "Spoilage recorded")) }
                case let .record(count):
                    StockEntrySheet(kind: .count(count.id), ingredient: ingredient, conversions: detail.conversions) {
                        saved(String(localized: "Counted amount saved. Finalize the count to apply it."))
                    }
                case .conversion:
                    ConversionSheet(ingredient: ingredient) { saved(String(localized: "Pack size saved")) }
                case .threshold:
                    ThresholdSheet(ingredient: ingredient) { saved(String(localized: "Low-stock warning saved")) }
                }
            }
        }
        .navigationTitle(loader.value?.ingredient.name ?? String(localized: "Ingredient"))
        .navigationBarTitleDisplayMode(.inline)
        .managerToolbar()
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
        .sheet(item: $correcting) { movement in
            ReasonSheet(title: String(localized: "Reverse this entry?"),
                        message: String(localized: "A new entry is added that undoes “\(movementTitle(movement))”. Both stay in the history."),
                        confirmTitle: String(localized: "Reverse"),
                        suggestions: [String(localized: "Entered twice"), String(localized: "Wrong amount"), String(localized: "Wrong ingredient")],
                        submit: { reason in
                            try await model.command("inventory.correctMovement", ["movementId": .string(movement.id), "reason": .string(reason)])
                        }, done: { saved(String(localized: "Entry reversed")) })
        }
        .confirmationDialog("Discard this count?", isPresented: Binding(get: { voiding != nil }, set: { if !$0 { voiding = nil } }), titleVisibility: .visible, presenting: voiding) { count in
            Button("Discard count", role: .destructive) {
                Task {
                    await runner.run("void") {
                        try await model.command("inventory.voidCount", ["countId": .string(count.id), "reason": "Discarded before finalizing"])
                    }
                    await load()
                }
            }
            Button("Keep counting", role: .cancel) {}
        }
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
            HStack(alignment: .firstTextBaseline) {
                Text(movementTitle(movement)).font(.headline)
                Spacer()
                Text(Quantity.signed(movement.quantity, unit: unit)).monospacedDigit().font(.headline)
            }
            Text(trace(movement)).font(.subheadline).foregroundStyle(.secondary)
            if let reason = movement.reason, !reason.isEmpty {
                Text("Reason: \(reason)").font(.subheadline).foregroundStyle(.secondary)
            }
            Text("On hand after: \(Quantity.display(movement.onHandAfter, unit: unit))").font(.caption).monospacedDigit().foregroundStyle(.secondary)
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
                NavigationLink { OrderDetailScreen(workspace: workspace, orderId: orderId) } label: { content }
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
        .contextMenu {
            if canCorrect(movement) {
                Button { correcting = movement } label: { Label("Reverse this entry", systemImage: "arrow.uturn.backward") }
            }
        }
    }

    private func canCorrect(_ movement: IngredientDetail.Movement) -> Bool {
        workspace.can("inventory.correct") && ["receipt", "spoilage", "opening"].contains(movement.kind)
            && movement.correctedByMovementId == nil && movement.correctsMovementId == nil
    }

    private func movementTitle(_ movement: IngredientDetail.Movement) -> String {
        switch movement.kind {
        case "consumption": return String(localized: "Used for a ticket")
        case "receipt": return String(localized: "Received")
        case "spoilage": return String(localized: "Spoilage")
        case "opening": return String(localized: "Opening amount")
        case "count_adjustment": return String(localized: "Count adjustment")
        case "correction": return String(localized: "Correction")
        default: return Format.humanize(movement.kind)
        }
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
        parts.append(movement.actor ?? String(localized: "System"))
        if let device = movement.device { parts.append(device) }
        parts.append(Format.dateTime(movement.occurredAt, timeZone: workspace.timeZone))
        return parts.joined(separator: " · ")
    }

    private func load() async {
        await loader.load { try await model.get("/inventory/\(ingredientId)", query: ["limit": "100"]) }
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
    }

    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let kind: Kind
    let ingredient: IngredientDetail.Ingredient
    let conversions: [IngredientDetail.Conversion]
    let done: () -> Void
    @State private var quantity = ""
    @State private var unit = ""
    @State private var note = ""
    @State private var ambiguous = false

    private var units: [String] { [ingredient.baseUnit] + conversions.map(\.fromUnit).filter { $0 != ingredient.baseUnit } }
    private var parsed: String? { Quantity.parseInput(quantity) }

    private var title: String {
        switch kind {
        case .receive: return String(localized: "Receive stock")
        case .spoilage: return String(localized: "Record spoilage")
        case .count: return String(localized: "Counted amount")
        }
    }

    private var valid: Bool {
        guard parsed != nil else { return false }
        if case .spoilage = kind { return ReasonField.valid(note) }
        return true
    }

    var body: some View {
        FormSheet(title: title, confirmTitle: String(localized: "Save"), confirmDisabled: !valid, runner: runner, confirm: submit) {
            Section {
                TextField("Quantity", text: $quantity)
                    .keyboardType(.decimalPad)
                    .accessibilityIdentifier("quantity-field")
                Picker("Unit", selection: $unit) {
                    ForEach(units, id: \.self) { Text(Quantity.unitLabel($0)).tag($0) }
                }
                .accessibilityIdentifier("unit-picker")
            } header: {
                Text(ingredient.name)
            } footer: {
                if !quantity.isEmpty, parsed == nil {
                    Text("Enter a number, for example 5 or 2.5.").foregroundStyle(Color.statusCritical)
                }
            }
            switch kind {
            case .receive:
                Section { TextField("Note (optional)", text: $note).accessibilityIdentifier("note-field") }
            case .spoilage:
                Section {
                    ReasonField(text: $note, suggestions: [
                        String(localized: "Out of date"), String(localized: "Dropped"), String(localized: "Damaged on delivery"),
                        String(localized: "Left out too long"),
                    ])
                } footer: {
                    Text("For raw ingredients that were thrown away. Cooked food that was wasted is recorded on the ticket instead, so stock isn’t taken twice.")
                }
            case .count:
                Section {
                    Toggle("Stock moved while I was counting and I’m not sure it’s included", isOn: $ambiguous)
                        .accessibilityIdentifier("count-ambiguous")
                } footer: {
                    Text("If you’re not sure, the count is marked “Needs recount” instead of guessing.")
                }
            }
        }
        .onAppear { if unit.isEmpty { unit = ingredient.baseUnit } }
    }

    private func submit() async -> Bool {
        guard let parsed else { return false }
        let ok = await runner.run("stock") {
            switch kind {
            case .receive:
                var payload: [String: JSONValue] = ["ingredientId": .string(ingredient.id), "quantity": .string(parsed), "unit": .string(unit)]
                if !note.isEmpty { payload["note"] = .string(note) }
                try await model.command("inventory.receive", .object(payload))
            case .spoilage:
                try await model.command("inventory.recordSpoilage", [
                    "ingredientId": .string(ingredient.id), "quantity": .string(parsed), "unit": .string(unit),
                    "reason": .string(ReasonField.clean(note)),
                ])
            case let .count(countId):
                try await model.command("inventory.recordCount", [
                    "countId": .string(countId), "observedQuantity": .string(parsed), "unit": .string(unit),
                    "timing": .string(ambiguous ? "ambiguous" : "confirmed"),
                ])
            }
        }
        if ok { done() }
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
            Section {
                TextField("Pack name, e.g. case", text: $name)
                    .textInputAutocapitalization(.never)
                    .accessibilityIdentifier("pack-name")
                TextField("\(Quantity.unitLabel(ingredient.baseUnit)) in one pack", text: $amount)
                    .keyboardType(.decimalPad)
                    .accessibilityIdentifier("pack-amount")
            } footer: {
                Text("Lets you receive and count \(ingredient.name) by the pack. Stock is still kept in \(Quantity.unitLabel(ingredient.baseUnit)).")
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
            Section {
                TextField("Warn when available is below (\(Quantity.unitLabel(ingredient.baseUnit)))", text: $amount)
                    .keyboardType(.decimalPad)
            } footer: {
                Text("Leave empty to turn the warning off.")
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
