import SwiftUI

/// A question that must be answered before something that cannot be taken back. Whoever asks waits.
@MainActor
final class LastQuestion: ObservableObject {
    @Published var isAsking = false
    private var waiting: CheckedContinuation<Bool, Never>?

    func ask() async -> Bool {
        guard waiting == nil else { return false }
        return await withCheckedContinuation { answer in
            waiting = answer
            isAsking = true
        }
    }

    func answer(_ yes: Bool) {
        waiting?.resume(returning: yes)
        waiting = nil
    }
}

extension View {
    /// An alert and not a menu: it has nothing outside it to tap, so one of the two is always the answer.
    func lastQuestion(_ question: LastQuestion, _ title: String, message: String, yes: String) -> some View {
        modifier(LastQuestionAlert(question: question, title: title, message: message, yes: yes))
    }
}

private struct LastQuestionAlert: ViewModifier {
    @ObservedObject var question: LastQuestion
    let title: String
    let message: String
    let yes: String

    func body(content: Content) -> some View {
        content
            .alert(title, isPresented: $question.isAsking) {
                Button(yes, role: .destructive) { question.answer(true) }
                Button("Cancel", role: .cancel) { question.answer(false) }
            } message: {
                Text(message)
            }
            .onDisappear { question.answer(false) }
    }
}

/// How a signed-in person shows that it is still them: their password, or a code to their confirmed
/// address. Somebody without a password has only the code.
struct ProofSection: View {
    @EnvironmentObject private var model: AppModel
    @Binding var password: String
    let problem: String?
    let identifier: String
    let codePending: Bool
    let askForCode: () -> Void
    var help: String?

    var body: some View {
        FormSection {
            if model.hasPassword {
                SecureField("Your password", text: $password)
                    // Its name once something is typed, when the words in the field are gone.
                    .accessibilityLabel(Text("Your password"))
                    .credentialType(.password)
                    .accessibilityIdentifier(identifier)
            }
            if model.canProveByEmail {
                Button(action: askForCode) {
                    Text(model.hasPassword ? String(localized: "Use a code by email instead") : String(localized: "Email me a code")).tapRow()
                }
                .disabled(codePending)
                .accessibilityIdentifier("proof-by-email")
            }
        } footer: {
            if let problem {
                FieldProblem(text: problem, identifier: "\(identifier)-problem")
            } else if let help {
                Text(help)
            }
        }
    }
}
