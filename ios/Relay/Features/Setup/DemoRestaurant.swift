import SwiftUI

/// The practice kitchen is a ready kitchen with orders to work, for showing Relay to someone and for
/// training staff before a POS is connected. The server keeps it as a restaurant of its own, so
/// nothing done in it can reach a real restaurant's stock, tickets or records.

/// Offered where someone has no restaurant yet, or from Setup in their own restaurant.
struct OpenDemoSection: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject var runner: ActionRunner

    private var hasDemo: Bool { model.session?.businesses.contains { $0.isDemo } ?? false }

    var body: some View {
        FormSection {
            Button {
                Task { await runner.run("open-demo") { try await model.openDemo() } }
            } label: {
                HStack(spacing: 12) {
                    Label(hasDemo ? String(localized: "Open the practice kitchen") : String(localized: "Try a practice kitchen"), systemImage: "fork.knife")
                    Spacer()
                    if runner.isPending("open-demo") {
                        ProgressView().accessibilityLabel(Text("Getting the practice kitchen ready"))
                    }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .disabled(runner.busy)
            .accessibilityIdentifier("open-demo")
        }
    }
}

/// What an owner can do in the practice kitchen, at the top of Today and Setup.
struct DemoSection: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject var runner: ActionRunner
    /// Today only offers the next order. Setup also offers to start over or to go to a real restaurant.
    var full = false
    @State private var confirmStartOver = false
    @State private var creating = false

    private var ownRestaurant: SessionOverview.Business? { model.session?.businesses.first { !$0.isDemo && !$0.locations.isEmpty } }

    var body: some View {
        FormSection {
            PracticeOrderButton(runner: runner) { sending in
                HStack(spacing: 12) {
                    Label("Send an order to the kitchen", systemImage: "paperplane")
                    Spacer()
                    if sending { ProgressView().accessibilityLabel(Text("Sending")) }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityIdentifier("demo-send")
            if full {
                Button {
                    confirmStartOver = true
                } label: {
                    HStack(spacing: 12) {
                        Label("Reset this kitchen…", systemImage: "arrow.counterclockwise")
                        Spacer()
                        if runner.isPending("start-over") { ProgressView().accessibilityLabel(Text("Getting the practice kitchen ready")) }
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .disabled(runner.busy)
                .accessibilityIdentifier("demo-start-over")
                // On the button itself: anything attached to a list section is repeated on each of
                // its rows, and a sheet asked for by several rows at once does not open.
                .confirmationDialog("Reset this kitchen?", isPresented: $confirmStartOver, titleVisibility: .visible) {
                    Button("Reset", role: .destructive) {
                        Task { await runner.run("start-over") { try await model.openDemo(startOver: true) } }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("You get full shelves and fresh orders. Current tickets, changes and paired devices are removed.")
                }
                if let own = ownRestaurant, let location = own.locations.first {
                    Button {
                        model.select(locationId: location.id)
                    } label: {
                        Label("Go to \(own.name)", systemImage: "arrow.left.arrow.right").frame(minHeight: 44)
                    }
                    .disabled(runner.busy)
                    .accessibilityIdentifier("demo-leave")
                } else {
                    Button {
                        creating = true
                    } label: {
                        Label("Set up your own restaurant", systemImage: "building.2").frame(minHeight: 44)
                    }
                    .disabled(runner.busy)
                    .accessibilityIdentifier("demo-create-own")
                    .sheet(isPresented: $creating) { CreateRestaurantView(offersDemo: false) }
                }
            }
        }
    }
}

/// Sends the next order to the practice kitchen, by the same path a POS order takes.
struct PracticeOrderButton<Content: View>: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject var runner: ActionRunner
    @ViewBuilder var content: (_ sending: Bool) -> Content

    var body: some View {
        Button {
            Task {
                var number = ""
                let sent = await runner.run("sample-order") {
                    let receipt = try await model.command("demo.sendOrder", [:])
                    number = receipt.result["orderNumber"]?.stringValue ?? ""
                }
                if sent { runner.confirm(String(localized: "Order \(number) is on its way to the kitchen")) }
            }
        } label: {
            content(runner.isPending("sample-order"))
        }
        .disabled(runner.busy)
    }
}

/// The Kitchen tab's own way to send an order, so a trainer never has to leave the board.
struct PracticeOrderToolbar: ViewModifier {
    @StateObject private var runner = ActionRunner()
    let isDemo: Bool

    func body(content: Content) -> some View {
        if isDemo {
            content
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        PracticeOrderButton(runner: runner) { sending in
                            Image(systemName: "paperplane.fill")
                                .opacity(sending ? 0 : 1)
                                .overlay { if sending { ProgressView().controlSize(.small) } }
                        }
                        .accessibilityLabel(Text("Send an order to the kitchen"))
                        .accessibilityIdentifier("demo-send-kitchen")
                    }
                }
                .actionFeedback(runner)
        } else {
            content
        }
    }
}
