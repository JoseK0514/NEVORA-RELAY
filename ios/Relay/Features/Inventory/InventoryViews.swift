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

/// Stock by ingredient: what runs low first, then the rest by name.
struct InventoryScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<InventoryList>("/inventory")
    let workspace: Workspace
    @StateObject private var feedback = ActionRunner()
    @State private var adding = false
    @State private var search = ""

    var body: some View {
        LoadedContent(loader: loader, retry: load) { inventory in
            let words = search.trimmingCharacters(in: .whitespaces)
            let low = matching(inventory.checkFirst, words)
            let rest = matching(inventory.theRest, words)
            List {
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
                } else if low.isEmpty, rest.isEmpty {
                    FormSection { NothingFound(words: words) }
                }
                if !low.isEmpty {
                    FormSection("Running low") { rows(low) }
                }
                if !rest.isEmpty {
                    if low.isEmpty {
                        // With nothing above it, it is simply the list.
                        FormSection { rows(rest) } footer: { Text("These are estimates until you count.") }
                    } else {
                        FormSection { rows(rest) } header: { Text("Everything else") } footer: { Text("These are estimates until you count.") }
                    }
                }
                if words.isEmpty { recipes(inventory) }
            }
            .glides(low.map(\.id))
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

    private func matching(_ ingredients: [InventoryList.Ingredient], _ words: String) -> [InventoryList.Ingredient] {
        words.isEmpty ? ingredients : ingredients.filter { $0.name.localizedStandardContains(words) }
    }

    private func rows(_ ingredients: [InventoryList.Ingredient]) -> some View {
        ForEach(ingredients) { ingredient in
            NavigationLink {
                IngredientDetailScreen(workspace: workspace, row: ingredient)
            } label: {
                IngredientRow(ingredient: ingredient)
            }
            .accessibilityIdentifier("ingredient-\(ingredient.name)")
        }
    }

    /// Recipes are in Menu. Somebody who may see stock but not the menu still reads them from here.
    @ViewBuilder private func recipes(_ inventory: InventoryList) -> some View {
        if workspace.canAny(["recipes.manage", "config.manage", "pos.manage"]) {
            if inventory.withoutRecipe > 0 {
                FormSection {
                    NavigationLink {
                        MenuScreen(workspace: workspace, show: .withoutRecipe)
                    } label: {
                        Text(inventory.withoutRecipe == 1 ? String(localized: "1 dish doesn’t track stock") : String(localized: "\(inventory.withoutRecipe) dishes don’t track stock"))
                    }
                    .accessibilityIdentifier("missing-coverage")
                }
            }
        } else {
            FormSection {
                NavigationLink {
                    RecipesScreen(workspace: workspace)
                } label: {
                    Label("Recipes", systemImage: "book")
                }
                .accessibilityIdentifier("inventory-recipes")
            }
            // They cannot put it right, and still have to know which dishes the numbers leave out.
            if !inventory.missingCoverage.isEmpty {
                FormSection {
                    ForEach(inventory.missingCoverage) { dish in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(dish.name).font(.headline)
                            if dish.missingRecipe { Text("No recipe · stock not tracked").font(.subheadline).foregroundStyle(Color.quiet) }
                            if dish.unrouted { Text("No station · tickets will be blocked").font(.subheadline).foregroundStyle(Color.statusWarning) }
                        }
                        .frame(minHeight: 44)
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Menu items not fully set up")
                } footer: {
                    Text("The owner or a manager can finish them in Menu.")
                }
            }
        }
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
                // Low is what its section says. These two ask for something else.
                if ingredient.quarantined {
                    StatusBadge(text: String(localized: "Needs recovery review"), tone: .critical)
                } else if ingredient.status == "negative" {
                    StockStatusBadge(status: ingredient.status)
                }
            }
            Text(figures).font(.subheadline).monospacedDigit().foregroundStyle(Color.quiet)
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .combine)
    }

    private var figures: String {
        var parts = [String(localized: "\(Quantity.display(ingredient.onHand, unit: ingredient.baseUnit)) on hand")]
        if let held = Quantity.decimal(ingredient.reserved), held != 0 {
            parts.append(String(localized: "\(Quantity.display(ingredient.reserved, unit: ingredient.baseUnit)) held for tickets"))
            // More is promised than there is: without this, "Below zero" stands beside an amount that is not.
            if ingredient.status == "negative", let left = Quantity.decimal(ingredient.available), left < 0 {
                parts.append(String(localized: "\(Quantity.display("\(left.magnitude)", unit: ingredient.baseUnit)) short"))
            }
        }
        if ingredient.openCountId != nil { parts.append(String(localized: "count in progress")) }
        return parts.joined(separator: " · ")
    }
}

