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
    @StateObject private var loader = Loader<MenuCatalog>("/menu")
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
                        Text("Connect the POS and import its menu first.").foregroundStyle(Color.quiet)
                    }
                } else if menu.stations.isEmpty {
                    ContentUnavailableView {
                        Label("No stations yet", systemImage: "square.grid.2x2")
                    } description: {
                        Text("Choose your stations first, then come back to send the menu to them.").foregroundStyle(Color.quiet)
                    }
                } else {
                    FormSection {
                        ForEach(menu.categories) { category in
                            RowButton(allowed: canEdit) {
                                editing = category
                            } label: {
                                categoryRow(category, menu)
                            }
                            .accessibilityIdentifier("category-\(category.name ?? "none")")
                        }
                    } header: {
                        Text("Categories from your POS")
                    } footer: {
                        Text("An item with several stations is ready when all of them are.")
                    }
                    FormSection {
                        NavigationLink {
                            MenuRoutingScreen(workspace: workspace)
                        } label: {
                            Label("One item at a time", systemImage: "list.bullet")
                        }
                        .accessibilityIdentifier("routing-by-item")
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
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    private func categoryRow(_ category: MenuCatalog.Category, _ menu: MenuCatalog) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(category.name ?? String(localized: "No category")).font(.headline).foregroundStyle(.primary)
                Text(category.items == 1 ? String(localized: "1 item") : String(localized: "\(category.items) items"))
                    .font(.subheadline)
                    .foregroundStyle(Color.quiet)
                Text(Self.stationText(category, menu.stations))
                    .font(.subheadline)
                    .foregroundStyle(category.routed == category.items ? Color.quiet : Color.statusWarning)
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
            FormSection {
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
                    : String(localized: "Sends all \(category.items) items to these stations. Portions already in the kitchen stay where they are."))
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
    @StateObject private var loader = Loader<SetupProgress>("/setup")
    @StateObject private var pos = Loader<IntegrationStatus>("/integration")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace

    private var canSendOne: Bool {
        #if DEBUG
        return workspace.can("pos.manage") && model.meta?.developmentControls == true
        #else
        return false
        #endif
    }

    /// The practice POS has no till to ring up an order on.
    private var ownPOSFirst: Bool { pos.value?.connection?.provider == "simulated" && !canSendOne }

    private var mayReadPOS: Bool { workspace.canAny(["pos.manage", "diagnostics.view"]) }
    /// Which of the two sentences is right is not known yet: its place stays empty until it is.
    private var unsure: Bool { mayReadPOS && pos.value == nil && pos.error == nil }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { setup in
            let arrived = setup.steps.first { $0.key == "test_ticket" }?.done ?? false
            List {
                FormSection {
                    if arrived {
                        Label("A ticket has reached the kitchen", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(Color.statusGood)
                            .accessibilityIdentifier("test-ticket-arrived")
                        Text("Open the Kitchen tab to see it the way your staff will.")
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                    } else {
                        Label("No ticket has arrived yet", systemImage: "clock")
                            .accessibilityIdentifier("test-ticket-waiting")
                        Text(ownPOSFirst
                            ? String(localized: "The practice POS doesn’t send orders here. This step finishes with the first order from your own POS.")
                            : String(localized: "Ring up one order on your POS. Look for it on the Kitchen tab a few seconds later."))
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                            .opacity(unsure ? 0 : 1)
                            .accessibilityHidden(unsure)
                    }
                }
                #if DEBUG
                if canSendOne {
                    FormSection {
                        ActionButton(title: String(localized: "Send a test ticket"), symbol: "paperplane", pending: runner.isPending("test-ticket")) {
                            Task { await sendFromSimulatedPOS() }
                        }
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("send-test-ticket")
                    } header: {
                        Text("Testing tools")
                    } footer: {
                        Text("Sends one test ticket the same way a real POS does. Not part of release builds.")
                    }
                }
                #endif
            }
            .refreshable { await load() }
        }
        .navigationTitle("Send a test ticket")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: live.changeCount) { await load() }
        .task(id: live.changeCount) {
            if mayReadPOS { await pos.load { try await model.get("/integration") } }
        }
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
    @StateObject private var loader = Loader<MenuCatalog>("/menu")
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
                        Text("Connect the POS and import its menu first.").foregroundStyle(Color.quiet)
                    }
                } else {
                    FormSection {
                        Text(with.count == 1 ? String(localized: "1 of \(menu.items.count) items tracks stock") : String(localized: "\(with.count) of \(menu.items.count) items track stock"))
                            .font(.headline)
                            .accessibilityIdentifier("coverage-summary")
                        Text("Start with your ten best sellers. The rest still go to the kitchen.")
                            .font(.subheadline)
                            .foregroundStyle(Color.quiet)
                    }
                    if !without.isEmpty {
                        FormSection("No recipe yet") {
                            ForEach(without) { item in
                                RowButton(allowed: workspace.can("recipes.manage")) {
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
                                .accessibilityIdentifier("bestseller-\(item.name)")
                            }
                        }
                    }
                    if !with.isEmpty {
                        FormSection("Tracks stock") {
                            ForEach(with) { item in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(Self.title(item))
                                        if let recipe = item.recipeName {
                                            Text("Recipe: \(recipe)").font(.subheadline).foregroundStyle(Color.quiet)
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
                    FormSection {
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
    @StateObject private var loader = Loader<InventoryList>("/inventory")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    /// What has been typed, by ingredient. A line left empty is not counted.
    @State private var typed: [String: String] = [:]
    /// The ingredient whose amount is being typed.
    @FocusState private var counting: String?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var still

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

    /// The ingredients whose amount cannot be read as a number, in the order of the list.
    private func unreadable(_ inventory: InventoryList) -> [InventoryList.Ingredient] {
        inventory.ingredients.filter { ingredient in
            guard let text = typed[ingredient.id], !text.trimmingCharacters(in: .whitespaces).isEmpty else { return false }
            return Quantity.parseInput(text) == nil
        }
    }

    /// Whether a line says that its amount is not a number. "2." on the way to "2.5" is left alone for
    /// as long as it is being typed.
    private func isMarked(_ ingredient: InventoryList.Ingredient, among wrong: [InventoryList.Ingredient]) -> Bool {
        guard wrong.contains(where: { $0.id == ingredient.id }) else { return false }
        return counting != ingredient.id || !Quantity.isUnfinished(typed[ingredient.id] ?? "")
    }

    private static let enterANumber = String(localized: "Enter a number, for example 5 or 2.5.")

    var body: some View {
        LoadedContent(loader: loader, retry: load) { inventory in
            let ready = lines(inventory)
            let wrong = unreadable(inventory)
            let marked = wrong.filter { isMarked($0, among: wrong) }
            ScrollViewReader { list in
                List {
                    if inventory.ingredients.isEmpty {
                        ContentUnavailableView {
                            Label("No ingredients yet", systemImage: "shippingbox")
                        } description: {
                            Text("Ingredients are created while you write recipes. Come back here to count them.").foregroundStyle(Color.quiet)
                        }
                    } else if !workspace.can("inventory.correct") {
                        ContentUnavailableView {
                            Label("No access", systemImage: "lock.fill")
                        } description: {
                            Text("Counting changes what is on hand. Ask an owner or manager to do it.").foregroundStyle(Color.quiet)
                        }
                    } else {
                        FormSection {
                            ForEach(inventory.ingredients) { ingredient in
                                line(ingredient, isWrong: marked.contains { $0.id == ingredient.id })
                            }
                        } header: {
                            Text("What is on the shelf")
                        } footer: {
                            if let first = marked.first {
                                problems(marked, first: first) { goTo(first, in: list) }
                            } else {
                                Text("Leave empty what you didn’t count.")
                            }
                        }
                        FormSection {
                            ActionButton(title: ready.count == 1 ? String(localized: "Save 1 count") : String(localized: "Save \(ready.count) counts"),
                                         symbol: "checkmark.seal", pending: runner.isPending("opening"), disabled: ready.isEmpty || !wrong.isEmpty) {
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
            // Said once, when a line is marked: the words under it are only for the eye.
            .onChange(of: marked.map(\.id)) { before, _ in
                guard let new = marked.first(where: { !before.contains($0.id) }) else { return }
                AccessibilityNotification.Announcement("\(new.name). \(Self.enterANumber)").post()
            }
        }
        .navigationTitle("Opening count")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    /// One ingredient, what the books say and what was counted. What is wrong with it is said under it.
    private func line(_ ingredient: InventoryList.Ingredient, isWrong: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            countLayout {
                VStack(alignment: .leading, spacing: 2) {
                    Text(ingredient.name)
                    Text("Relay has \(Quantity.display(ingredient.onHand, unit: ingredient.baseUnit))")
                        .font(.footnote)
                        .foregroundStyle(Color.quiet)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 12) {
                    TextField("Counted", text: Binding(get: { typed[ingredient.id] ?? "" }, set: { typed[ingredient.id] = $0 }))
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
                        .frame(minWidth: 80, maxWidth: typeSize.isAccessibilitySize ? .infinity : 110, minHeight: 44)
                        .focused($counting, equals: ingredient.id)
                        .accessibilityLabel(Text("Counted \(ingredient.name), in \(Quantity.unitLabel(ingredient.baseUnit))"))
                        .accessibilityHint(Text(verbatim: isWrong ? Self.enterANumber : ""))
                        .accessibilityIdentifier("opening-\(ingredient.name)")
                    Text(Quantity.unitLabel(ingredient.baseUnit)).foregroundStyle(Color.quiet).fixedSize().accessibilityHidden(true)
                }
            }
            if isWrong { FieldProblem(text: Self.enterANumber, identifier: "opening-problem-\(ingredient.name)").font(.footnote) }
        }
    }

    /// Under the list: which lines keep the counts from being saved, and a way to the first of them.
    private func problems(_ wrong: [InventoryList.Ingredient], first: InventoryList.Ingredient, go: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            FieldProblem(text: String(localized: "Not a number: \(wrong.map(\.name).joined(separator: ", "))"), identifier: "opening-problems")
            Button(action: go) { Text("Go to \(first.name)").font(.footnote.weight(.semibold)).tapRow() }
                .accessibilityIdentifier("opening-go")
        }
    }

    /// The list first, then the field: a line far away does not exist until it has been scrolled to.
    private func goTo(_ ingredient: InventoryList.Ingredient, in list: ScrollViewProxy) {
        withAnimation(still ? nil : .default) { list.scrollTo(ingredient.id, anchor: .center) }
        Task {
            try? await Task.sleep(nanoseconds: 350_000_000)
            counting = ingredient.id
        }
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
