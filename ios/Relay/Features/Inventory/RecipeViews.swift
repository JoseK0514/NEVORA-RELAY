import SwiftUI

/// Recipes say what one portion uses. Publishing never changes tickets already released.
struct RecipesScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<RecipeList>("/recipes")
    @StateObject private var feedback = ActionRunner()
    let workspace: Workspace
    @State private var creating = false

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            List {
                if list.recipes.isEmpty {
                    ContentUnavailableView {
                        Label("No recipes yet", systemImage: "book")
                    } description: {
                        Text("A recipe lists what one portion uses.").foregroundStyle(Color.quiet)
                    } actions: {
                        if workspace.can("recipes.manage") {
                            Button("New recipe") { creating = true }.buttonStyle(.bordered).controlSize(.large).accessibilityIdentifier("add-first-recipe")
                        }
                    }
                } else {
                    ForEach(list.recipes) { recipe in
                        NavigationLink {
                            RecipeDetailScreen(workspace: workspace, recipe: recipe)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(recipe.name).font(.headline)
                                Text(recipe.components.map { "\(Quantity.display($0.enteredQuantity, unit: $0.enteredUnit)) \($0.ingredient)" }.joined(separator: " · "))
                                    .font(.subheadline)
                                    .foregroundStyle(Color.quiet)
                                if let version = recipe.versionNumber {
                                    Text(String(localized: "Version \(version)") + (recipe.menuItems.isEmpty ? " · " + String(localized: "not on the menu yet") : ""))
                                        .font(.caption)
                                        .foregroundStyle(Color.quiet)
                                }
                            }
                            .accessibilityElement(children: .combine)
                        }
                        .accessibilityIdentifier("recipe-\(recipe.name)")
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Recipes")
        .toolbar {
            if workspace.can("recipes.manage") {
                ToolbarItem(placement: .primaryAction) {
                    Button { creating = true } label: { Label("New recipe", systemImage: "plus") }
                        .accessibilityIdentifier("add-recipe")
                }
            }
        }
        .sheet(isPresented: $creating) {
            RecipeEditorSheet(existing: nil) {
                feedback.confirm(String(localized: "Recipe published"))
                Task { await load() }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    private func load() async {
        await loader.load { try await model.get("/recipes") }
    }
}

struct RecipeDetailScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader: Loader<RecipeList>
    @StateObject private var feedback = ActionRunner()
    /// Read apart from the recipe, so it can fail on its own. It says so then, and what was read before stays.
    @StateObject private var versions: Loader<RecipeVersions>
    @State private var versionsReadAt: Date?
    let workspace: Workspace
    /// As the list had it when it was tapped.
    private let tapped: RecipeList.Recipe
    @State private var editing = false
    /// The version that was just replaced. Editing from it again would put its amounts back.
    @State private var replaced: Int?

    init(workspace: Workspace, recipe: RecipeList.Recipe) {
        self.workspace = workspace
        tapped = recipe
        _loader = StateObject(wrappedValue: Loader("/recipes", known: RecipeList(recipes: [recipe])))
        _versions = StateObject(wrappedValue: Loader("/recipes/\(recipe.id)/versions", known: RecipeVersions(currentOf: recipe)))
    }

    private var recipeId: String { tapped.id }
    private var current: RecipeList.Recipe? { loader.value?.recipes.first { $0.id == recipeId } }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            if let recipe = list.recipes.first(where: { $0.id == recipeId }) {
                List {
                    FormSection("One portion uses") {
                        ForEach(recipe.components, id: \.ingredientId) { component in
                            ValueRow(label: component.ingredient, value: Quantity.display(component.enteredQuantity, unit: component.enteredUnit))
                        }
                    }
                    if !recipe.modifierRules.isEmpty {
                        FormSection("Modifiers") {
                            ForEach(recipe.modifierRules, id: \.externalModifierId) { rule in
                                ValueRow(label: rule.modifierName ?? rule.externalModifierId, value: ruleText(rule))
                            }
                        }
                    }
                    FormSection("On the menu as") {
                        if recipe.menuItems.isEmpty {
                            Text("Not linked to a menu item yet.").foregroundStyle(Color.quiet)
                        }
                        ForEach(recipe.menuItems, id: \.menuItemId) { Text($0.name) }
                    }
                    versionsSection
                }
                .refreshable { await load() }
            } else {
                ContentUnavailableView("Recipe not found", systemImage: "book")
            }
        }
        .navigationTitle((current ?? tapped).name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if workspace.can("recipes.manage") {
                ToolbarItem(placement: .primaryAction) {
                    Button("Edit") { editing = true }.disabled(current == nil || !loader.fresh || (replaced != nil && current?.versionNumber == replaced))
                        .accessibilityIdentifier("edit-recipe")
                }
            }
        }
        .sheet(isPresented: $editing) {
            RecipeEditorSheet(existing: current ?? tapped) {
                replaced = (current ?? tapped).versionNumber
                feedback.confirm(String(localized: "New version published. Open tickets keep the version they started with."))
                Task { await load() }
            }
        }
        .actionFeedback(feedback)
        .task(id: live.changeCount) { await loadRecipe() }
        .task(id: live.changeCount) { await loadVersions() }
    }

    @ViewBuilder private var versionsSection: some View {
        if versions.value != nil || versions.error != nil {
            FormSection {
                if let error = versions.error {
                    Label(versionsNotice(error), systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(Color.statusWarning)
                        .spoken(as: versionsNotice(error))
                        .accessibilityIdentifier("recipe-versions-error")
                    Button("Try again") { Task { await loadVersions() } }
                        .frame(minHeight: 44)
                        .disabled(versions.loading)
                        .accessibilityIdentifier("recipe-versions-retry")
                }
                ForEach(versions.value?.versions ?? []) { version in
                    VStack(alignment: .leading, spacing: 4) {
                        SideBySide(spacing: 8) {
                            Text("Version \(version.versionNumber)").font(.headline)
                            if version.current { StatusBadge(text: String(localized: "Current"), tone: .good) }
                        }
                        Text(version.components.map { "\(Quantity.display($0.baseQuantity, unit: $0.baseUnit)) \($0.ingredient)" }.joined(separator: " · "))
                            .font(.subheadline)
                        Text(String(localized: "Published \(Format.dateTime(version.publishedAt, timeZone: workspace.timeZone))") + (version.publishedBy.map { " · \($0)" } ?? ""))
                            .font(.caption)
                            .foregroundStyle(Color.quiet)
                        if version.openTickets > 0 {
                            Label(version.openTickets == 1 ? String(localized: "1 open portion still uses this version") : String(localized: "\(version.openTickets) open portions still use this version"), systemImage: "pin.fill")
                                .font(.caption)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            } header: {
                Text("Versions")
            } footer: {
                Text("Open tickets keep the version they started with.")
            }
        }
    }

    private func versionsNotice(_ error: String) -> String {
        guard versions.value != nil, let at = versionsReadAt else { return String(localized: "The versions couldn’t be loaded. \(error)") }
        return String(localized: "The versions couldn’t be refreshed. This is how they were at \(Format.time(at, timeZone: workspace.timeZone)).")
    }

    private func ruleText(_ rule: RecipeList.ModifierRule) -> String {
        guard rule.effect == "adjust", let delta = rule.deltaBaseQuantity, let ingredient = rule.ingredient else {
            return String(localized: "No stock change")
        }
        return "\(Quantity.signed(delta, unit: rule.baseUnit)) \(ingredient)"
    }

    private func load() async {
        await loadRecipe()
        await loadVersions()
    }

    private func loadRecipe() async {
        await loader.load { try await model.get("/recipes") }
    }

    private func loadVersions() async {
        await versions.load {
            let read: RecipeVersions = try await model.get("/recipes/\(recipeId)/versions")
            versionsReadAt = Date()
            return read
        }
    }
}

/// Chooses an ingredient: from a menu while there are few, and from a list with a search field once a
/// menu would have to be scrolled.
struct IngredientChoice: View {
    @Binding var selection: String
    let ingredients: [InventoryList.Ingredient]
    @State private var choosing = false

    static let menuLimit = 10

    var body: some View {
        if ingredients.count <= Self.menuLimit {
            Picker("Ingredient", selection: $selection) {
                Text("Choose…").tag("")
                ForEach(ingredients) { Text($0.name).tag($0.id) }
            }
            .quietChoice()
        } else {
            let chosen = ingredients.first { $0.id == selection }?.name
            Button { choosing = true } label: {
                LabeledContent("Ingredient") {
                    HStack(spacing: 6) {
                        Text(chosen ?? String(localized: "Choose…"))
                        Image(systemName: "magnifyingglass").font(.footnote).accessibilityHidden(true)
                    }
                    .foregroundStyle(Color.accentColor)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .foregroundStyle(.primary)
            .accessibilityElement(children: .combine)
            .sheet(isPresented: $choosing) { IngredientSearch(selection: $selection, ingredients: ingredients) }
        }
    }
}

private struct IngredientSearch: View {
    @Binding var selection: String
    let ingredients: [InventoryList.Ingredient]
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

    private var matches: [InventoryList.Ingredient] {
        let words = search.trimmingCharacters(in: .whitespaces)
        return words.isEmpty ? ingredients : ingredients.filter { $0.name.localizedStandardContains(words) }
    }

    var body: some View {
        NavigationStack {
            List {
                if matches.isEmpty { NothingFound(words: search) }
                ForEach(matches) { ingredient in
                    Button {
                        selection = ingredient.id
                        dismiss()
                    } label: {
                        HStack {
                            Text(ingredient.name).foregroundStyle(.primary)
                            Spacer()
                            if ingredient.id == selection { Image(systemName: "checkmark").accessibilityLabel(Text("Selected")) }
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("choose-\(ingredient.name)")
                }
            }
            .navigationTitle("Ingredient")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("Ingredient"))
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

/// Publishes a new recipe version. The server validates units and quantities.
struct RecipeEditorSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let existing: RecipeList.Recipe?
    /// Set when the recipe is being written for one menu item: publishing links the two, so the
    /// item tracks stock from the next ticket on.
    var menuItem: MenuCatalog.Item?
    let done: () -> Void

    struct ComponentDraft: Identifiable {
        let id = UUID()
        var ingredientId = ""
        var quantity = ""
        var unit = ""
    }

    struct RuleDraft {
        var effect = "unset"
        var ingredientId = ""
        var quantity = ""
        var unit = ""
    }

    @State private var name = ""
    @State private var components: [ComponentDraft] = []
    @State private var rules: [String: RuleDraft] = [:]
    @State private var ingredients: [InventoryList.Ingredient] = []
    @State private var modifiers: [MenuCatalog.Modifier] = []
    @State private var loadError: String?
    @State private var loaded = false
    /// True once the ingredient list and the POS modifiers are both here. Publishing waits for
    /// this: a version published without them would leave out rules this screen could not show.
    @State private var lookupsReady = false
    /// The line a new ingredient is being created for, and what has been typed for it.
    @State private var creatingFor: UUID?
    @State private var newIngredientName = ""
    @State private var newIngredientUnit = Quantity.usualWeight()
    /// The recipe this sheet has already published, kept so a retry does not publish it twice.
    @State private var publishedRecipeId: String?
    /// What was in it. If only the link failed and nothing changed since, a retry does not
    /// publish the same recipe again as another version.
    @State private var publishedPayload: JSONValue?

    private static let units = Quantity.trackingUnits

    /// Filled in before it is first drawn: a form that fills itself after it opened moves under the finger.
    init(existing: RecipeList.Recipe?, menuItem: MenuCatalog.Item? = nil, done: @escaping () -> Void) {
        self.existing = existing
        self.menuItem = menuItem
        self.done = done
        let draft = Self.draft(existing, for: menuItem)
        _name = State(initialValue: draft.name)
        _components = State(initialValue: draft.components)
        _rules = State(initialValue: draft.rules)
        // The lists as they were last read, until they are read again. Publishing waits for that.
        let inventory: InventoryList? = KeptAnswers.last("/inventory")
        let menu: MenuCatalog? = KeptAnswers.last("/menu")
        _ingredients = State(initialValue: inventory?.ingredients ?? [])
        _modifiers = State(initialValue: menu?.modifiers ?? [])
    }

    private var sheetTitle: String {
        if let menuItem { return menuItem.name }
        return existing == nil ? String(localized: "New recipe") : String(localized: "New version")
    }

    /// What Publish still waits for.
    private var gap: RecipeGap? {
        RecipeGap.first(
            name: name,
            lines: components.map { RecipeGap.Line(hasIngredient: !$0.ingredientId.isEmpty, hasAmount: Quantity.parseInput($0.quantity) != nil) },
            rulesDone: rules.values.allSatisfy { rule in
                !["add", "remove"].contains(rule.effect) || (knows(rule.ingredientId) && Quantity.parseInput(rule.quantity) != nil)
            }
        )
    }

    /// The POS modifiers, plus any this recipe already has a rule for that has since left the POS
    /// menu. Such a rule is still part of the recipe and can still hold up Publish.
    private var shownModifiers: [MenuCatalog.Modifier] {
        guard lookupsReady else { return modifiers }
        let known = Set(modifiers.map(\.externalModifierId))
        let gone = (existing?.modifierRules ?? []).filter { !known.contains($0.externalModifierId) }
        return modifiers + gone.map { rule in
            MenuCatalog.Modifier(id: rule.externalModifierId, externalModifierId: rule.externalModifierId, name: rule.modifierName ?? rule.externalModifierId, groupName: nil)
        }
    }

    private func hasChoice(_ ingredientId: String) -> Bool { Quantity.entryUnits(for: baseUnit(ingredientId)).count > 1 }

    private func knows(_ ingredientId: String) -> Bool { ingredients.contains { $0.id == ingredientId } }

    var body: some View {
        FormSheet(title: sheetTitle,
                  confirmTitle: String(localized: "Publish"), confirmDisabled: gap != nil || !lookupsReady, staysPut: true, runner: runner, confirm: submit) {
            if let loadError {
                FormSection {
                    Banner(text: loadError, tone: .critical)
                    Button("Try again") { Task { await loadLookups() } }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("recipe-lookups-retry")
                } footer: {
                    Text("You can publish once the ingredients and modifiers load.")
                }
            }
            FormSection {
                TextField("Recipe name", text: $name).accessibilityIdentifier("recipe-name")
            } footer: {
                if existing != nil {
                    Text("Open tickets keep the version they started with.")
                } else if let menuItem {
                    Text("Publishing links this recipe to \(menuItem.name), so selling it reserves and uses the stock below.")
                }
            }
            FormSection {
                ForEach($components) { $component in
                    VStack(alignment: .leading) {
                        IngredientChoice(selection: $component.ingredientId, ingredients: ingredients)
                            .onChange(of: component.ingredientId) { _, id in
                                component.unit = baseUnit(id)
                            }
                            .accessibilityIdentifier("component-ingredient")
                        if creatingFor == component.id {
                            newIngredientFields(for: component.id)
                        } else if component.ingredientId.isEmpty {
                            // An ingredient that is not in Inventory yet is created here, with its unit.
                            Button {
                                newIngredientName = ""
                                newIngredientUnit = Quantity.usualWeight()
                                creatingFor = component.id
                            } label: {
                                Label("Not in the list? Create it", systemImage: "plus.circle")
                            }
                            .buttonStyle(.borderless)
                            .frame(minHeight: 44)
                            .disabled(!lookupsReady)
                            .accessibilityIdentifier("component-new")
                        }
                        AmountAndUnit(stacked: hasChoice(component.ingredientId)) {
                            TextField("Amount", text: $component.quantity)
                                .keyboardType(.decimalPad)
                                .accessibilityIdentifier("component-amount")
                        } unit: {
                            UnitChoice(unit: $component.unit, baseUnit: baseUnit(component.ingredientId))
                        }
                        wrongAmount(component.quantity)
                    }
                }
                .onDelete { components.remove(atOffsets: $0) }
                Button {
                    components.append(ComponentDraft())
                } label: {
                    Label("Add ingredient", systemImage: "plus")
                }
                .frame(minHeight: 44)
                .accessibilityIdentifier("add-component")
            } header: {
                Text("One portion uses")
            } footer: {
                // Lists that could not be read are explained at the top.
                if !lookupsReady {
                    if loadError == nil { Text("Loading ingredients and modifiers…") }
                } else if let gap {
                    Text(gap.words).accessibilityIdentifier("recipe-gap")
                }
            }
            if !shownModifiers.isEmpty {
                FormSection {
                    ForEach(shownModifiers) { modifier in
                        ruleEditor(modifier)
                    }
                } header: {
                    Text("Modifiers")
                } footer: {
                    Text("Relay doesn’t count stock for a modifier left as “Not decided”.")
                }
            }
        }
        .task { await prepare() }
    }

    /// Name and unit for an ingredient that does not exist yet. What is on the shelf is typed
    /// later, in the opening count, so nothing here guesses a quantity.
    @ViewBuilder private func newIngredientFields(for componentId: UUID) -> some View {
        let name = newIngredientName.trimmingCharacters(in: .whitespaces)
        let taken = ingredients.contains { $0.name.compare(name, options: .caseInsensitive) == .orderedSame }
        VStack(alignment: .leading, spacing: 8) {
            TextField("New ingredient name", text: $newIngredientName)
                .accessibilityIdentifier("new-ingredient-name")
            UnitButtons(label: String(localized: "Tracked in"), units: Self.units, unit: $newIngredientUnit)
            if taken {
                Text("\(name) is already in the list. Choose it above.").font(.footnote).foregroundStyle(Color.statusWarning)
            }
            HStack {
                Button("Create ingredient") { Task { await createIngredient(for: componentId) } }
                    .buttonStyle(.borderedProminent)
                    .tint(Color.actionFill)
                    .disabled(name.isEmpty || taken || runner.busy)
                    .accessibilityIdentifier("new-ingredient-create")
                Button("Cancel") { creatingFor = nil }
                    .buttonStyle(.borderless)
            }
            .frame(minHeight: 44)
        }
    }

    private func createIngredient(for componentId: UUID) async {
        let name = newIngredientName.trimmingCharacters(in: .whitespaces)
        let unit = newIngredientUnit
        await runner.run("create-ingredient") {
            let receipt = try await model.command("inventory.createIngredient", ["name": .string(name), "baseUnit": .string(unit)])
            let inventory: InventoryList = try await model.get("/inventory")
            ingredients = inventory.ingredients
            if let id = receipt.result["ingredientId"]?.stringValue, let index = components.firstIndex(where: { $0.id == componentId }) {
                components[index].ingredientId = id
                components[index].unit = unit
            }
            creatingFor = nil
        }
    }

    @ViewBuilder private func ruleEditor(_ modifier: MenuCatalog.Modifier) -> some View {
        let binding = Binding<RuleDraft>(get: { rules[modifier.externalModifierId] ?? RuleDraft() }, set: { rules[modifier.externalModifierId] = $0 })
        VStack(alignment: .leading) {
            Picker(modifier.name, selection: binding.effect) {
                Text("Not decided").tag("unset")
                Text("No stock change").tag("none")
                Text("Adds an ingredient").tag("add")
                Text("Removes an ingredient").tag("remove")
            }
            .quietChoice()
            .accessibilityIdentifier("rule-\(modifier.externalModifierId)")
            if ["add", "remove"].contains(binding.wrappedValue.effect) {
                IngredientChoice(selection: binding.ingredientId, ingredients: ingredients)
                    .onChange(of: binding.wrappedValue.ingredientId) { _, id in
                        binding.wrappedValue.unit = baseUnit(id)
                    }
                AmountAndUnit(stacked: hasChoice(binding.wrappedValue.ingredientId)) {
                    TextField("Amount", text: binding.quantity).keyboardType(.decimalPad)
                } unit: {
                    UnitChoice(unit: binding.unit, baseUnit: baseUnit(binding.wrappedValue.ingredientId))
                }
                wrongAmount(binding.wrappedValue.quantity)
                if lookupsReady, !binding.wrappedValue.ingredientId.isEmpty, !knows(binding.wrappedValue.ingredientId) {
                    Label("The ingredient this rule used is no longer in Inventory. Choose another one, or change what this modifier does.", systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote)
                        .foregroundStyle(Color.statusWarning)
                }
            }
        }
    }

    /// Why Publish is off, under the amount that holds it up.
    @ViewBuilder private func wrongAmount(_ text: String) -> some View {
        if Quantity.isWrong(text) {
            Text("Enter a number, for example 5 or 2.5.").font(.footnote).foregroundStyle(Color.statusCritical)
        }
    }

    private func baseUnit(_ ingredientId: String) -> String {
        ingredients.first { $0.id == ingredientId }?.baseUnit ?? ""
    }

    private func prepare() async {
        guard !loaded else { return }
        loaded = true
        await loadLookups()
    }

    private func loadLookups() async {
        loadError = nil
        do {
            let inventory: InventoryList = try await model.get("/inventory")
            let menu: MenuCatalog = try await model.get("/menu")
            ingredients = inventory.ingredients
            modifiers = menu.modifiers
            lookupsReady = true
        } catch {
            loadError = error.userMessage
            announce(error.userMessage)
        }
    }

    private static func draft(_ existing: RecipeList.Recipe?, for menuItem: MenuCatalog.Item?) -> (name: String, components: [ComponentDraft], rules: [String: RuleDraft]) {
        guard let existing else { return (menuItem?.name ?? "", [ComponentDraft()], [:]) }
        var rules: [String: RuleDraft] = [:]
        let components = existing.components.map {
                ComponentDraft(ingredientId: $0.ingredientId, quantity: Quantity.inputText($0.enteredQuantity), unit: $0.enteredUnit)
            }
        for rule in existing.modifierRules {
                if rule.effect == "adjust", let delta = rule.deltaBaseQuantity, let value = Quantity.decimal(delta), let ingredientId = rule.ingredientId {
                    rules[rule.externalModifierId] = RuleDraft(effect: value < 0 ? "remove" : "add", ingredientId: ingredientId, quantity: Quantity.inputText("\(value.magnitude)"))
                } else {
                    rules[rule.externalModifierId] = RuleDraft(effect: "none")
                }
            }
        return (existing.name, components, rules)
    }

    private func submit() async -> Bool {
        var payload: [String: JSONValue] = ["name": .string(name.trimmingCharacters(in: .whitespaces))]
        if let existing { payload["recipeId"] = .string(existing.id) } else if let publishedRecipeId { payload["recipeId"] = .string(publishedRecipeId) }
        payload["components"] = .array(components.compactMap { component in
            guard let quantity = Quantity.parseInput(component.quantity) else { return nil }
            return ["ingredientId": .string(component.ingredientId), "quantity": .string(quantity), "unit": .string(component.unit)]
        })
        var ruleValues: [JSONValue] = []
        for (modifierId, rule) in rules.sorted(by: { $0.key < $1.key }) {
            switch rule.effect {
            case "none":
                ruleValues.append(["externalModifierId": .string(modifierId), "effect": "none"])
            case "add", "remove":
                // Never publish around a rule that cannot be written out: stop and say so.
                guard let quantity = Quantity.parseInput(rule.quantity), knows(rule.ingredientId) else {
                    runner.failure = ActionRunner.Failure(
                        title: String(localized: "Not published"),
                        message: String(localized: "A modifier rule has no ingredient or amount. Check the Modifiers section, then publish again."),
                        reasons: [])
                    return false
                }
                ruleValues.append([
                    "externalModifierId": .string(modifierId), "effect": "adjust", "ingredientId": .string(rule.ingredientId),
                    "quantity": .string(quantity), "unit": .string(rule.unit.isEmpty ? baseUnit(rule.ingredientId) : rule.unit),
                    "direction": .string(rule.effect),
                ])
            default:
                continue
            }
        }
        payload["modifierRules"] = .array(ruleValues)
        let content = JSONValue.object(payload.filter { $0.key != "recipeId" })
        if publishedRecipeId == nil || publishedPayload != content {
            let ok = await runner.run("publish") {
                let receipt = try await model.command("config.publishRecipe", .object(payload))
                publishedRecipeId = receipt.result["recipeId"]?.stringValue
                publishedPayload = content
            }
            guard ok else { return false }
        }
        // Written for a menu item: link the two. If only the link fails, the recipe is kept and
        // a second tap on Publish retries the link instead of publishing a second recipe.
        if let menuItem {
            guard let recipeId = publishedRecipeId else { return false }
            let linked = await runner.run("link") {
                try await model.command("config.mapMenuItem", ["menuItemId": .string(menuItem.id), "recipeId": .string(recipeId)])
            }
            guard linked else { return false }
        }
        done()
        return true
    }
}

// MARK: - Menu and routing

/// Links each POS menu item to a recipe and to the stations that must each mark it ready.
struct MenuRoutingScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<MenuCatalog>("/menu")
    let workspace: Workspace
    @StateObject private var feedback = ActionRunner()
    @State private var editing: MenuCatalog.Item?

    var body: some View {
        LoadedContent(loader: loader, retry: load) { menu in
            List {
                if menu.items.isEmpty {
                    ContentUnavailableView {
                        Label("No menu items", systemImage: "menucard")
                    } description: {
                        Text("Connect the POS and import its menu first.").foregroundStyle(Color.quiet)
                    }
                } else {
                    FormSection {
                        ForEach(menu.items) { item in
                            RowButton(allowed: workspace.canAny(["config.manage", "recipes.manage"])) {
                                editing = item
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    NameAndMore {
                                        Text(item.variationName.map { "\(item.name) (\($0))" } ?? item.name).font(.headline).foregroundStyle(.primary)
                                    } more: {
                                        // Without a recipe an item still works: only a missing station stops its tickets.
                                        if item.stationIds.isEmpty { StatusBadge(text: String(localized: "No station"), tone: .warning) }
                                    }
                                    Text(item.recipeName.map { String(localized: "Recipe: \($0)") } ?? String(localized: "No recipe · stock not tracked"))
                                        .font(.subheadline)
                                        .foregroundStyle(Color.quiet)
                                    Text(stationText(item, menu))
                                        .font(.subheadline)
                                        .foregroundStyle(Color.quiet)
                                    if item.quantityKind == "weighed" {
                                        Text("Sold by weight").font(.caption).foregroundStyle(Color.quiet)
                                    }
                                }
                                .contentShape(Rectangle())
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("menu-\(item.name)")
                        }
                    }
                }
            }
            .refreshable { await load() }
            .sheet(item: $editing) { item in
                MenuItemSheet(item: item, stations: menu.stations) {
                    feedback.confirm(String(localized: "\(item.name) saved"))
                    Task { await load() }
                }
            }
        }
        .navigationTitle("Menu and routing")
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    private func stationText(_ item: MenuCatalog.Item, _ menu: MenuCatalog) -> String {
        let labels = item.stationIds.compactMap { id in menu.stations.first { $0.id == id }?.label }
        return labels.isEmpty ? String(localized: "No station · tickets will be blocked") : String(localized: "Stations: \(labels.joined(separator: " + "))")
    }

    private func load() async {
        await loader.load { try await model.get("/menu") }
    }
}

struct MenuItemSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let item: MenuCatalog.Item
    let stations: [StationRef]
    let done: () -> Void
    @State private var link: RecipeLink
    @State private var stationIds: Set<String>
    @State private var quantityKind: String
    /// Why the recipes to choose from are not here.
    @State private var recipesError: String?

    init(item: MenuCatalog.Item, stations: [StationRef], done: @escaping () -> Void) {
        self.item = item
        self.stations = stations
        self.done = done
        _link = State(initialValue: RecipeLink(recipeId: item.recipeId, recipeName: item.recipeName))
        _stationIds = State(initialValue: Set(item.stationIds))
        _quantityKind = State(initialValue: item.quantityKind)
    }

    var body: some View {
        FormSheet(title: item.name, confirmTitle: String(localized: "Save"), runner: runner, confirm: submit) {
            FormSection {
                Picker("Recipe", selection: $link.chosen) {
                    Text("No recipe · stock not tracked").tag("")
                    ForEach(link.choices) { Text($0.name).tag($0.id) }
                }
                // Until the recipes are here, no recipe would be the only other choice.
                .disabled(!link.loaded)
                .quietChoice()
                .accessibilityIdentifier("menu-recipe")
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
                if stations.isEmpty {
                    Text("There are no stations yet. Add one under Setup, then Stations.").foregroundStyle(Color.quiet)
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
                Picker("Sold", selection: $quantityKind) {
                    Text("By the portion").tag("count")
                    Text("By weight").tag("weighed")
                }
                .quietChoice()
            } footer: {
                Text("By weight: the weight on the ticket multiplies the recipe.")
            }
        }
        .task { await loadRecipes() }
    }

    private func loadRecipes() async {
        do {
            let list: RecipeList = try await model.get("/recipes")
            link.read(list.recipes.filter { $0.currentVersionId != nil }.map { RecipeLink.Choice(id: $0.id, name: $0.name) })
            recipesError = nil
        } catch is CancellationError {
            // The sheet was closed.
        } catch {
            recipesError = error.userMessage
            announce(error.userMessage)
        }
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

// MARK: - Stations

struct StationsScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<MenuCatalog>("/menu")
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace
    @State private var adding = false
    @State private var newLabel = ""
    @State private var renaming: StationRef?
    @State private var removing: StationRef?
    @State private var moving: Moving?

    /// Moving a station's work on its own, or because the station could not be removed with it.
    private struct Moving: Identifiable {
        let station: StationRef
        /// Why removing was refused, in the server's words. Nil when moving was asked for by itself.
        var refusal: String?
        var id: String { station.id }
    }

    var body: some View {
        LoadedContent(loader: loader, retry: load) { menu in
            List {
                if menu.stations.isEmpty {
                    FormSection {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("No stations yet").font(.headline)
                            Text("Stations are where food is prepared. Each gets its own ticket screen.")
                                .font(.subheadline)
                                .foregroundStyle(Color.quiet)
                        }
                        .accessibilityElement(children: .combine)
                    }
                } else {
                    FormSection {
                        ForEach(menu.stations) { station in
                            HStack {
                                Text(station.label).frame(minHeight: 32)
                                Spacer(minLength: 8)
                                if workspace.can("config.manage") {
                                    Menu {
                                        Button { rename(station) } label: { Label("Rename", systemImage: "pencil") }
                                        if menu.stations.count > 1 {
                                            Button { moving = Moving(station: station) } label: { Label("Move work to another station", systemImage: "arrow.right.arrow.left") }
                                                .accessibilityIdentifier("move-work")
                                        }
                                        Button(role: .destructive) { removing = station } label: { Label("Remove", systemImage: "trash") }
                                    } label: {
                                        Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44).contentShape(Rectangle())
                                    }
                                    .accessibilityLabel(Text("Options for \(station.label)"))
                                    .accessibilityIdentifier("station-options-\(station.label)")
                                }
                            }
                            // A swipe asks first: removing a station changes where tickets go.
                            .swipeActions(allowsFullSwipe: false) {
                                if workspace.can("config.manage") {
                                    Button("Remove") { removing = station }.tint(Color.statusCritical)
                                    Button("Rename") { rename(station) }
                                }
                            }
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("station-\(station.label)")
                        }
                    } footer: {
                        Text("Closing a station? Move its work first.")
                    }
                }
                let presets = StationPresets.missing(from: menu.stations)
                if workspace.can("config.manage"), !presets.isEmpty {
                    FormSection {
                        ForEach(presets, id: \.self) { name in
                            Button {
                                Task { await add(name) }
                            } label: {
                                Label(name, systemImage: "plus.circle")
                                    .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                            .disabled(runner.busy)
                            .accessibilityLabel(Text("Add \(name)"))
                            .accessibilityIdentifier("preset-\(name)")
                        }
                    } header: {
                        Text("Ready-made")
                    }
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Stations")
        .toolbar {
            if workspace.can("config.manage") {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        newLabel = ""
                        adding = true
                    } label: {
                        Label("Add station", systemImage: "plus")
                    }
                    .accessibilityIdentifier("add-station")
                }
            }
        }
        .alert("New station", isPresented: $adding) {
            TextField("Name, e.g. Grill", text: $newLabel)
            Button("Add") {
                let label = newLabel.trimmingCharacters(in: .whitespaces)
                guard !label.isEmpty else {
                    nameMissing(String(localized: "Station not added"))
                    return
                }
                Task { await add(label) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Staff see it on tickets and on the station’s screen.")
        }
        .confirmationDialog("Remove this station?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { station in
            Button("Remove \(station.label)", role: .destructive) { Task { await archive(station) } }
            Button("Keep it", role: .cancel) {}
        } message: { _ in
            Text("Its screen stops receiving tickets. If it still has work, you choose where that goes first.")
        }
        .alert("Rename station", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { station in
            TextField("Name", text: $newLabel)
            Button("Save") {
                let label = newLabel.trimmingCharacters(in: .whitespaces)
                guard !label.isEmpty else {
                    nameMissing(String(localized: "Station not renamed"))
                    return
                }
                Task {
                    await runner.run("rename-station", success: String(localized: "Renamed to \(label)")) {
                        try await model.command("config.updateStation", ["stationId": .string(station.id), "label": .string(label)])
                    }
                    await load()
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .sheet(item: $moving) { item in
            MoveStationSheet(from: item.station, refusal: item.refusal, stations: (loader.value?.stations ?? []).filter { $0.id != item.station.id }) {
                runner.confirm($0)
                Task { await load() }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(runner)
    }

    private func add(_ label: String) async {
        await runner.run("add-station", success: String(localized: "\(label) added")) {
            try await model.command("config.createStation", ["label": .string(label)])
        }
        await load()
    }

    private func rename(_ station: StationRef) {
        newLabel = station.label
        renaming = station
    }

    /// An empty name is refused out loud rather than closing the prompt as if it had worked.
    private func nameMissing(_ title: String) {
        runner.failure = ActionRunner.Failure(title: title, message: String(localized: "Type a name for the station, such as Grill."), reasons: [])
    }

    private func archive(_ station: StationRef) async {
        let ok = await runner.run("archive-station", success: String(localized: "\(station.label) removed")) {
            try await model.command("config.updateStation", ["stationId": .string(station.id), "active": false])
        }
        // Refused because it still has work: offer the way out instead of only saying no.
        if !ok, let refusal = runner.failure, ["STATION_HAS_OPEN_WORK", "STATION_IN_ROUTING"].contains(refusal.code), (loader.value?.stations.count ?? 0) > 1 {
            runner.failure = nil
            moving = Moving(station: station, refusal: refusal.message)
        }
        await load()
    }

    private func load() async {
        await loader.load { try await model.get("/menu") }
    }
}

/// Moves everything a station still has to do to another one, for a station that breaks down, falls
/// behind or closes. When removing the station was refused, it is removed in the same go.
private struct MoveStationSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let from: StationRef
    let refusal: String?
    let stations: [StationRef]
    let done: (String) -> Void
    @State private var target: String?
    @State private var newOrders = true
    /// What a move that went through said, when removing the station after it did not.
    @State private var moved: String?

    /// A station that new orders still go to cannot be removed.
    private var removes: Bool { refusal != nil && newOrders }

    var body: some View {
        FormSheet(title: String(localized: "Move work"), confirmTitle: removes ? String(localized: "Move and remove") : String(localized: "Move"),
                  confirmDisabled: target == nil, runner: runner, confirm: submit) {
            if let refusal {
                FormSection { Label(refusal, systemImage: "info.circle").foregroundStyle(Color.quiet) }
            }
            FormSection {
                ForEach(stations) { station in
                    let chosen = target == station.id
                    Button {
                        target = station.id
                    } label: {
                        HStack {
                            Text(station.label).foregroundStyle(Color.primary)
                            Spacer()
                            if chosen { Image(systemName: "checkmark").fontWeight(.semibold).accessibilityHidden(true) }
                        }
                        .frame(minHeight: 32)
                        .contentShape(Rectangle())
                    }
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                    .accessibilityIdentifier("move-to-\(station.label)")
                }
            } header: {
                Text("Move \(from.label)’s work to")
            } footer: {
                Text("The other station gets everything \(from.label) still has to do. Started portions stay started.")
            }
            FormSection {
                Toggle("Send new orders there too", isOn: $newOrders)
                    .accessibilityIdentifier("move-new-orders")
            } footer: {
                Text(newOrders
                    ? "Every dish of \(from.label) goes to the other station from now on."
                    : refusal == nil ? "Only what is open now is moved. New orders still go to \(from.label)." : "Only what is open now is moved. New orders still go to \(from.label), so it stays.")
            }
        }
    }

    private func submit() async -> Bool {
        guard let target, let station = stations.first(where: { $0.id == target }) else { return false }
        var words = ""
        let ok = await runner.run("move-work") {
            // Sent again after only the removing failed, this moves whatever arrived since: nothing twice.
            let receipt = try await model.command("config.moveStationWork", ["fromStationId": .string(from.id), "toStationId": .string(target), "futureOrders": .bool(newOrders)])
            words = moved ?? OwnerWords.workMoved(to: station.label, portions: receipt.result["portions"]?.intValue ?? 0,
                                                  dishes: receipt.result["dishes"]?.intValue ?? 0, future: newOrders)
            moved = words
            if removes {
                try await model.command("config.updateStation", ["stationId": .string(from.id), "active": false])
                words += " " + String(localized: "\(from.label) removed.")
            }
        }
        if ok { done(words) }
        return ok
    }
}

/// An amount with its unit beside it; under it at the accessibility text sizes, so that a pack size
/// with a long name never takes the room the number is typed in.
private struct AmountAndUnit<Amount: View, Unit: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Unit buttons take a line of their own under the amount; a plain unit stays beside it.
    let stacked: Bool
    @ViewBuilder let amount: () -> Amount
    @ViewBuilder let unit: () -> Unit

    var body: some View {
        // One layout that changes its direction: the field keeps its focus and what was typed.
        let layout = stacked || typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout())
        layout {
            amount()
            unit()
        }
    }
}

/// The unit beside an amount: a choice when the ingredient can be measured more than one way
/// (kg, g, lb, oz), plain text when it cannot ("each").
private struct UnitChoice: View {
    @Binding var unit: String
    let baseUnit: String

    private var units: [String] {
        let known = Quantity.entryUnits(for: baseUnit)
        // A recipe written with a pack size keeps it until someone picks something else.
        return unit.isEmpty || known.contains(unit) ? known : [unit] + known
    }

    var body: some View {
        if units.count > 1 {
            UnitButtons(units: units, unit: Binding(get: { unit.isEmpty ? baseUnit : unit }, set: { unit = $0 }))
        } else {
            Text(Quantity.unitLabel(unit.isEmpty ? baseUnit : unit)).foregroundStyle(Color.quiet)
        }
    }
}
