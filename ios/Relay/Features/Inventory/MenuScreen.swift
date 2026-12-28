import SwiftUI

/// Placeholder until the Menu screen is merged, so that everything around it can be compiled.
struct MenuScreen: View {
    enum Show { case all, withoutRecipe }
    let workspace: Workspace
    var show: Show = .all

    var body: some View { MenuRoutingScreen(workspace: workspace) }
}
