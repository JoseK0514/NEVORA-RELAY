import SwiftUI

/// Reads a message out over whatever VoiceOver is saying, such as the name of the field that just
/// took the cursor.
@MainActor
func announce(_ text: String) {
    var words = AttributedString(text)
    words.accessibilitySpeechAnnouncementPriority = .high
    AccessibilityNotification.Announcement(words).post()
}

/// What is wrong with what was typed, under the field it is about.
struct FieldProblem: View {
    let text: String
    let identifier: String

    var body: some View {
        Label {
            Text(text).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "exclamationmark.circle.fill").accessibilityHidden(true)
        }
        .foregroundStyle(Color.statusCritical)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(identifier)
    }
}

/// An email address. A pasted one often brings a space along, which is taken out here.
struct EmailField: View {
    var title = String(localized: "Email")
    @Binding var text: String
    let identifier: String

    var body: some View {
        TextField(title, text: $text)
            .credentialType(.username)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .onChange(of: text) { _, now in
                let clean = Typed.email(now)
                if clean != now { text = clean }
            }
            .accessibilityIdentifier(identifier)
    }
}

extension View {
    /// The one main button of a form, as wide as its rows and without a row behind it.
    func formButton() -> some View {
        listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
    }

    /// The sentence a form begins with, above its first field.
    func formIntroduction() -> some View {
        font(.body).foregroundStyle(.primary).textCase(nil).fixedSize(horizontal: false, vertical: true).padding(.bottom, 6)
    }

    /// The name of a restaurant or a place: a capital for each word, and never corrected into another word.
    func properName() -> some View { textInputAutocapitalization(.words).autocorrectionDisabled() }

    /// Rows that open a screen: easy to hit, whatever the text size.
    func tapRow() -> some View { frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle()) }
}

/// The app's notice on the sign-in and unlock screens: why access ended, or that something was done.
struct NoticeSection: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        if let notice = model.notice {
            FormSection {
                Banner(text: notice, tone: model.noticeIsGood ? .good : .warning)
                    .listRowInsets(EdgeInsets())
                    .accessibilityIdentifier("access-notice")
            }
        }
    }
}

/// A row with a name and one line about it.
struct ExplainedRow: View {
    let title: String
    let about: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
            Text(about).font(.footnote).foregroundStyle(Color.quiet)
        }
        .fixedSize(horizontal: false, vertical: true)
        .tapRow()
        .accessibilityElement(children: .combine)
    }
}