/// An amount with its name above it, like the unit buttons: the name stays when a number is typed, and
/// has the whole width at every text size.
struct AmountField: View {
    let label: String
    @Binding var text: String
    let identifier: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            TextField(label, text: $text, prompt: Text(verbatim: "0"))
                .keyboardType(.decimalPad)
                .frame(minHeight: 44)
                .accessibilityIdentifier(identifier)
        }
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
                AmountField(label: String(localized: "On hand now (\(Quantity.unitLabel(unit)))"), text: $opening, identifier: "ingredient-opening")
                AmountField(label: String(localized: "Warn when below (\(Quantity.unitLabel(unit)))"), text: $threshold, identifier: "ingredient-threshold")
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
    /// The count whose sheet is open.
    @State private var counting: CountSession?
    /// The same one, until it is over on the server too. One that was opened here is not shown as left open meanwhile.
    @State private var ownCount: CountSession?
    /// How it ended, said once its sheet is gone.
    @State private var countEnd: CountSheet.End?
    /// Dropping a canceled count. The next one waits for it.
    @State private var closing: Task<Void, Never>?
    /// A count somebody left open, in the way of a new one.
    @State private var unfinished: IngredientDetail.Count?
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
        case receive, spoilage, conversion, threshold, rename

        var id: String {
            switch self {
            case .receive: return "receive"
            case .spoilage: return "spoilage"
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
                        // The lines of this card start where its edge is, not at a badge or a button's word.
                        StockLevel(ingredient: ingredient)
                            .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
                        if ingredient.status == "negative", (Quantity.decimal(ingredient.onHand) ?? 0) < 0 {
                            Label("More was used than recorded as received. Count this ingredient to correct it.", systemImage: "exclamationmark.triangle.fill")
                                .font(.subheadline)
                                .foregroundStyle(Color.statusCritical)
                        }
                        if workspace.can("inventory.manage") {
                            recordButtons(detail)
                                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                                .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
                        }
                        if let used = ingredient.usedToday, let wasted = ingredient.wastedToday {
                            usedAndWasted(used, wasted, unit: ingredient.baseUnit)
                                .foregroundStyle(Color.quiet)
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("stock-today")
                        } else if loader.partial, !loader.stale {
                            // Its place is kept, on one line or two, so the rows under it stay where they are.
                            // No line is drawn over an empty place, and none is kept when no answer came.
                            usedAndWasted("0", "0", unit: ingredient.baseUnit).hidden()
                                .listRowSeparator(.hidden)
                        }
                    } footer: {
                        // Its line stays, so the rows under it do not move when it was counted.
                        Text("An estimate until you count.")
                            .opacity(ingredient.estimated ? 1 : 0)
                            .accessibilityHidden(!ingredient.estimated)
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
                }

                if mode == .summary {
                    FormSection {
                        NavigationLink {
                            IngredientDetailScreen(workspace: workspace, ingredientId: ingredientId, name: ingredient.name, mode: .records)
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Details")
                                Text("Name, warning level, pack sizes, history")
                                    .font(.footnote)
                                    .foregroundStyle(Color.quiet)
                            }
                        }
                        .accessibilityIdentifier("ingredient-details")
                    }
                    if let count = openCount(detail) { countInProgress(count, unit: ingredient.baseUnit) }
                }

                if mode == .records, !detail.reservations.isEmpty {
                    FormSection("Held for open tickets") {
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

                // One that was canceled before an amount was typed says nothing about the stock.
                let closed = detail.counts.filter { $0.status != "open" && !($0.status == "void" && $0.observedQuantity == nil) }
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
            .glides(openCount(detail).map { [$0.id] } ?? [])
            .refreshable { await load() }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .receive:
                    StockEntrySheet(kind: .receive, ingredient: ingredient, conversions: detail.conversions) { receipt in saved(Self.withOnHand(String(localized: "Stock added."), receipt, unit: ingredient.baseUnit)) }
                case .spoilage:
                    StockEntrySheet(kind: .spoilage, ingredient: ingredient, conversions: detail.conversions) { receipt in saved(Self.withOnHand(String(localized: "Waste recorded."), receipt, unit: ingredient.baseUnit)) }
                case .conversion:
                    ConversionSheet(ingredient: ingredient) { saved(String(localized: "Pack size saved")) }
                case .threshold:
                    ThresholdSheet(ingredient: ingredient) { saved(String(localized: "Low-stock warning saved")) }
                case .rename:
                    RenameIngredientSheet(ingredient: ingredient) { saved(String(localized: "Renamed to \($0)")) }
                }
            }
            .sheet(item: $counting, onDismiss: countClosed) { session in
                CountSheet(session: session, ingredient: ingredient, conversions: detail.conversions) { countEnd = $0 }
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
        .confirmationDialog("This count isn’t finished", isPresented: Binding(get: { unfinished != nil }, set: { if !$0 { unfinished = nil } }), titleVisibility: .visible, presenting: unfinished) { count in
            Button("Start over", role: .destructive) { startCount(dropping: count) }
            Button("Cancel", role: .cancel) {}
        } message: { count in
            Text(OwnerWords.unfinishedCount(by: count.openedBy, amount: count.observedQuantity.map { Quantity.display($0, unit: loader.value?.ingredient.baseUnit) }))
        }
    }

    private func openCount(_ detail: IngredientDetail) -> IngredientDetail.Count? {
        let own = ownCount.flatMap { $0.startedHere ? $0.countId : nil }
        return detail.counts.first { $0.status == "open" && $0.id != own }
    }

    /// A count that waits for its amount, or for somebody who may finalize it.
    @ViewBuilder private func countInProgress(_ count: IngredientDetail.Count, unit: String) -> some View {
        FormSection {
            if let observed = count.observedQuantity {
                ValueRow(label: String(localized: "Counted"), value: Quantity.display(observed, unit: unit))
                if count.timing == "ambiguous" {
                    Label("Stock moved during the count and it’s unclear whether it was included.", systemImage: "questionmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(Color.statusWarning)
                }
            }
            if let by = count.openedBy { ValueRow(label: String(localized: "Counted by"), value: by) }
            if workspace.can("inventory.manage") {
                Button { resume(count) } label: {
                    Label(count.observedQuantity == nil ? "Enter counted amount" : "Change counted amount", systemImage: "pencil")
                }
                .frame(minHeight: 44)
                .accessibilityIdentifier("count-record")
            }
        } header: {
            Text("Count in progress")
        }
        if count.observedQuantity != nil {
            FormSection {
                if workspace.can("inventory.correct") {
                    ActionButton(title: String(localized: "Finalize count"), symbol: "checkmark.seal", pending: runner.isPending("finalize")) {
                        Task { await finalize(count, unit: unit) }
                    }
                    .formButton()
                    .accessibilityIdentifier("count-finalize")
                } else {
                    Text("An owner or manager finalizes this count.").foregroundStyle(Color.quiet)
                }
            } footer: {
                Text("Relay keeps what you received or used after the count started.")
            }
        }
        // Last, and apart from the two that people come here for.
        if workspace.can("inventory.manage") {
            FormSection {
                Button("Discard this count", role: .destructive) { voiding = count }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("count-discard")
            }
        }
    }

    private func finalize(_ count: IngredientDetail.Count, unit: String) async {
        var receipt: CommandReceipt?
        let ok = await runner.run("finalize") {
            receipt = try await model.command("inventory.finalizeCount", ["countId": .string(count.id)])
        }
        if ok { runner.confirm(Self.countFinalized(receipt, unit: unit)) }
        await load()
    }

    /// Two facts, not one sentence: no dot is left hanging when they take two lines.
    private func usedAndWasted(_ used: String, _ wasted: String, unit: String) -> some View {
        SideBySide(spacing: 16) {
            Text("Used today \(Quantity.display(used, unit: unit))")
            Text("Wasted today \(Quantity.display(wasted, unit: unit))")
        }
        .font(.subheadline)
        .monospacedDigit()
    }

    /// The three things people record about an ingredient, side by side; one under another at the
    /// largest text sizes, where three labels no longer fit across.
    @ViewBuilder private func recordButtons(_ detail: IngredientDetail) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            recordButton(String(localized: "Add stock"), symbol: "plus.circle", id: "action-receive") { sheet = .receive }
            recordButton(String(localized: "Count"), symbol: "number.circle", id: "action-count", pending: runner.isPending("open-count")) {
                countTapped(detail)
            }
            recordButton(String(localized: "Waste"), symbol: "trash", id: "action-spoilage") { sheet = .spoilage }
        }
        .disabled(runner.busy)
    }

    private func recordButton(_ title: String, symbol: String, id: String, pending: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: symbol).font(.title3).accessibilityHidden(true)
                    .opacity(pending ? 0 : 1)
                    .overlay { if pending { ProgressView().controlSize(.small) } }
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

    private func countTapped(_ detail: IngredientDetail) {
        guard let open = openCount(detail) else { return startCount() }
        // An empty count can still be in use on another screen, even for the same person.
        unfinished = open
    }

    private func countServer() -> CountSession.Server {
        let app = model, path = "/inventory/\(ingredientId)"
        return CountSession.Server(
            send: { try await app.command($0, $1) },
            read: { before in try await app.get(path, query: ["limit": "200", "beforeSequence": before.map { String($0) }]) }
        )
    }

    /// The count is open on the server before its sheet is: from then on nothing that moves is missed.
    private func startCount(dropping old: IngredientDetail.Count? = nil) {
        Task {
            await closing?.value
            var started: CountSession?
            await runner.run("open-count") {
                started = try await CountSession.start(ingredientId: ingredientId, finalizes: workspace.can("inventory.correct"), dropping: old?.id, server: countServer())
            }
            if let started {
                ownCount = started
                counting = started
            } else if runner.failure?.code == "COUNT_ALREADY_OPEN" {
                // Somebody opened it since this page was read.
                await load()
                guard let open = loader.value.flatMap(openCount) else { return }
                runner.failure = nil
                unfinished = open
            }
        }
    }

    private func resume(_ count: IngredientDetail.Count) {
        let session = CountSession(resuming: count, ingredientId: ingredientId, finalizes: workspace.can("inventory.correct"), server: countServer())
        ownCount = session
        counting = session
    }

    /// The sheet is gone: say what came of it, and drop the count if nothing did.
    private func countClosed() {
        let ended = countEnd, unit = loader.value?.ingredient.baseUnit ?? ""
        countEnd = nil
        switch ended {
        case let .saved(saved)?:
            runner.confirm(saved.waits
                ? String(localized: "Counted amount saved. An owner or manager finalizes it.")
                : Self.withOnHand(saved.earlier.map { String(localized: "Your first amount, \($0), was already saved. To change it, count again.") }
                    ?? Self.countSaved(saved.adjustment, unit: unit), saved.onHand, unit: unit))
        case let .again(why)?:
            runner.failure = ActionRunner.Failure(title: String(localized: "Nothing was saved"), message: why.words, reasons: [])
        case nil:
            break
        }
        let session = ownCount
        closing = Task {
            _ = await session?.discard()
            // If it could not be dropped, it is shown as the count it is: still open.
            await load()
            if ownCount === session { ownCount = nil }
        }
    }

    /// What was done, with what is on hand now when the server said so.
    static func withOnHand(_ said: String, _ receipt: CommandReceipt?, unit: String) -> String {
        withOnHand(said, receipt?.result["onHand"]?.stringValue, unit: unit)
    }

    static func withOnHand(_ said: String, _ onHand: String?, unit: String) -> String {
        guard let onHand, Quantity.decimal(onHand) != nil else { return said }
        return said + " " + String(localized: "\(Quantity.display(onHand, unit: unit)) on hand now.")
    }

    /// What a count did, in the words of the person who counted.
    static func countSaved(_ adjustment: String?, unit: String) -> String {
        guard let adjustment, let value = Quantity.decimal(adjustment) else {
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
                Button("Reverse") { correcting = movement }
                    .accessibilityLabel(Text(verbatim: [String(localized: "Reverse this entry"), Format.movement(movement.kind),
                                                        Quantity.signed(movement.quantity, unit: unit), Format.dateTime(movement.occurredAt, timeZone: workspace.timeZone)].joined(separator: ", ")))
                    .tint(Color.statusWarning)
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

/// How much of an ingredient there is and what is held, the first thing on its page.
private struct StockLevel: View {
    let ingredient: IngredientDetail.Ingredient

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            NameAndMore {
                VStack(alignment: .leading, spacing: 2) {
                    Text("On hand").font(.subheadline).foregroundStyle(Color.quiet)
                    Text(Quantity.display(ingredient.onHand, unit: ingredient.baseUnit)).font(.largeTitle.weight(.semibold)).monospacedDigit()
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("stock-on-hand")
            } more: {
                // Only what needs attention gets a badge; "In stock" says nothing the number does not.
                if ingredient.quarantined {
                    StatusBadge(text: String(localized: "Needs recovery review"), tone: .critical)
                } else if ingredient.status == "negative" || ingredient.status == "low" {
                    StockStatusBadge(status: ingredient.status)
                }
            }
            SideBySide(spacing: 16) {
                Text("\(Quantity.display(ingredient.reserved, unit: ingredient.baseUnit)) held for open tickets")
                    .accessibilityIdentifier("stock-reserved")
                Text("\(Quantity.display(ingredient.available, unit: ingredient.baseUnit)) available")
                    .accessibilityIdentifier("stock-available")
            }
            .font(.subheadline)
            .monospacedDigit()
            .foregroundStyle(Color.quiet)
        }
    }
}

/// An amount and its unit, in the base unit or a pack size.
private struct AmountSection: View {
    let ingredient: IngredientDetail.Ingredient
    let conversions: [IngredientDetail.Conversion]
    @Binding var quantity: String
    @Binding var unit: String

    private var wrong: Bool { Quantity.isWrong(quantity) }
    private var units: [String] { Quantity.entryUnits(for: ingredient.baseUnit, packs: conversions.map(\.fromUnit)) }

    var body: some View {
        FormSection {
            TextField("Quantity", text: $quantity)
                .keyboardType(.decimalPad)
                .accessibilityHint(wrong ? Text("Enter a number, for example 5 or 2.5.") : Text(verbatim: ""))
                .accessibilityIdentifier("quantity-field")
            if units.count > 1 {
                UnitButtons(units: units, unit: $unit)
            } else {
                ValueRow(label: String(localized: "Unit"), value: Quantity.unitLabel(unit))
            }
        } header: {
            Text(ingredient.name)
        } footer: {
            // Its line stays, so what is below does not move while an amount is typed.
            Text("Enter a number, for example 5 or 2.5.")
                .foregroundStyle(Color.statusCritical)
                .opacity(wrong ? 1 : 0)
                .accessibilityHidden(!wrong)
        }
    }
}

/// One count: type what is on the shelf and save. If something moved this ingredient meanwhile, it asks
/// once whether that is in the amount. Nobody has to know beforehand that it would.
struct CountSheet: View {
    enum End { case saved(CountSession.Saved), again(CountSession.Again) }

    @StateObject private var runner = ActionRunner()
    let session: CountSession
    let ingredient: IngredientDetail.Ingredient
    let conversions: [IngredientDetail.Conversion]
    /// Called just before the sheet closes, unless it was canceled.
    let ended: (End) -> Void
    @State private var quantity = ""
    @State private var unit: String
    @State private var asking = false
    /// What the question is about. It outlasts the question, whose words stay while it fades out.
    @State private var moves: StockMoves?
    @Environment(\.dismiss) private var dismiss

    init(session: CountSession, ingredient: IngredientDetail.Ingredient, conversions: [IngredientDetail.Conversion], ended: @escaping (End) -> Void) {
        self.session = session
        self.ingredient = ingredient
        self.conversions = conversions
        self.ended = ended
        _unit = State(initialValue: ingredient.baseUnit)
    }

    private var question: String { moves?.sentence(unit: ingredient.baseUnit) ?? "" }

    var body: some View {
        FormSheet(title: String(localized: "Count"), confirmTitle: String(localized: "Save"), confirmDisabled: Quantity.parseInput(quantity) == nil, staysPut: true,
                  runner: runner, confirm: save) {
            AmountSection(ingredient: ingredient, conversions: conversions, quantity: $quantity, unit: $unit)
            FormSection {} footer: {
                Text("Count everything on the shelf. What is held for tickets is part of it.")
            }
        }
        .alert(Text(verbatim: question), isPresented: $asking) {
            Button("Before") { answer(.before) }
            Button("After") { answer(.after) }
            Button("Not sure", role: .cancel) {
                ended(.again(.notSure))
                Task { dismiss() }
            }
        } message: {
            Text("Did you count before or after?")
        }
    }

    private func save() async -> Bool {
        guard let typed = Quantity.parseInput(quantity) else { return false }
        return await take { try await session.save(typed, unit: unit) }
    }

    private func answer(_ answer: CountSession.Answer) {
        Task {
            if await take({ try await session.answer(answer) }) { dismiss() }
        }
    }

    /// True when the count is over and the sheet can close.
    private func take(_ step: () async throws -> CountSession.Step) async -> Bool {
        var result: CountSession.Step?
        await runner.run("count") { result = try await step() }
        switch result {
        case let .ask(moved)?:
            moves = moved
            asking = true
            return false
        case let .saved(saved)?:
            ended(.saved(saved))
            return true
        case let .again(why)?:
            ended(.again(why))
            return true
        case nil:
            return false
        }
    }
}

/// Entering a delivery or waste.
struct StockEntrySheet: View {
    enum Kind { case receive, spoilage }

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

    private var parsed: String? { Quantity.parseInput(quantity) }
    private var onHand: String { Quantity.display(ingredient.onHand, unit: ingredient.baseUnit) }

    private var title: String {
        switch kind {
        case .receive: return String(localized: "Add stock")
        case .spoilage: return String(localized: "Record waste")
        }
    }

    private var valid: Bool {
        guard parsed != nil else { return false }
        return kind == .receive || ReasonField.valid(note)
    }

    var body: some View {
        FormSheet(title: title, confirmTitle: String(localized: "Save"), confirmDisabled: !valid, staysPut: true, runner: runner, confirm: submit) {
            AmountSection(ingredient: ingredient, conversions: conversions, quantity: $quantity, unit: $unit)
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
                AmountField(label: String(localized: "\(Quantity.unitLabel(ingredient.baseUnit)) in one pack"), text: $amount, identifier: "pack-amount")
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
                AmountField(label: String(localized: "Warn when available is below (\(Quantity.unitLabel(ingredient.baseUnit)))"), text: $amount, identifier: "threshold-amount")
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
