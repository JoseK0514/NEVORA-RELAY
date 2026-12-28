import SwiftUI

/// The end of an account. What happens to each restaurant is said and chosen first, then the person
/// shows that it is them, and then they are asked once more.
struct DeleteAccountScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var loader = Loader<DeletionPreview>()
    @StateObject private var runner = ActionRunner()
    @StateObject private var question = LastQuestion()
    @StateObject private var questionAfterCode = LastQuestion()
    @State private var plan = DeletionPlan()
    @State private var password = ""
    @State private var problem: String?
    @State private var choiceProblem: String?
    /// The restaurant it is about: said under its choices, and brought into view.
    @State private var undecided: String?
    @State private var problemCount = 0
    @State private var step: CodeStep?
    @FocusState private var typing: Bool

    var body: some View {
        LoadedContent(loader: loader, retry: load) { preview in
            ScrollViewReader { page in
            Form {
                FormSection {
                    Text("Your name, email, password, PINs and every sign-in are deleted. This can’t be undone.")
                        .accessibilityIdentifier("delete-intro")
                        .id("delete-intro")
                }
                if let choiceProblem, undecided == nil {
                    FormSection { FieldProblem(text: choiceProblem, identifier: "delete-problem") }
                }
                ForEach(preview.owned) { restaurant in owned(restaurant) }
                if !preview.workedAt.isEmpty {
                    FormSection {
                        Text("You lose access to \(preview.workedAt.map(\.name).formatted(.list(type: .and))).")
                            .accessibilityIdentifier("delete-loses")
                    }
                }
                ProofSection(password: $password, problem: problem, identifier: "delete-password", codePending: runner.busy,
                             askForCode: { Task { await askForCode(preview) } },
                             help: canProve ? nil : String(localized: "Relay can’t send email right now, so this has to wait. Try again later."))
                    .focused($typing)
                if model.hasPassword {
                    FormSection {
                        ActionButton(title: String(localized: "Delete account"), role: .destructive, pending: runner.isPending("delete")) {
                            Task { await deleteByPassword(preview) }
                        }
                        .formButton()
                        .accessibilityIdentifier("delete-submit")
                    }
                }
            }
            .onChange(of: problemCount) { _, _ in
                withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : .easeOut(duration: 0.25)) { page.scrollTo(undecided ?? "delete-intro", anchor: .center) }
            }
            }
            .disabled(runner.isPending("delete"))
            .lastQuestion(question, String(localized: "Delete your account?"), message: consequence(preview), yes: String(localized: "Delete account"))
            .navigationDestination(item: $step) { step in
                EmailCodeView(step: step, purpose: .proof, title: String(localized: "Delete account"), button: String(localized: "Delete account"), destructive: true,
                              confirm: { await questionAfterCode.ask() },
                              again: { try await model.askForProofCode() },
                              send: { challenge, code, _ in
                                  do {
                                      try await model.deleteAccount(proof: .code(challengeId: challenge, code: code), restaurants: plan.json(for: preview))
                                  } catch let error as APIError where error.code == "RESTAURANTS_CHANGED" {
                                      self.step = nil
                                      await restaurantsChanged(error)
                                      throw CancellationError()
                                  }
                              })
                    .lastQuestion(questionAfterCode, String(localized: "Delete your account?"), message: consequence(preview), yes: String(localized: "Delete account"))
            }
        }
        .navigationTitle("Delete account")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(runner.isPending("delete"))
        .actionFeedback(runner)
        .onChange(of: password) { _, now in if !now.isEmpty { problem = nil } }
        .onChange(of: plan) { _, _ in choiceProblem = nil }
        .task { if loader.value == nil { await load() } }
    }

    private var canProve: Bool { model.hasPassword || model.canProveByEmail }

    @ViewBuilder private func owned(_ restaurant: DeletionPreview.Restaurant) -> some View {
        FormSection {
            ForEach(restaurant.canHandTo) { person in
                choice(.handOver(membershipId: person.membershipId), String(localized: "Hand over to \(person.displayName)"), restaurant)
                    .accessibilityIdentifier("hand-over-\(person.displayName)")
            }
            choice(.close, String(localized: "Close the restaurant"), restaurant)
                .accessibilityIdentifier("close-\(restaurant.name)")
                .id(restaurant.businessId)
        } header: {
            Text("What happens to \(restaurant.name)?").formIntroduction()
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if let choiceProblem, undecided == restaurant.businessId { FieldProblem(text: choiceProblem, identifier: "delete-problem") }
                switch plan[restaurant.businessId] {
                case .handOver: Text("They become the owner at every location. The restaurant goes on. Their PIN stops working, and they choose a new one.")
                default:
                    Text("Closing stops its kitchen screens and its POS connection, and its team loses access.")
                    if restaurant.canHandTo.isEmpty { Text("To hand it over instead, invite a manager first.") }
                }
                Text(facts(restaurant)).accessibilityIdentifier("delete-facts")
            }
        }
    }

    /// Two short sentences with their own numbers, so each language can count its own way.
    private func facts(_ restaurant: DeletionPreview.Restaurant) -> String {
        String(localized: "Tickets still open: \(restaurant.openTickets).") + " " + String(localized: "Paired kitchen devices: \(restaurant.pairedDevices).")
    }

    private func choice(_ choice: DeletionPlan.Choice, _ title: String, _ restaurant: DeletionPreview.Restaurant) -> some View {
        let chosen = plan[restaurant.businessId] == choice
        return Button { plan[restaurant.businessId] = choice } label: {
            HStack {
                Text(title).foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 12)
                Image(systemName: "checkmark").font(.headline).foregroundStyle(Color.accentColor).opacity(chosen ? 1 : 0).accessibilityHidden(true)
            }
            .tapRow()
        }
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }

    private func consequence(_ preview: DeletionPreview) -> String {
        let closing = plan.closing(in: preview)
        guard !closing.isEmpty else { return String(localized: "This can’t be undone.") }
        return String(localized: "This closes \(closing.formatted(.list(type: .and))) for everyone. It can’t be undone.")
    }

    private func load() async {
        await loader.load { try await model.deletionPreview() }
        if let preview = loader.value { plan.keepWhatHolds(in: preview) }
    }

    /// Whether every restaurant has its answer. Says which one has not.
    private func isDecided(_ preview: DeletionPreview) -> Bool {
        guard let open = plan.undecided(in: preview) else { return true }
        say(String(localized: "Choose what happens to \(open.name)."), about: open.businessId)
        return false
    }

    private func say(_ words: String, about restaurant: String? = nil) {
        undecided = restaurant
        choiceProblem = words
        problemCount += 1
        announce(words)
    }

    private func restaurantsChanged(_ error: APIError) async {
        await load()
        say(error.message)
    }

    private func askForCode(_ preview: DeletionPreview) async {
        guard isDecided(preview), let email = model.session?.user.email else { return }
        await runner.run("proof") { step = CodeStep(email: email, challenge: try await model.askForProofCode()) }
    }

    private func deleteByPassword(_ preview: DeletionPreview) async {
        guard !runner.busy, isDecided(preview) else { return }
        guard !password.isEmpty else { return refuse(String(localized: "Enter your password.")) }
        typing = false
        guard await question.ask() else { return }
        await runner.run("delete") {
            do {
                try await model.deleteAccount(proof: .password(password), restaurants: plan.json(for: preview))
            } catch let error as APIError where error.code == "WRONG_PASSWORD" {
                password = ""
                refuse(error.message)
                throw CancellationError()
            } catch let error as APIError where error.code == "RESTAURANTS_CHANGED" {
                await restaurantsChanged(error)
                throw CancellationError()
            }
        }
    }

    private func refuse(_ words: String) {
        problem = words
        typing = true
        announce(words)
    }
}
