import SwiftUI

/// The sheet a problem's button opens, with what it needs already loaded.
enum ProblemStep: Identifiable {
    case resolve(ExceptionList.Item)
    case stations(ExceptionList.Item, [StationRef])
    case recipe(ExceptionList.Item, RecipeList.Recipe?, MenuCatalog.Item?)

    var id: String {
        switch self {
        case let .resolve(item): return "resolve-\(item.id)"
        case let .stations(item, _): return "stations-\(item.id)"
        case let .recipe(item, _, _): return "recipe-\(item.id)"
        }
    }
}

/// What the button on a problem does. The same on Today and in the list of problems.
@MainActor
struct ProblemSteps {
    let model: AppModel
    let runner: ActionRunner
    let workspace: Workspace
    /// Reads the problems again and answers with those that are open.
    let reload: () async -> [ExceptionList.Item]
    let show: (ProblemStep) -> Void

    func isRunning(_ item: ExceptionList.Item) -> Bool { runner.isPending("fix-\(item.id)") }

    /// The two that only lead to a page are links, and never come here.
    func take(_ fix: ProblemFix, for item: ExceptionList.Item) {
        Task {
            await runner.run("fix-\(item.id)") {
                switch fix {
                case .chooseStations: try await chooseStations(item)
                case .refreshMenu: try await refreshMenu(item)
                case let .writeRecipe(menuItemId): try await writeRecipe(item, menuItemId)
                case let .editRecipe(recipeId): try await editRecipe(item, recipeId)
                case .checkStock, .countStock: break
                }
            }
        }
    }

    private func chooseStations(_ item: ExceptionList.Item) async throws {
        let menu: MenuCatalog = try await model.get("/menu")
        show(.stations(item, menu.stations))
    }

    /// Brings in the new item, then goes straight on to choosing its station.
    private func refreshMenu(_ item: ExceptionList.Item) async throws {
        let integration: IntegrationStatus = try await model.get("/integration")
        guard let connection = integration.connection else {
            stop(String(localized: "The POS is not connected"), String(localized: "Connect it under Setup, then Restaurant. The menu comes from there."))
            return
        }
        try await model.command("pos.importMenu", ["connectionId": .string(connection.id)])
        // Gone from the list means that it was put right meanwhile.
        guard let now = await reload().first(where: { $0.id == item.id }), now.status == "open" else { return }
        if now.menuItemId == nil {
            stop(String(localized: "Still not in the menu"), String(localized: "The menu is up to date, and the POS doesn’t list this item in it. Check the item in the POS, then update the menu again."))
        } else if ProblemFix.chooseStations.allowed(workspace.can) {
            try await chooseStations(now)
        } else {
            runner.confirm(String(localized: "Menu updated"))
        }
    }

    private func writeRecipe(_ item: ExceptionList.Item, _ menuItemId: String) async throws {
        let menu: MenuCatalog = try await model.get("/menu")
        guard let dish = menu.items.first(where: { $0.id == menuItemId }) else {
            stop(String(localized: "No longer in the menu"), String(localized: "The POS doesn’t sell this item any more, so it needs no recipe. You can close this problem."))
            return
        }
        // Somebody may have given it one since this list was read.
        if let recipeId = dish.recipeId { return try await editRecipe(item, recipeId) }
        show(.recipe(item, nil, dish))
    }

    private func editRecipe(_ item: ExceptionList.Item, _ recipeId: String) async throws {
        let list: RecipeList = try await model.get("/recipes")
        guard let recipe = list.recipes.first(where: { $0.id == recipeId }) else {
            stop(String(localized: "Recipe not found"), String(localized: "Pull down to refresh this list and try again."))
            return
        }
        show(.recipe(item, recipe, nil))
    }

    private func stop(_ title: String, _ message: String) {
        runner.failure = ActionRunner.Failure(title: title, message: message, reasons: [])
    }
}

struct ProblemStepSheet: View {
    let step: ProblemStep
    /// Called with what to confirm once the step is done.
    let finished: (String) -> Void

    var body: some View {
        switch step {
        case let .resolve(item):
            ResolveExceptionSheet(item: item) {
                finished(item.isJob ? String(localized: "Notice closed. The update still needs review.") : String(localized: "Problem closed"))
            }
        case let .stations(item, stations):
            RouteItemSheet(item: item, stations: stations) { finished($0) }
        case let .recipe(_, recipe, dish):
            RecipeEditorSheet(existing: recipe, menuItem: dish) {
                finished(String(localized: "Recipe published. Portions nobody has started use it from now on."))
            }
        }
    }
}

/// A problem's button, wherever the problem stands: a link where the step is a page of its own,
/// otherwise a button that first loads what the step needs.
struct ProblemFixControl<Words: View>: View {
    let item: ExceptionList.Item
    let fix: ProblemFix
    let steps: ProblemSteps
    @ObservedObject var runner: ActionRunner
    @ViewBuilder let words: (_ running: Bool) -> Words

    var body: some View {
        Group {
            switch fix {
            case let .checkStock(ingredientId):
                NavigationLink {
                    IngredientDetailScreen(workspace: steps.workspace, ingredientId: ingredientId, name: nil)
                } label: {
                    words(false)
                }
            case .countStock:
                NavigationLink {
                    InventoryScreen(workspace: steps.workspace)
                } label: {
                    words(false)
                }
            default:
                Button { steps.take(fix, for: item) } label: { words(steps.isRunning(item)).contentShape(Rectangle()) }
                    .disabled(runner.busy)
            }
        }
        .accessibilityIdentifier("fix-\(item.type)")
    }
}
