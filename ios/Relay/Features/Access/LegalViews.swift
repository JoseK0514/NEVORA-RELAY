import SwiftUI

/// The privacy policy, the terms and support. They come up from below as one sheet with three pages: a tap
/// on a name or a swipe turns the page, and each keeps its place.
struct LegalSheet: View {
    let texts: LegalTexts
    @State var page: LegalPage
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            TabView(selection: $page) {
                ForEach(LegalPage.allCases) { one in
                    LegalPageView(texts: texts, page: one).tag(one)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            // The words run on under the home indicator instead of being cut off above it.
            .ignoresSafeArea(.container, edges: .bottom)
            .background(Color(.systemBackground))
            .safeAreaInset(edge: .top, spacing: 0) {
                // Let the native pager own its transition. Animating this second binding
                // can select Support while the pager displays Privacy on iOS 27.
                Picker("Page", selection: $page) {
                    Text("Privacy").tag(LegalPage.privacy)
                    Text("Terms").tag(LegalPage.terms)
                    Text("Support").tag(LegalPage.support)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .controlSize(.large)
                .frame(maxWidth: 520)
                .padding(.horizontal, 20)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity)
                .background(.bar)
                .accessibilityIdentifier("legal-pages")
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("legal-done")
                }
            }
        }
        .presentationSizing(.page)
        .presentationDragIndicator(.visible)
    }
}

private struct LegalPageView: View {
    let texts: LegalTexts
    let page: LegalPage
    @ScaledMetric private var gap = 28

    /// Quieter than the text and still easy to read: the system's secondary gray is too pale for whole sentences.
    private static let quiet = Color.primary.opacity(0.68)

    /// The language the app is shown in, which is not always the first one of the device.
    private var spanish: Bool { Bundle.main.preferredLocalizations.first?.hasPrefix("es") == true }
    private var address: URL? {
        switch page {
        case .privacy: ServerAddress.privacyPolicy
        case .support: ServerAddress.support
        case .terms: nil
        }
    }

    var body: some View {
        ScrollView {
            if let text = texts.text(page, spanish: spanish) {
                VStack(alignment: .leading, spacing: gap) {
                    if texts.approved == nil {
                        Banner(text: String(localized: "Draft. Not approved and not in effect. The marked parts are still being decided."), tone: .warning)
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        Text(text.title)
                            .font(.largeTitle.bold())
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("legal-title-\(page.rawValue)")
                        Text(text.intro).font(.title3).foregroundStyle(Self.quiet)
                        if let day = texts.day {
                            Text("Last updated: \(day.formatted(Date.FormatStyle(date: .long, time: .omitted, timeZone: .gmt)))")
                                .font(.subheadline).foregroundStyle(Self.quiet)
                        }
                    }
                    ForEach(text.sections) { section in
                        VStack(alignment: .leading, spacing: 10) {
                            Text(section.heading).font(.title3.bold()).accessibilityAddTraits(.isHeader)
                            ForEach(Array(section.blocks.enumerated()), id: \.offset) { _, block in LegalBlockView(block: block) }
                        }
                    }
                    if let address {
                        Link(destination: address) { Label("Open in the browser", systemImage: "safari").tapRow() }
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                // A line of about 70 letters is easy to follow, also on a wide iPad.
                .frame(maxWidth: 640, alignment: .leading)
                .padding(.horizontal, 24)
                .padding(.top, 20)
                // Room for the home indicator under the last line.
                .padding(.bottom, 56)
                .frame(maxWidth: .infinity)
            }
        }
    }
}

private struct LegalBlockView: View {
    let block: LegalTexts.Block
    @ScaledMetric private var mark = 24

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            switch block.kind {
            case .text: EmptyView()
            case .item: Text(verbatim: "•").bold().foregroundStyle(Color.accentColor).frame(width: mark, alignment: .leading).accessibilityHidden(true)
            case .step: Text(verbatim: "\(block.number ?? 0).").bold().monospacedDigit().foregroundStyle(Color.accentColor).frame(width: mark, alignment: .leading)
            }
            Text(words).lineSpacing(3).tint(.accentColor)
        }
        .accessibilityElement(children: .combine)
    }

    private var words: AttributedString {
        block.runs.reduce(into: AttributedString()) { all, run in
            var part = AttributedString(run.text)
            if run.bold == true { part.inlinePresentationIntent = .stronglyEmphasized }
            if run.open == true {
                part.foregroundColor = .statusWarning
                part.backgroundColor = Color.statusWarning.opacity(0.14)
            }
            if let mail = run.mail { part.link = URL(string: "mailto:\(mail)") }
            all += part
        }
    }
}

/// Opens the sheet at a page. It belongs on the whole form, never on a section: a section hands it to
/// each of its rows, and one row then closes the sheet that another one opened.
extension View {
    func legalSheet(_ page: Binding<LegalPage?>) -> some View {
        sheet(item: page) { page in
            if let texts = LegalTexts.shown { LegalSheet(texts: texts, page: page) }
        }
    }
}

/// The rows at the foot of Welcome and My account. Without approved texts a release build has none.
/// The screen opens the page with `legalSheet`.
struct AboutSection: View {
    @Binding var page: LegalPage?

    var body: some View {
        if LegalTexts.shown != nil {
            FormSection {
                row("Privacy policy", "hand.raised", .privacy)
                row("Terms and conditions", "doc.text", .terms)
                row("Support", "questionmark.circle", .support)
            }
        }
    }

    private func row(_ title: LocalizedStringKey, _ symbol: String, _ opens: LegalPage) -> some View {
        Button { page = opens } label: { Label(title, systemImage: symbol).tapRow() }
            .accessibilityIdentifier("legal-\(opens.rawValue)")
    }
}

/// Under the button that makes an account. The screen opens the page with `legalSheet`.
struct AcceptingTerms: View {
    @Binding var page: LegalPage?

    var body: some View {
        if LegalTexts.shown != nil {
            FormSection {
                Button("Terms and conditions") { page = .terms }.accessibilityIdentifier("signup-terms")
                Button("Privacy policy") { page = .privacy }.accessibilityIdentifier("signup-privacy")
            } header: {
                Text("By creating an account you accept the terms. The privacy policy says what we keep about you.").formIntroduction()
            }
        }
    }
}
