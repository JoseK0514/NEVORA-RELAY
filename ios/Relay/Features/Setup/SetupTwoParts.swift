import SwiftUI

// Setup in two parts. Part 1 gets the kitchen screens working the same day: stations, the menu
// sent to them a category at a time, and a first ticket. Part 2 is stock, which grows item by
// item afterwards: a recipe for each best seller, then one list for the opening count.

/// Ready-made station names, so the first stations are one tap each.
enum StationPresets {
    static let names = [String(localized: "Grill"), String(localized: "Fryer"), String(localized: "Prep"), String(localized: "Pickup")]

    /// The presets this restaurant does not have yet.
    static func missing(from stations: [StationRef]) -> [String] {
        names.filter { name in !stations.contains { $0.label.compare(name, options: .caseInsensitive) == .orderedSame } }
    }
}

// MARK: - Routing by category

/// Sends each menu category to its stations in one step, instead of item by item.
struct CategoryRoutingScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<MenuCatalog>()
    @StateObject private var feedback = ActionRunner()
    let workspace: Workspace
    @State private var editing: MenuCatalog.Category?

    private var canEdit: Bool { workspace.canAny(["config.manage", "recipes.manage"]) }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { menu in
            List {
                if menu.items.isEmpty {
                    ContentUnavailableView {
                        Label("No menu items", systemImage: "menucard")
                    } description: {
                        Text("Connect the POS and import its menu first.")
                    }
                } else if menu.stations.isEmpty {
                    ContentUnavailableView {
                        Label("No stations yet", systemImage: "square.grid.2x2")
                    } description: {
                        Text("Choose your stations first, then come back to send the menu to them.")
                    }
                } else {
                    Section {
                        ForEach(menu.categories) { category in
                            Button {
                                editing = category
                            } label: {
                                categoryRow(category, menu)
                            }
                            .disabled(!canEdit)
                            .accessibilityIdentifier("category-\(category.name ?? "none")")
                        }
                    } header: {
                        Text("Categories from your POS")
                    } footer: {
                        Text("Every item in a category goes to the stations you choose. An item with more than one station is ready only when each has marked it ready.")
                    }
                    Section {
                        NavigationLink {
                            MenuRoutingScreen(workspace: workspace)
                        } label: {
                            Label("One item at a time", systemImage: "list.bullet")
                        }
                        .accessibilityIdentifier("routing-by-item")
                    } footer: {
                        Text("For an item that goes somewhere different from the rest of its category.")
                    }
                }
            }
            .refreshable { await load() }
            .sheet(item: $editing) { category in
                CategoryStationsSheet(category: category, stations: menu.stations) { count in
                    feedback.confirm(count == 1 ? String(localized: "1 item sent to its stations") : String(localized: "\(count) items sent to their stations"))
                    Task { await load() }
                }
            }
        }
        .navigationTitle("Send the menu to stations")
        .navigationBarTitleDisplayMode(.inline)
        .managerToolbar()
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    private func categoryRow(_ category: MenuCatalog.Category, _ menu: MenuCatalog) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(category.name ?? String(localized: "No category")).font(.headline).foregroundStyle(.primary)
                Text(category.items == 1 ? String(localized: "1 item") : String(localized: "\(category.items) items"))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Text(Self.stationText(category, menu.stations))
                    .font(.subheadline)
                    .foregroundStyle(category.routed == category.items ? Color.secondary : Color.statusWarning)
            }
            Spacer(minLength: 8)
            if category.routed == category.items {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.statusGood).accessibilityHidden(true)
            }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// Where a category's items go, in words.
    static func stationText(_ category: MenuCatalog.Category, _ stations: [StationRef]) -> String {
        if category.routed == 0 { return String(localized: "No station yet · tickets will be blocked") }
        guard let ids = category.stationIds else {
            return category.routed < category.items
                ? String(localized: "\(category.routed) of \(category.items) items have a station")
                : String(localized: "Its items go to different stations")
        }
        let labels = ids.compactMap { id in stations.first { $0.id == id }?.label }
        return String(localized: "Goes to \(labels.joined(separator: " + "))")
    }

    private func load() async {
        await loader.load { try await model.get("/menu") }
    }
}

