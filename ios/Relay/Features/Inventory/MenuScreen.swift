import SwiftUI

/// The menu on one page: where each dish is made and what it uses. The dishes come from the POS.
/// Tapping one sets its stations, its recipe and how it is sold.
struct MenuScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<MenuBook>("menu-book")
    @StateObject private var feedback = ActionRunner()
    let workspace: Workspace
    @State private var show: MenuBook.Show
    @State private var search = ""
    @State private var editing: Editing?

    private enum Editing: Identifiable {
        case category(MenuCatalog.Category)
        case dish(MenuCatalog.Item)

        var id: String {
            switch self {
            case let .category(category): return "category-\(category.id)"
            case let .dish(dish): return dish.id
            }
        }
    }

    /// `show`: opened from a count of the dishes without a recipe, so those are what is listed first.
    init(workspace: Workspace, show: MenuBook.Show = .all) {
        self.workspace = workspace
        _show = State(initialValue: show)
    }

    private var canEdit: Bool { workspace.canAny(["config.manage", "recipes.manage"]) }
    private var maySeeRecipes: Bool { workspace.canAny(["recipes.manage", "config.manage", "inventory.view"]) }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { book in
            let words = search.trimmingCharacters(in: .whitespaces)
            List {
                if book.menu.items.isEmpty {
                    ContentUnavailableView {
                        Label("No menu items", systemImage: "menucard")
                    } description: {
                        Text("Connect the POS and import its menu first.").foregroundStyle(Color.quiet)
                    }
                } else {
                    filter(book)
                    if book.menu.stations.isEmpty {
                        noStations
                    } else if show == .all, words.isEmpty, !book.waiting.isEmpty {
                        waiting(book)
                    }
                    dishes(book, words)
                }
                links
            }
            .glides(book.waiting.map(\.id))
            .refreshable { await load() }
            .sheet(item: $editing) { editing in
                switch editing {
                case let .category(category):
                    CategoryStationsSheet(category: category, stations: book.menu.stations) { count in
                        feedback.confirm(count == 1 ? String(localized: "1 dish sent to its stations") : String(localized: "\(count) dishes sent to their stations"))
                        Task { await load() }
                    }
                case let .dish(dish):
                    MenuItemSheet(workspace: workspace, item: dish, book: book) {
                        Task { await load() }
                    } done: {
                        feedback.confirm(String(localized: "\(dish.name) saved"))
                        Task { await load() }
                    }
                }
            }
        }
        .navigationTitle("Menu")
        .searchable(text: $search, prompt: Text("Dish"))
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    private func filter(_ book: MenuBook) -> some View {
        FormSection {
            Picker("Show", selection: $show) {
                Text("All").tag(MenuBook.Show.all)
                Text("No recipe").tag(MenuBook.Show.withoutRecipe)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("menu-filter")
        } footer: {
            Text(book.tracked == 1
                ? String(localized: "1 of \(book.menu.items.count) dishes tracks stock")
                : String(localized: "\(book.tracked) of \(book.menu.items.count) dishes track stock"))
                .accessibilityIdentifier("coverage-summary")
        }
    }

    /// Without a single station nothing can be chosen for a dish, so that comes first and is said once.
    private var noStations: some View {
        FormSection {
            RowLink(allowed: workspace.can("config.manage")) {
                StationsScreen(workspace: workspace)
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text("No stations yet").font(.headline)
                    Text("Add your stations, then choose where each dish goes.").font(.subheadline).foregroundStyle(Color.quiet)
                }
                .accessibilityElement(children: .combine)
            }
            .accessibilityIdentifier("menu-add-stations")
        }
    }

    private func waiting(_ book: MenuBook) -> some View {
        FormSection {
            ForEach(book.waiting) { item in
                switch item {
                case let .category(category):
                    waitingRow(Self.name(category), more: category.items == 1 ? String(localized: "1 dish") : String(localized: "\(category.items) dishes")) {
                        editing = .category(category)
                    }
                    .accessibilityIdentifier("needs-category-\(category.name ?? "none")")
                case let .dish(dish):
                    waitingRow(dish.fullName, more: nil) { editing = .dish(dish) }
                        .accessibilityIdentifier("needs-station-\(dish.name)")
                }
            }
        } header: {
            Text("Needs a station")
        } footer: {
            Text("Their tickets can’t reach the kitchen until you choose one.")
        }
    }

    private func waitingRow(_ name: String, more: String?, choose: @escaping () -> Void) -> some View {
        RowButton(allowed: canEdit, action: choose) {
            NameAndMore {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.headline).foregroundStyle(Color.primary)
                    if let more { Text(more).font(.subheadline).foregroundStyle(Color.quiet) }
                }
            } more: {
                if canEdit { Text("Choose station").font(.subheadline.weight(.semibold)).foregroundStyle(Color.accentColor) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func dishes(_ book: MenuBook, _ words: String) -> some View {
        let found = book.categories(matching: words, show: show)
        if found.isEmpty, !words.isEmpty {
            FormSection { NothingFound(words: words) }
        } else if found.isEmpty {
            FormSection { Label("Every dish has a recipe", systemImage: "checkmark.circle").foregroundStyle(Color.quiet) }
        }
        ForEach(found) { section in
            let stations = book.shared(section.category)
            FormSection {
                ForEach(section.dishes) { dish in
                    RowButton(allowed: canEdit) {
                        editing = .dish(dish)
                    } label: {
                        dishRow(dish, book, sharesStations: stations != nil)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("menu-\(dish.name)")
                }
            } header: {
                NameAndMore {
                    Text([Self.name(section.category), stations].compactMap { $0 }.joined(separator: " · "))
                        .font(.subheadline.weight(.semibold))
                } more: {
                    if canEdit, !book.menu.stations.isEmpty { stationsButton(section.category) }
                }
                .textCase(nil)
            }
        }
    }

    /// For the whole category at once.
    private func stationsButton(_ category: MenuCatalog.Category) -> some View {
        Button { editing = .category(category) } label: {
            Text("Stations")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.accentColor)
                .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(Text("Stations for \(Self.name(category))"))
        .accessibilityIdentifier("category-\(category.name ?? "none")")
    }

    private func dishRow(_ dish: MenuCatalog.Item, _ book: MenuBook, sharesStations: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            NameAndMore {
                Text(dish.fullName).font(.headline).foregroundStyle(Color.primary)
            } more: {
                // Without a recipe a dish still works: only a missing station stops its tickets.
                if dish.stationIds.isEmpty, !book.menu.stations.isEmpty { StatusBadge(text: String(localized: "No station"), tone: .warning) }
            }
            Text(book.uses(dish) ?? String(localized: "No recipe · stock not tracked"))
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
            // The category's name says it when all its dishes go to the same place.
            if !sharesStations, !dish.stationIds.isEmpty {
                Text("Goes to \(book.stations(dish.stationIds))").font(.subheadline).foregroundStyle(Color.quiet)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var links: some View {
        FormSection {
            NavigationLink {
                StationsScreen(workspace: workspace)
            } label: {
                Label("Stations", systemImage: "square.grid.2x2")
            }
            .accessibilityIdentifier("menu-stations")
            // Also those for dishes that are not on the menu.
            if maySeeRecipes {
                NavigationLink {
                    RecipesScreen(workspace: workspace)
                } label: {
                    Label("All recipes", systemImage: "book")
                }
                .accessibilityIdentifier("menu-all-recipes")
            }
        }
    }

    private static func name(_ category: MenuCatalog.Category) -> String { category.name ?? String(localized: "No category") }

    private func load() async {
        await loader.load {
            let turn = KeptAnswers.turn
            async let menu: MenuCatalog = model.get("/menu")
            let recipes = try await readRecipes()
            let book = MenuBook(menu: try await menu, recipes: recipes)
            // The pages that open from here start with what was just read.
            KeptAnswers.keep(book.menu, as: "/menu", askedIn: turn)
            if let recipes { KeptAnswers.keep(recipes, as: "/recipes", askedIn: turn) }
            return book
        }
    }

    /// The menu is shown without them: a dish then has its recipe's name in place of its ingredients.
    private func readRecipes() async throws -> RecipeList? {
        guard maySeeRecipes else { return nil }
        do {
            let list: RecipeList = try await model.get("/recipes")
            return list
        } catch let error as CancellationError {
            throw error
        } catch let error as APIError where error.status == 403 {
            return nil
        } catch {
            return KeptAnswers.last("/recipes")
        }
    }
}

/// The stations for one menu category.
struct CategoryStationsSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let category: MenuCatalog.Category
    let stations: [StationRef]
    /// Called with the number of dishes in the category once they are sent there.
    let done: (Int) -> Void
    @State private var stationIds: Set<String>

    init(category: MenuCatalog.Category, stations: [StationRef], done: @escaping (Int) -> Void) {
        self.category = category
        self.stations = stations
        self.done = done
        _stationIds = State(initialValue: Set(category.stationIds ?? []))
    }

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
                    ? String(localized: "Portions already in the kitchen stay where they are.")
                    : String(localized: "Sends all \(category.items) dishes to these stations. Portions already in the kitchen stay where they are."))
            }
        }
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

/// One dish: the stations that must each mark it ready, its recipe, and how it is sold.
struct MenuItemSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    let item: MenuCatalog.Item
    let book: MenuBook
    /// A recipe was published from here. That counts right away, also when the sheet is then canceled.
    let published: () -> Void
    let done: () -> Void
    @State private var link: RecipeLink
    @State private var recipes: [String: RecipeList.Recipe]
    @State private var stationIds: Set<String>
    @State private var quantityKind: String
    /// Why the recipes to choose from are not here.
    @State private var recipesError: String?
    /// Whether the recipes are as the server has them now. Editing from an older copy would put back
    /// amounts that were replaced since.
    @State private var recipesFresh = false
    @State private var recipesAsked = 0
    @State private var opening = false
    @State private var writing: Writing?

    private struct Writing: Identifiable {
        let id = UUID()
        /// Nil for a new one.
        let recipe: RecipeList.Recipe?
    }

    private var stations: [StationRef] { book.menu.stations }

    init(workspace: Workspace, item: MenuCatalog.Item, book: MenuBook, published: @escaping () -> Void, done: @escaping () -> Void) {
        self.workspace = workspace
        self.item = item
        self.book = book
        self.published = published
        self.done = done
        var link = RecipeLink(recipeId: item.recipeId, recipeName: item.recipeName)
        // The page read them already, so nothing arrives late here.
        if let recipes = book.recipes { link.read(Self.choices(Array(recipes.values))) }
        _link = State(initialValue: link)
        _recipes = State(initialValue: book.recipes ?? [:])
        _stationIds = State(initialValue: Set(item.stationIds))
        _quantityKind = State(initialValue: item.quantityKind)
    }

    var body: some View {
        FormSheet(title: item.fullName, confirmTitle: String(localized: "Save"), runner: runner, confirm: submit) {
            FormSection {
                if stations.isEmpty {
                    Text("There are no stations yet. Add one at the end of the menu.").foregroundStyle(Color.quiet)
                }
                ForEach(stations) { station in
                    Toggle(station.label, isOn: Binding(
                        get: { stationIds.contains(station.id) },
                        set: { if $0 { stationIds.insert(station.id) } else { stationIds.remove(station.id) } }
                    ))
                    .accessibilityIdentifier("menu-station-\(station.label)")
                }
            } header: {
                Text("Stations that prepare it")
            } footer: {
                // Its line stays, so the next section does not move when a station is switched on.
                Text("No station · tickets will be blocked")
                    .foregroundStyle(Color.statusWarning)
                    .opacity(stationIds.isEmpty && !stations.isEmpty ? 1 : 0)
                    .accessibilityHidden(!stationIds.isEmpty || stations.isEmpty)
                    .accessibilityIdentifier("menu-no-station")
            }
            FormSection {
                Picker("Recipe", selection: $link.chosen) {
                    Text("No recipe · stock not tracked").tag("")
                    ForEach(link.choices) { Text($0.name).tag($0.id) }
                }
                // Until the recipes are here, no recipe would be the only other choice.
                .disabled(!link.loaded)
                .quietChoice()
                .accessibilityIdentifier("menu-recipe")
                if workspace.can("recipes.manage") { writeButton }
                if let recipesError {
                    let notice = String(localized: "The recipes couldn’t be loaded, so this one stays as it is. \(recipesError)")
                    Label(notice, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(Color.statusWarning)
                        .spoken(as: notice)
                        .accessibilityIdentifier("menu-recipes-error")
                    Button("Try again") { Task { await loadRecipes() } }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("menu-recipes-retry")
                }
            }
            FormSection {
                Picker("Sold", selection: $quantityKind) {
                    Text("By the portion").tag("count")
                    Text("By weight").tag("weighed")
                }
                .quietChoice()
            } footer: {
                Text("By weight: the weight on the ticket multiplies the recipe.")
            }
        }
        .task { await loadRecipes(quietly: link.loaded) }
        .sheet(item: $writing) { writing in
            RecipeEditorSheet(existing: writing.recipe, menuItem: writing.recipe == nil ? item : nil,
                              sharedWith: writing.recipe.map { book.alsoUsing($0.id, besides: item) } ?? [], published: wrote) {
                runner.confirm(writing.recipe == nil ? String(localized: "Recipe published") : String(localized: "New version published. Open tickets keep the version they started with."))
            }
        }
    }

    /// One button in one place: it writes the recipe while there is none, and edits the chosen one after.
    private var writeButton: some View {
        Button {
            Task { await openRecipe() }
        } label: {
            Label(link.chosen.isEmpty ? String(localized: "Write a recipe") : String(localized: "Edit recipe"),
                  systemImage: link.chosen.isEmpty ? "plus.circle" : "pencil")
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .disabled(opening || (!link.chosen.isEmpty && recipes[link.chosen] == nil))
        .accessibilityIdentifier("menu-write-recipe")
    }

    private func openRecipe() async {
        if !link.chosen.isEmpty, !recipesFresh {
            opening = true
            await loadRecipes()
            opening = false
            guard recipesFresh, recipes[link.chosen] != nil else { return }
        }
        writing = Writing(recipe: recipes[link.chosen])
    }

    /// A new recipe is linked to the dish as it is published, so the dish has it from here on.
    private func wrote(_ id: String, _ name: String) {
        if let writing, writing.recipe == nil {
            link = RecipeLink(recipeId: id, recipeName: name)
            link.read(Self.choices(Array(recipes.values)))
        }
        recipesFresh = false
        published()
        Task { await loadRecipes() }
    }

    /// `quietly`: there are recipes to choose from already, so a failure is said only when one is edited.
    private func loadRecipes(quietly: Bool = false) async {
        recipesAsked += 1
        let mine = recipesAsked
        do {
            let list: RecipeList = try await model.get("/recipes")
            guard mine == recipesAsked else { return }
            link.read(Self.choices(list.recipes))
            recipes = Dictionary(list.recipes.map { ($0.id, $0) }) { first, _ in first }
            recipesError = nil
            recipesFresh = true
        } catch is CancellationError {
            // The sheet was closed.
        } catch {
            if mine == recipesAsked, !quietly { recipesError = error.userMessage; announce(error.userMessage) }
        }
    }

    private static func choices(_ recipes: [RecipeList.Recipe]) -> [RecipeLink.Choice] {
        recipes.filter { $0.currentVersionId != nil }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            .map { RecipeLink.Choice(id: $0.id, name: $0.name) }
    }

    private func submit() async -> Bool {
        let ordered = stations.map(\.id).filter(stationIds.contains)
        var payload: [String: JSONValue] = [
            "menuItemId": .string(item.id), "stationIds": .array(ordered.map { .string($0) }), "quantityKind": .string(quantityKind),
        ]
        // Left out, the server keeps the recipe the item has.
        if let recipe = link.change { payload["recipeId"] = recipe }
        let ok = await runner.run("map") { try await model.command("config.mapMenuItem", .object(payload)) }
        if ok { done() }
        return ok
    }
}