/// The stations for one menu category.
struct CategoryStationsSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let category: MenuCatalog.Category
    let stations: [StationRef]
    /// Called with the number of items in the category once they are routed.
    let done: (Int) -> Void
    @State private var stationIds: Set<String> = []

    var body: some View {
        FormSheet(title: category.name ?? String(localized: "No category"), confirmTitle: String(localized: "Save"),
                  confirmDisabled: stationIds.isEmpty, runner: runner, confirm: submit) {
            Section {
                ForEach(stations) { station in
                    Toggle(station.label, isOn: Binding(
                        get: { stationIds.contains(station.id) },
                        set: { if $0 { stationIds.insert(station.id) } else { stationIds.remove(station.id) } }
                    ))
                    .accessibilityIdentifier("category-station-\(station.label)")
                }
            } header: {
                Text("Stations that prepare it")
            } footer: {
                Text(category.items == 1
                    ? String(localized: "The 1 item in this category goes to the stations switched on.")
                    : String(localized: "All \(category.items) items in this category go to the stations switched on. Orders waiting for a station go to the kitchen; tickets already there stay where they are."))
            }
        }
        .onAppear { stationIds = Set(category.stationIds ?? []) }
    }

    private func submit() async -> Bool {
        let ordered = stations.map(\.id).filter(stationIds.contains)
        let ok = await runner.run("route") {
            try await model.command("config.routeCategory", [
                "category": category.name.map(JSONValue.string) ?? JSONValue.null,
                "stationIds": .array(ordered.map { .string($0) }),
            ])
        }
        if ok { done(category.items) }
        return ok
    }
}

// MARK: - A first ticket

/// The last step before the kitchen is live: seeing one ticket arrive on the kitchen screen.
struct TestTicketScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<SetupProgress>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace

    var body: some View {
        LoadedContent(loader: loader, retry: load) { setup in
            let arrived = setup.steps.first { $0.key == "test_ticket" }?.done ?? false
            List {
                Section {
                    if arrived {
                        Label("A ticket has reached the kitchen", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(Color.statusGood)
                            .accessibilityIdentifier("test-ticket-arrived")
                        Text("Open the Kitchen tab to see it the way your staff will. It also appears on every paired kitchen screen whose station prepares it.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    } else {
                        Label("No ticket has arrived yet", systemImage: "clock")
                            .accessibilityIdentifier("test-ticket-waiting")
                        Text("Ring up one order on your POS, the way you would for a guest. It should appear on the Kitchen tab within a few seconds.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                #if DEBUG
                if workspace.can("pos.manage"), model.meta?.developmentControls == true {
                    Section {
                        ActionButton(title: String(localized: "Send a test ticket"), symbol: "paperplane", pending: runner.isPending("test-ticket")) {
                            Task { await sendFromSimulatedPOS() }
                        }
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("send-test-ticket")
                    } header: {
                        Text("Testing tools")
                    } footer: {
                        Text("Sends one synthetic ticket from the Simulated POS through the same intake path a real POS uses. Not part of release builds.")
                    }
                }
                #endif
            }
            .refreshable { await load() }
        }
        .navigationTitle("Send a test ticket")
        .navigationBarTitleDisplayMode(.inline)
        .managerToolbar()
        .task(id: live.changeCount) { await load() }
        // A ticket rung up on the POS arrives on its own time: keep looking while this screen is open.
        .task {
            while !Task.isCancelled, !arrived {
                try? await Task.sleep(for: .seconds(3))
                if Task.isCancelled { return }
                await load()
            }
        }
        .actionFeedback(runner)
    }

    private var arrived: Bool {
        loader.value?.steps.first { $0.key == "test_ticket" }?.done ?? false
    }

    #if DEBUG
    /// One portion of the first item in the Simulated POS's catalog.
    private func sendFromSimulatedPOS() async {
        await runner.run("test-ticket", success: String(localized: "Test ticket sent to the kitchen")) {
            let state: SimState = try await model.get("/dev/simpos/state")
            // An item sold by the portion, so the test ticket is one plain portion.
            guard let item = state.catalog.items.first(where: { $0.soldBy != "WEIGHT" }) ?? state.catalog.items.first else { throw APIError.notConfigured }
            let line: JSONValue = ["catalogId": .string(item.id), "qty": "1", "hold": "NONE", "mods": .array([])]
            let _: JSONValue = try await model.post("/dev/simpos/orders", body: ["table": "1", "items": .array([line])])
        }
        await load()
    }
    #endif

    private func load() async {
        await loader.load { try await model.get("/setup") }
    }
}

// MARK: - Recipes for the best sellers

/// The menu, with the items that do not track stock yet first. Tapping one writes its recipe and
/// links it in the same step.
struct BestSellersScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<MenuCatalog>()
    @StateObject private var feedback = ActionRunner()
    let workspace: Workspace
    @State private var writing: MenuCatalog.Item?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { menu in
            let without = menu.items.filter { $0.recipeId == nil }
            let with = menu.items.filter { $0.recipeId != nil }
            List {
                if menu.items.isEmpty {
                    ContentUnavailableView {
                        Label("No menu items", systemImage: "menucard")
                    } description: {
                        Text("Connect the POS and import its menu first.")
                    }
                } else {
                    Section {
                        Text(with.count == 1 ? String(localized: "1 of \(menu.items.count) items tracks stock") : String(localized: "\(with.count) of \(menu.items.count) items track stock"))
                            .font(.headline)
                            .accessibilityIdentifier("coverage-summary")
                        Text("Start with your ten best sellers. An item without a recipe still goes through the kitchen; it just doesn’t change stock.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    if !without.isEmpty {
                        Section("No recipe yet") {
                            ForEach(without) { item in
                                Button {
                                    writing = item
                                } label: {
                                    NameAndMore {
                                        Text(Self.title(item)).foregroundStyle(.primary)
                                    } more: {
                                        Label("Write recipe", systemImage: "plus.circle").labelStyle(.titleAndIcon).font(.subheadline)
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                                .disabled(!workspace.can("recipes.manage"))
                                .accessibilityIdentifier("bestseller-\(item.name)")
                            }
                        }
                    }
                    if !with.isEmpty {
                        Section("Tracks stock") {
                            ForEach(with) { item in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(Self.title(item))
                                        if let recipe = item.recipeName {
                                            Text("Recipe: \(recipe)").font(.subheadline).foregroundStyle(.secondary)
                                        }
                                    }
                                    Spacer(minLength: 8)
                                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.statusGood).accessibilityHidden(true)
                                }
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("tracked-\(item.name)")
                            }
                        }
                    }
                    Section {
                        NavigationLink {
                            RecipesScreen(workspace: workspace)
                        } label: {
                            Label("All recipes", systemImage: "book")
                        }
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Recipes for your best sellers")
        .navigationBarTitleDisplayMode(.inline)
        .managerToolbar()
        .sheet(item: $writing) { item in
            RecipeEditorSheet(existing: nil, menuItem: item) {
                feedback.confirm(String(localized: "\(item.name) now tracks stock"))
                Task { await load() }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    static func title(_ item: MenuCatalog.Item) -> String {
        item.variationName.map { "\(item.name) (\($0))" } ?? item.name
    }

    private func load() async {
        await loader.load { try await model.get("/menu") }
    }
}

// MARK: - Opening count

/// One list of every ingredient: type what is on the shelf, save once.
struct OpeningCountScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<InventoryList>()
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    /// What has been typed, by ingredient. A line left empty is not counted.
    @State private var typed: [String: String] = [:]
    @Environment(\.dynamicTypeSize) private var typeSize

    /// At the largest text sizes the amount goes under the ingredient's name. One layout that changes
    /// its direction, so a field being typed into stays the same field.
    private var countLayout: AnyLayout {
        typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
    }

    private func lines(_ inventory: InventoryList) -> [(ingredient: InventoryList.Ingredient, quantity: String)] {
        inventory.ingredients.compactMap { ingredient in
            guard let text = typed[ingredient.id], !text.trimmingCharacters(in: .whitespaces).isEmpty, let quantity = Quantity.parseInput(text) else { return nil }
            return (ingredient, quantity)
        }
    }

    private func invalid(_ inventory: InventoryList) -> Bool {
        inventory.ingredients.contains { ingredient in
            guard let text = typed[ingredient.id], !text.trimmingCharacters(in: .whitespaces).isEmpty else { return false }
            return Quantity.parseInput(text) == nil
        }
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { inventory in
            let ready = lines(inventory)
            List {
                if inventory.ingredients.isEmpty {
                    ContentUnavailableView {
                        Label("No ingredients yet", systemImage: "shippingbox")
                    } description: {
                        Text("Ingredients are created while you write recipes. Come back here to count them.")
                    }
                } else if !workspace.can("inventory.correct") {
                    ContentUnavailableView {
                        Label("No access", systemImage: "lock.fill")
                    } description: {
                        Text("Counting sets what is on hand, so it needs someone who may correct stock. Ask an owner or manager.")
                    }
                } else {
                    Section {
                        ForEach(inventory.ingredients) { ingredient in
                            countLayout {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ingredient.name)
                                    Text("Books say \(Quantity.display(ingredient.onHand, unit: ingredient.baseUnit))")
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                HStack(spacing: 12) {
                                    TextField("Counted", text: Binding(get: { typed[ingredient.id] ?? "" }, set: { typed[ingredient.id] = $0 }))
                                        .keyboardType(.decimalPad)
                                        .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
                                        .frame(minWidth: 80, maxWidth: typeSize.isAccessibilitySize ? .infinity : 110, minHeight: 44)
                                        .accessibilityLabel(Text("Counted \(ingredient.name), in \(Quantity.unitLabel(ingredient.baseUnit))"))
                                        .accessibilityIdentifier("opening-\(ingredient.name)")
                                    Text(Quantity.unitLabel(ingredient.baseUnit)).foregroundStyle(.secondary).fixedSize().accessibilityHidden(true)
                                }
                            }
                        }
                    } header: {
                        Text("What is on the shelf")
                    } footer: {
                        if invalid(inventory) {
                            Text("One of the amounts isn’t a number. Use digits, for example 5 or 2.5.").foregroundStyle(Color.statusCritical)
                        } else {
                            Text("Fill in what you counted and leave the rest empty. On hand becomes the number you type; stock held for open tickets stays held.")
                        }
                    }
                    Section {
                        ActionButton(title: ready.count == 1 ? String(localized: "Save 1 count") : String(localized: "Save \(ready.count) counts"),
                                     symbol: "checkmark.seal", pending: runner.isPending("opening"), disabled: ready.isEmpty || invalid(inventory)) {
                            Task { await save(ready) }
                        }
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("opening-save")
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await load() }
        }
        .navigationTitle("Opening count")
        .navigationBarTitleDisplayMode(.inline)
        .managerToolbar()
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    private func save(_ ready: [(ingredient: InventoryList.Ingredient, quantity: String)]) async {
        let counts: [JSONValue] = ready.map { line in
            ["ingredientId": .string(line.ingredient.id), "observedQuantity": .string(line.quantity), "unit": .string(line.ingredient.baseUnit)]
        }
        let ok = await runner.run("opening", success: ready.count == 1 ? String(localized: "1 ingredient counted. On hand is now what you typed.") : String(localized: "\(ready.count) ingredients counted. On hand is now what you typed.")) {
            try await model.command("inventory.countMany", ["opening": true, "counts": .array(counts)])
        }
        if ok {
            typed = [:]
            await load()
        }
    }

    private func load() async {
        await loader.load { try await model.get("/inventory") }
    }
}
