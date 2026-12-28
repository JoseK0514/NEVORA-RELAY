import SwiftUI

/// Meaning of a status. Every tone pairs a colour with a symbol and words, so nothing depends on colour alone.
enum Tone {
    case neutral, info, good, warning, critical

    var color: Color {
        switch self {
        case .neutral: return .secondary
        case .info: return .accentColor
        case .good: return .green
        case .warning: return .orange
        case .critical: return .red
        }
    }

    /// Colour for words and symbols in this tone. See `Color.statusGood` for why it is not `color`.
    var textColor: Color {
        switch self {
        case .neutral: return .primary
        case .info: return .accentColor
        case .good: return .statusGood
        case .warning: return .statusWarning
        case .critical: return .statusCritical
        }
    }

    var symbol: String {
        switch self {
        case .neutral: return "circle"
        case .info: return "info.circle.fill"
        case .good: return "checkmark.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .critical: return "xmark.octagon.fill"
        }
    }
}

extension Color {
    // Status colours for words and symbols. System green, orange and red are too light to read as
    // text on a light background, so these are darker in light appearance and lighter in dark
    // appearance: at least 4.5:1 against the system backgrounds and the tinted badge fills.
    static let statusGood = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.45, green: 0.87, blue: 0.55, alpha: 1) : UIColor(red: 0.07, green: 0.40, blue: 0.16, alpha: 1) })
    static let statusWarning = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 1.00, green: 0.72, blue: 0.30, alpha: 1) : UIColor(red: 0.55, green: 0.29, blue: 0.00, alpha: 1) })
    static let statusCritical = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 1.00, green: 0.50, blue: 0.46, alpha: 1) : UIColor(red: 0.70, green: 0.11, blue: 0.09, alpha: 1) })
    /// Quiet words and their symbols. The system's own grey is 3.4:1 on white; this one is 5.5:1 there and at
    /// least 4.5:1 on the grey page and on a grey button. In dark appearance the system's is light enough.
    /// Lines, fills, placeholders and what is switched off keep the system's greys.
    static let quiet = Color(UIColor { traits in
        guard traits.userInterfaceStyle != .dark else { return .secondaryLabel.resolvedColor(with: traits) }
        return traits.accessibilityContrast == .high ? UIColor(red: 0.30, green: 0.30, blue: 0.32, alpha: 1) : UIColor(red: 0.408, green: 0.408, blue: 0.424, alpha: 1)
    })
    /// A green dark enough to carry white button text (5:1).
    static let readyFill = Color(red: 0.10, green: 0.46, blue: 0.21)
    /// Fill of a main action button. The same deep teal in light and dark appearance, so its
    /// white label keeps a contrast above 7:1 (the dark-appearance accent is too light for that).
    static let actionFill = Color(red: 0.059, green: 0.365, blue: 0.424)
    /// Fill of a main button that destroys something. The system's red carries white at only 3.6:1; this
    /// one, the red of our critical words, at 6.9:1, in light and dark appearance.
    static let destructiveFill = Color(red: 0.70, green: 0.11, blue: 0.09)
}

/// A section of a list or form whose title and note are in our own quiet colour. The system draws them in
/// a grey that is too light, and says so nowhere it could be changed for all of them.
struct FormSection<Header: View, Content: View, Footer: View>: View {
    // Nil, not an empty view: a section leaves room for a title that is there and empty.
    private let header: Header?
    private let footer: Footer?
    private let content: Content

    init(@ViewBuilder content: () -> Content, @ViewBuilder header: () -> Header, @ViewBuilder footer: () -> Footer) {
        self.content = content()
        self.header = header()
        self.footer = footer()
    }

    var body: some View {
        if let header, let footer {
            Section { content } header: { header.foregroundStyle(Color.quiet) } footer: { footer.foregroundStyle(Color.quiet) }
        } else if let header {
            Section { content } header: { header.foregroundStyle(Color.quiet) }
        } else if let footer {
            Section { content } footer: { footer.foregroundStyle(Color.quiet) }
        } else {
            Section { content }
        }
    }
}

extension FormSection where Header == EmptyView {
    init(@ViewBuilder content: () -> Content, @ViewBuilder footer: () -> Footer) {
        self.content = content()
        self.header = nil
        self.footer = footer()
    }
}

extension FormSection where Footer == EmptyView {
    init(@ViewBuilder content: () -> Content, @ViewBuilder header: () -> Header) {
        self.content = content()
        self.header = header()
        self.footer = nil
    }
}

extension FormSection where Header == EmptyView, Footer == EmptyView {
    init(@ViewBuilder content: () -> Content) {
        self.content = content()
        self.header = nil
        self.footer = nil
    }
}

extension FormSection where Header == Text, Footer == EmptyView {
    init(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) { self.init(content: content, header: { Text(title) }) }

    /// For a name that is not ours to translate.
    init(verbatim title: String, @ViewBuilder content: () -> Content) { self.init(content: content, header: { Text(verbatim: title) }) }
}

/// A short status with a symbol and text.
struct StatusBadge: View {
    let text: String
    var tone: Tone = .neutral
    var symbol: String?

    var body: some View {
        SymbolAndWords(words: text, symbol: symbol ?? tone.symbol, spacing: 6)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(tone.textColor)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background((tone == .neutral ? Color.secondary : tone.color).opacity(0.14), in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            .accessibilityElement(children: .combine)
    }
}

/// A symbol and what it stands for. At the largest text sizes the symbol is part of the first line and
/// the words go on beneath it: a column of its own took so much of the row that words were broken.
struct SymbolAndWords: View {
    let words: String
    let symbol: String
    var spacing: CGFloat = 8
    /// For words that may not be broken in a narrow place: the symbol joins them from a size earlier on.
    var joinsEarly = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize || joinsEarly && typeSize >= .xxLarge {
                (Text(Image(systemName: symbol)) + Text(verbatim: " " + words))
                    .accessibilityLabel(Text(verbatim: words))
            } else {
                // A plain stack, not a Label: a Label inside a list row moves the row separator to its text.
                HStack(alignment: .firstTextBaseline, spacing: spacing) {
                    Image(systemName: symbol).accessibilityHidden(true)
                    Text(words)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A quiet button whose words may go on to a second line, in a shape that suits more than one. A frame with
/// only a least height gives in when a layout offers it less than its words need, and they stood out over
/// its edges; the button as a whole keeps the height it needs.
struct QuietWordsButton: View {
    let words: String
    let symbol: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group {
                if let symbol {
                    SymbolAndWords(words: words, symbol: symbol, spacing: 6)
                } else {
                    Text(words).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(minHeight: 30)
        }
        .buttonStyle(Look())
        .fixedSize(horizontal: false, vertical: true)
    }

    private struct Look: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
            configuration.label
                .multilineTextAlignment(.leading)
                .foregroundStyle(.tint)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Color(.tertiarySystemFill), in: shape)
                .contentShape(shape)
                .opacity(configuration.isPressed ? 0.6 : 1)
        }
    }
}

/// The words of a button with their symbol. At the largest text sizes the symbol is there while both fit on
/// one line; where they do not, it goes before the words do: alone on a line of its own it said nothing
/// and made one step's button higher than the next one's.
struct ButtonWords: View {
    let words: String
    let symbol: String
    var spacing: CGFloat = 8
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.isAccessibilitySize {
            ViewThatFits(in: .horizontal) {
                SymbolAndWords(words: words, symbol: symbol)
                Text(words).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
        } else {
            SymbolAndWords(words: words, symbol: symbol, spacing: spacing)
        }
    }
}

/// A full-width notice at the top of a screen.
struct Banner: View {
    let text: String
    var tone: Tone = .warning
    var actionTitle: String?
    var action: (() -> Void)?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: tone.symbol)
                .foregroundStyle(tone.textColor)
                .accessibilityHidden(true)
            Text(text)
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(tone.color.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// How a wait goes on: nothing is shown for a moment, so a quick answer never flashes a spinner,
/// and after a while there are words that help.
private struct WaitStages: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var visible: Bool
    @Binding var long: Bool

    func body(content: Content) -> some View {
        content
            .opacity(visible ? 1 : 0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: visible)
            .task {
                // Longer than a page takes to slide in: most answers are there by then.
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled else { return }
                visible = true
                try? await Task.sleep(for: .seconds(7))
                guard !Task.isCancelled else { return }
                long = true
            }
    }
}

struct LoadingState: View {
    var label: String = String(localized: "Loading…")
    @State private var visible = false
    @State private var long = false

    var body: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text(label).font(.subheadline).foregroundStyle(Color.quiet)
            // Its line is there from the start, so the spinner stays where it is when words come.
            Text("Still loading. The connection may be slow.")
                .font(.subheadline)
                .multilineTextAlignment(.center)
                .opacity(long ? 1 : 0)
                .accessibilityHidden(!long)
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
        .modifier(WaitStages(visible: $visible, long: $long))
    }
}

/// The shape of a screen before its content is there: rows of the size that will arrive.
struct LoadingRows: View {
    @State private var visible = false
    @State private var long = false
    private let widths: [CGFloat] = [190, 140, 220, 160, 120, 200]

    var body: some View {
        List {
            FormSection {
                ForEach(widths, id: \.self) { width in
                    VStack(alignment: .leading, spacing: 8) {
                        RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Color.primary.opacity(0.1)).frame(width: width, height: 13)
                        RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Color.primary.opacity(0.06)).frame(width: width * 0.7, height: 10)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
            } footer: {
                Text("Still loading. The connection may be slow.")
                    .opacity(long ? 1 : 0)
                    .accessibilityHidden(!long)
            }
        }
        .scrollDisabled(true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(long ? Text("Still loading. The connection may be slow.") : Text("Loading…"))
        .modifier(WaitStages(visible: $visible, long: $long))
        // There from the start, so the page keeps its colour while the rows are still held back.
        .background(Color(.systemGroupedBackground))
    }
}

struct ErrorState: View {
    let message: String
    /// Trying again now: said on the button, which takes no second tap.
    var busy = false
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("Couldn’t load", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message).foregroundStyle(Color.quiet)
        } actions: {
            Button(action: retry) {
                Text("Try again")
                    .opacity(busy ? 0 : 1)
                    .overlay { if busy { ProgressView() } }
            }
            .buttonStyle(.borderedProminent)
            .tint(Color.actionFill)
            .controlSize(.large)
            .disabled(busy)
            .accessibilityLabel(Text(busy ? "Trying…" : "Try again"))
        }
    }
}

extension View {
    /// A row that opens a menu: what was chosen is in the quiet colour, not in the system's paler one.
    func quietChoice() -> some View { tint(Color.quiet) }
}

/// A search that found nothing.
struct NothingFound: View {
    let words: String

    var body: some View {
        ContentUnavailableView {
            Label("No results for “\(words)”", systemImage: "magnifyingglass")
        } description: {
            Text("Check the spelling or try another word.").foregroundStyle(Color.quiet)
        }
    }
}

/// The last answers of the server while one person is in one restaurant, so a page that was read
/// before opens complete. It is read again right away. Nothing here outlives the session or is written down.
@MainActor
enum KeptAnswers {
    private static var answers: [String: (value: Any, at: ContinuousClock.Instant)] = [:]
    /// Goes up when the person or the place changes: an answer asked for before that is not kept after it.
    private(set) static var turn = 0
    /// Longer ago than this, a page waits for the new answer instead of showing the old one first.
    static let lifetime: Duration = .seconds(600)

    static func last<Value>(_ name: String, now: ContinuousClock.Instant = .now) -> Value? {
        guard let kept = answers[name], now - kept.at < lifetime else { return nil }
        return kept.value as? Value
    }

    static func keep(_ value: Any, as name: String, askedIn asked: Int, at: ContinuousClock.Instant = .now) {
        guard asked == turn else { return }
        answers[name] = (value, at)
    }

    static func drop(_ name: String) { answers[name] = nil }

    static func forget() {
        answers = [:]
        turn += 1
    }
}

/// Loads one server response and keeps the last good copy while it reloads. With a name, a page opened
/// again starts from the answer it had before; `known` is what the row that was tapped already said.
@MainActor
final class Loader<Value>: ObservableObject {
    @Published private(set) var value: Value?
    /// True while the page shows only what the tapped row said, until the first answer.
    @Published private(set) var partial = false
    private let name: String?
    /// Requests are numbered, so an answer that comes late does not replace a newer one.
    private var asked = 0
    private var answered = 0

    init(_ name: String? = nil, known: Value? = nil) {
        self.name = name
        value = name.flatMap { KeptAnswers.last($0) }
        guard value == nil, let known else { return }
        value = known
        partial = true
    }

    @Published private(set) var error: String?
    @Published private(set) var denied = false
    @Published private(set) var loading = false
    /// True when the copy on screen could not be refreshed.
    @Published private(set) var stale = false
    /// True once the server has answered this page. Until then it may show an earlier answer, which is
    /// good to read and not to edit from.
    @Published private(set) var fresh = false

    /// `keep` is false for an answer the page would not open with, such as a filtered list.
    func load(keep: Bool = true, _ fetch: () async throws -> Value) async {
        asked += 1
        let mine = asked
        let turn = KeptAnswers.turn
        loading = true
        defer { if mine == asked { loading = false } }
        do {
            let answer = try await fetch()
            // A newer request was answered already: this one says how things were before it.
            guard mine > answered else { return }
            answered = mine
            value = answer
            partial = false
            if keep, let name { KeptAnswers.keep(answer, as: name, askedIn: turn) }
            error = nil
            denied = false
            stale = false
            fresh = true
        } catch is CancellationError {
            // The screen went away or a newer load replaced this one.
        } catch let apiError as APIError where apiError.status == 403 {
            guard mine > answered else { return }
            answered = mine
            if let name { KeptAnswers.drop(name) }
            value = nil
            denied = true
            error = apiError.message
        } catch {
            guard mine > answered else { return }
            self.error = error.userMessage
            stale = value != nil
        }
    }
}

/// Standard screen body: loading, failed with retry, permission denied, or content (kept visible
/// and marked when a refresh fails).
struct LoadedContent<Value, Content: View>: View {
    @ObservedObject var loader: Loader<Value>
    let retry: () async -> Void
    /// What the page has to say about its connection. Said instead of the notice that it is old.
    var notice: String?
    @ViewBuilder let content: (Value) -> Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isPresented) private var isPresented
    /// The page has finished sliding in. What arrives before that waits for it, so nothing changes on the way.
    @State private var settled = false
    /// Something was drawn while there was no content, so the content fades in instead of cutting in.
    @State private var waited = false

    private var mayChange: Bool { settled || !waited || !isPresented }
    private var retryTitle: String { loader.loading ? String(localized: "Trying…") : String(localized: "Retry") }

    private func tryAgain() {
        if !loader.loading { Task { await retry() } }
    }

    var body: some View {
        if let value = loader.value, mayChange {
            content(value)
                .modifier(ArrivesSoftly(waited: waited))
                .safeAreaInset(edge: .top, spacing: 0) {
                    if let notice {
                        above(Banner(text: notice, tone: .warning, actionTitle: loader.stale ? retryTitle : nil, action: tryAgain)
                            .accessibilityIdentifier("connection-banner"))
                    } else if loader.stale {
                        above(Banner(text: String(localized: "Showing the last loaded information. It may be out of date."), tone: .warning,
                                     actionTitle: retryTitle, action: tryAgain))
                    }
                }
                .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: notice != nil || loader.stale)
        } else if loader.denied, mayChange {
            ContentUnavailableView {
                Label("No access", systemImage: "lock.fill")
            } description: {
                Text(loader.error ?? String(localized: "Your role doesn’t include this. Ask an owner or manager."))
                    .foregroundStyle(Color.quiet)
            }
        } else if let error = loader.error, mayChange {
            ErrorState(message: error, busy: loader.loading) { Task { await retry() } }
        } else {
            // Animating the replacement also fades the large navigation title and
            // animates the incoming list's insets. Leave motion to the navigation stack.
            LoadingRows()
                .transition(.identity)
                .onAppear { waited = true }
                .task {
                    try? await Task.sleep(for: .milliseconds(400))
                    if !Task.isCancelled { settled = true }
                }
        }
    }

    private func above(_ banner: some View) -> some View {
        banner.padding(.horizontal).padding(.vertical, 6).background(.bar).transition(.move(edge: .top).combined(with: .opacity))
    }
}

extension View {
    /// Rows that come or go after an action slide into place. Never for the kitchen board, which waits for calm.
    func glides(_ rows: [String]) -> some View { modifier(Glides(rows: rows)) }
}

private struct Glides: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let rows: [String]

    func body(content: Content) -> some View { content.animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: rows) }
}

/// A sheet that follows a page going back waits until the page is gone: both at once can lose the sheet.
@MainActor
func afterTheSlide(_ show: @escaping @MainActor () -> Void) async {
    // On its own, so that nothing that ends with the page can stop it.
    await Task { @MainActor in
        try? await Task.sleep(for: .milliseconds(650))
        show()
    }.value
}

/// Content that somebody waited for fades in where it stands. Only its opacity is animated: its rows are
/// laid out before, so nothing moves.
private struct ArrivesSoftly: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let waited: Bool
    @State private var visible = false

    func body(content: Content) -> some View {
        content
            .animation(reduceMotion ? nil : .easeOut(duration: 0.18)) { $0.opacity(visible || !waited ? 1 : 0) }
            .background(Color(.systemGroupedBackground))
            .onAppear { visible = true }
    }
}

/// Runs a screen's actions: tracks what is pending and what failed.
///
/// Forms use `run`, one action at a time. A kitchen board uses `enqueue`: every tap is kept, work
/// on different tickets is sent side by side, and work on the same ticket is sent in the order it
/// was tapped, so each action carries the versions the one before it left behind.
@MainActor
final class ActionRunner: ObservableObject {
    @Published private(set) var pending: Set<String> = []
    /// Keys of one tap that is sent in several steps: all of them count as being sent until the last is.
    @Published private(set) var together: Set<String> = []
    @Published var failure: Failure?
    /// The last action that went through. Each one is its own event, so the same message twice in
    /// a row is still shown and announced twice.
    @Published private(set) var success: Success?
    private var lanes: [String: Task<Bool, Never>] = [:]

    struct Failure: Identifiable {
        let id = UUID()
        let title: String
        let message: String
        let reasons: [String]
        /// The server's own code for the refusal, when there is one.
        var code: String?
    }

    struct Success: Identifiable, Equatable {
        let id = UUID()
        let text: String
        /// As long as it takes to read, from 2.5 to 7 seconds.
        var seconds: Double { min(7, max(2.5, 1.5 + Double(text.count) * 0.06)) }
    }

    func isPending(_ key: String) -> Bool { pending.contains(key) || together.contains(key) }
    var busy: Bool { !pending.isEmpty }

    /// Confirms something that finished elsewhere, such as in a sheet that has just closed.
    func confirm(_ text: String) { success = Success(text: text) }

    func clearSuccess(_ id: UUID) {
        if success?.id == id { success = nil }
    }

    /// Keeps these actions, which belong to one tap, pending until all of them are over.
    func asOne(_ keys: [String], _ work: () async -> Void) async {
        together.formUnion(keys)
        await work()
        together.subtract(keys)
    }

    /// Returns true when the action was committed by the server.
    @discardableResult
    func run(_ key: String, success: String? = nil, _ operation: () async throws -> Void) async -> Bool {
        guard pending.isEmpty else { return false }
        pending.insert(key)
        defer { pending.remove(key) }
        return await perform(success: success, operation)
    }

    /// Queues an action behind any earlier action in the same lane (one lane per ticket). The
    /// button shows as sending from the tap until the server answers, so no tap is lost.
    @discardableResult
    func enqueue(lane: String, key: String, success: String? = nil, _ operation: @escaping @MainActor () async throws -> Void) async -> Bool {
        guard !pending.contains(key) else { return false }
        pending.insert(key)
        let earlier = lanes[lane]
        let task = Task { @MainActor () -> Bool in
            _ = await earlier?.value
            defer { pending.remove(key) }
            return await perform(success: success, operation)
        }
        lanes[lane] = task
        let committed = await task.value
        if lanes[lane] == task { lanes[lane] = nil }
        return committed
    }

    private func perform(success: String?, _ operation: () async throws -> Void) async -> Bool {
        do {
            try await operation()
            if let success { confirm(success) }
            return true
        } catch is CancellationError {
            return false
        } catch let error as APIError {
            // An ended or locked session is announced by the screen the app moves to; a wrong
            // password or PIN has the same status but must be shown here.
            if (error.isSessionEnded && !error.isWrongSecret) || error.isLocked { return false }
            let reasons: [String]
            if case let .server(_, _, _, serverReasons, _) = error { reasons = serverReasons } else { reasons = [] }
            failure = Failure(title: error.title, message: error.message, reasons: reasons, code: error.code)
            return false
        } catch let error as UnansweredWrite {
            failure = Failure(title: error.title, message: error.message, reasons: [])
            return false
        } catch {
            failure = Failure(title: String(localized: "Couldn’t do that"), message: error.userMessage, reasons: [])
            return false
        }
    }
}

extension View {
    /// Presents an action's failure, and confirms success on screen, to VoiceOver and to the hand.
    /// `felt` is off on the board, where the same action is done all day long.
    func actionFeedback(_ runner: ActionRunner, felt: Bool = true) -> some View {
        alert(runner.failure?.title ?? "", isPresented: Binding(get: { runner.failure != nil }, set: { if !$0 { runner.failure = nil } }), presenting: runner.failure) { _ in
            Button("OK", role: .cancel) {}
        } message: { failure in
            if failure.reasons.count > 1 {
                Text(failure.reasons.joined(separator: "\n"))
            } else {
                Text(failure.message)
            }
        }
        .onChange(of: runner.success) { _, success in
            guard let success else { return }
            AccessibilityNotification.Announcement(success.text).post()
        }
        .sensoryFeedback(.success, trigger: runner.success?.id) { _, now in felt && now != nil }
        .overlay(alignment: .bottom) { SuccessToast(runner: runner) }
    }

    /// Tells the system what a credential field holds so passwords can be filled and saved.
    /// Under UI tests the system's password prompts would cover the form. Leaving the type off is
    /// not enough for a new password: iOS recognises the field on its own and puts "Use Strong
    /// Password?" in place of the keyboard, which swallows what the test types. Marking it as a
    /// one-time code is the type iOS never offers a password for.
    @ViewBuilder func credentialType(_ type: UITextContentType) -> some View {
        if AppConfig.isUITesting {
            if type == .newPassword || type == .password {
                textContentType(.oneTimeCode)
            } else {
                self
            }
        } else {
            textContentType(type)
        }
    }

    /// A card surface for tickets and summary tiles.
    func card() -> some View {
        padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// A short confirmation that an action went through. It needs no tap and goes away on its own;
/// VoiceOver hears the same words as an announcement.
private struct SuccessToast: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var runner: ActionRunner

    var body: some View {
        ZStack {
            if let success = runner.success {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.statusGood)
                    Text(success.text).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(.regularMaterial, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.25), lineWidth: 1))
                .padding(.horizontal)
                .padding(.bottom, 12)
                .transition(.opacity)
                .accessibilityHidden(true)
                .accessibilityIdentifier("success-toast")
                .task(id: success.id) {
                    try? await Task.sleep(nanoseconds: UInt64(success.seconds * 1_000_000_000))
                    runner.clearSuccess(success.id)
                }
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: runner.success)
        .allowsHitTesting(false)
    }
}

/// A large action button with a visible pending state. At least 44 points tall.
struct ActionButton: View {
    let title: String
    var symbol: String?
    var role: ButtonRole?
    var prominent = true
    /// The fill of a prominent button. "Ready" is green so it never reads as another "Start".
    var fill = Color.actionFill
    var pending = false
    var disabled = false
    /// Larger words, for the one step of a dish that is read from a step away.
    var large = false
    let action: () -> Void

    var body: some View {
        Group {
            if prominent {
                button.buttonStyle(.borderedProminent).tint(role == .destructive ? .destructiveFill : fill)
            } else {
                button.buttonStyle(.bordered)
            }
        }
        .controlSize(.large)
        .disabled(disabled || pending)
    }

    @Environment(\.dynamicTypeSize) private var typeSize

    /// While it is being sent the spinner lies over the symbol, or over the words when there is no
    /// symbol. The button keeps its size, so the row it is in never changes its layout under a finger.
    /// At the largest text sizes the words have the whole width, see `ButtonWords`: a symbol in a
    /// column of its own left them so little that "Ready" was broken in two.
    private var button: some View {
        Button(role: role, action: action) {
            HStack(spacing: 8) {
                if let symbol, !typeSize.isAccessibilitySize {
                    Image(systemName: symbol).accessibilityHidden(true)
                        .opacity(pending ? 0 : 1)
                        .overlay { if pending { spinner } }
                    words
                } else {
                    words
                        .opacity(pending ? 0 : 1)
                        .overlay { if pending { spinner } }
                }
            }
            .font(large ? .title3 : nil)
            // A waiting action keeps its neutral, disabled fill. The system's default
            // disabled label all but disappears on it, especially on the Pass board.
            .foregroundColor(prominent && disabled && !pending ? .primary.opacity(0.90) : nil)
            .frame(maxWidth: .infinity, minHeight: 28)
        }
        .accessibilityValue(pending ? Text("Sending…") : Text(verbatim: ""))
    }

    private var words: some View {
        Group {
            if let symbol, typeSize.isAccessibilitySize {
                ButtonWords(words: title, symbol: symbol)
            } else {
                Text(title)
            }
        }
        .fontWeight(.semibold)
    }

    private var spinner: some View {
        ProgressView().controlSize(.small).accessibilityHidden(true)
    }
}

/// Short pieces such as badges: side by side when they fit, one under another when they do not.
struct SideBySide<Content: View>: View {
    var spacing: CGFloat = 6
    @ViewBuilder let content: () -> Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: spacing) { content() }
            VStack(alignment: .leading, spacing: spacing) { content() }
        }
    }
}

/// A name, and at the other end of its line what belongs to it. When both do not fit on one line,
/// after a long name or at a large text size, it goes under the name and neither is squeezed.
struct NameAndMore<Name: View, More: View>: View {
    @ViewBuilder let name: () -> Name
    @ViewBuilder let more: () -> More

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                name()
                Spacer(minLength: 12)
                more()
            }
            VStack(alignment: .leading, spacing: 4) {
                name()
                more()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A row that opens a sheet for whoever may, and is the same row to read for everybody else. A
/// disabled row is faint all over, which makes it hard to read without saying why.
/// Inside it, quiet text takes `Color.quiet`: `.secondary` would be a paler accent colour.
struct RowButton<Row: View>: View {
    let allowed: Bool
    let action: () -> Void
    @ViewBuilder let label: () -> Row

    var body: some View {
        if allowed { Button(action: action, label: label) } else { label() }
    }
}

/// What can be done with a row, where it can be seen: a swipe alone is found by nobody.
struct RowMenu<Items: View>: View {
    let label: String
    let identifier: String
    @ViewBuilder let items: () -> Items

    var body: some View {
        Menu(content: items) {
            Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(Text(label))
        .accessibilityIdentifier(identifier)
    }
}

/// A row that opens a screen for whoever may see it, and is the same row to read for everybody else.
struct RowLink<Destination: View, Row: View>: View {
    let allowed: Bool
    @ViewBuilder let destination: () -> Destination
    @ViewBuilder let label: () -> Row

    var body: some View {
        if allowed { NavigationLink(destination: destination, label: label) } else { label() }
    }
}

/// A label and value on one row that stacks vertically at large text sizes.
struct ValueRow: View {
    let label: String
    let value: String
    var tone: Tone = .neutral
    /// What VoiceOver reads, when the value has marks that are only for the screen.
    var spoken: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).foregroundStyle(Color.quiet)
                    valueText
                }
            } else {
                HStack(alignment: .firstTextBaseline) {
                    Text(label)
                    Spacer(minLength: 12)
                    valueText.multilineTextAlignment(.trailing)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var valueText: some View {
        Text(value)
            .foregroundStyle(tone == .neutral ? Color.quiet : tone.textColor)
            .monospacedDigit()
            .accessibilityLabel(Text(verbatim: spoken ?? value))
    }
}

/// Names the restaurant's time zone where times are read, for somebody whose own clock shows another
/// time. For everybody else it is not there.
struct ZoneNote: View {
    let timeZone: TimeZone

    var body: some View {
        if let note = Format.zoneNote(timeZone) {
            Text(note)
                .font(.footnote)
                // The color itself: the style would dim what the header of a section dims already.
                .foregroundStyle(Color.quiet)
                .textCase(nil)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("zone-note")
        }
    }
}

/// On hand, reserved and available, always shown as three separate numbers.
struct StockFigures: View {
    let onHand: String
    let reserved: String
    let available: String
    let unit: String

    var body: some View {
        // Side by side while the numbers fit on their line: a number is never broken in the middle.
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 12) { figures }
            VStack(alignment: .leading, spacing: 8) { figures }
        }
    }

    @ViewBuilder private var figures: some View {
        figure(String(localized: "On hand"), onHand, id: "stock-on-hand")
        figure(String(localized: "Reserved"), reserved, id: "stock-reserved")
        figure(String(localized: "Available"), available, id: "stock-available")
    }

    private func figure(_ label: String, _ value: String, id: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption).foregroundStyle(Color.quiet)
            Text(Quantity.display(value, unit: unit))
                .font(.title3.weight(.semibold))
                .monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id)
    }
}

/// The restaurant's target time for a ticket, in minutes, for the screens under a kitchen board.
private struct TicketTargetMinutesKey: EnvironmentKey {
    static let defaultValue = KitchenWork.defaultTargetMinutes
}

private struct ServerClockOffsetKey: EnvironmentKey {
    static let defaultValue: TimeInterval = 0
}

extension EnvironmentValues {
    var ticketTargetMinutes: Int {
        get { self[TicketTargetMinutesKey.self] }
        set { self[TicketTargetMinutesKey.self] = newValue }
    }

    /// How far the server's clock is ahead of this device's. A tablet on a kitchen wall can be minutes
    /// off, and how long a ticket has waited must not depend on that.
    var serverClockOffset: TimeInterval {
        get { self[ServerClockOffsetKey.self] }
        set { self[ServerClockOffsetKey.self] = newValue }
    }
}

/// Gives the screens under it the live store and the server's clock as that last measured it.
struct FollowsLive: ViewModifier {
    @ObservedObject var live: LiveStore

    func body(content: Content) -> some View {
        content
            .environmentObject(live)
            .environment(\.serverClockOffset, live.serverClockOffset)
    }
}

/// A button that has just taken the place of another takes no tap for a moment. It looks the same.
/// VoiceOver and Switch Control act on what they name, not on a place, so for them nothing waits.
/// Meanwhile it is not in the accessibility tree, so a UI test finds it when it can be tapped.
private struct HeldButton: ViewModifier {
    let held: Bool
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilitySwitchControlEnabled) private var switchControl

    func body(content: Content) -> some View {
        let waits = held && !voiceOver && !switchControl
        content
            .allowsHitTesting(!waits)
            .accessibilityHidden(waits)
    }
}

/// Follows what stands on a ticket, and lets go of its buttons when their moment is over.
private struct FollowsButtons: ViewModifier {
    @Binding var fresh: FreshButtons
    let layout: FreshButtons.Layout

    func body(content: Content) -> some View {
        content
            .onChange(of: layout, initial: true) { _, now in fresh.note(now, at: Date()) }
            .task(id: fresh.nextEnd) {
                guard let end = fresh.nextEnd else { return }
                do { try await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow))) } catch { return }
                // Just past it, so that no rounding leaves it held.
                fresh.release(at: max(Date(), end))
            }
    }
}

extension View {
    /// See `FreshButtons`.
    func held(_ held: Bool) -> some View { modifier(HeldButton(held: held)) }
    func follows(_ layout: FreshButtons.Layout, with fresh: Binding<FreshButtons>) -> some View { modifier(FollowsButtons(fresh: fresh, layout: layout)) }
}

/// Elapsed time that keeps counting without an animation, by the server's clock.
struct ElapsedLabel: View {
    let since: Date
    /// Off where the row already has its own clock symbol.
    var showsIcon = true
    /// Says the time belongs to the oldest ticket of a group, not to one ticket.
    var oldest = false
    /// On a kitchen ticket the time stands out as the wait grows: once it passes the restaurant's
    /// target time, and again at twice that. The change is in weight, symbol and words as well
    /// as colour.
    var escalates = false
    /// Larger, for a ticket that is read from a step away.
    var large = false
    @Environment(\.ticketTargetMinutes) private var target
    @Environment(\.serverClockOffset) private var offset

    static func tone(minutes: Int, target: Int = KitchenWork.defaultTargetMinutes) -> Tone {
        switch KitchenWork.wait(minutes: minutes, target: target) {
        case .veryLate: return .critical
        case .late: return .warning
        case .onTime: return .neutral
        }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { context in
            let elapsed = Format.elapsed(since: since, now: context.date.addingTimeInterval(offset))
            let text = oldest ? String(localized: "Oldest ticket · \(elapsed)") : elapsed
            let tone = escalates ? Self.tone(minutes: KitchenWork.minutesWaited(since: since, deviceNow: context.date, offset: offset), target: target) : .neutral
            Group {
                if showsIcon {
                    Label(text, systemImage: tone == .critical ? "exclamationmark.circle.fill" : "clock")
                } else {
                    Text(text)
                }
            }
            .font((large ? Font.headline : .subheadline).weight(tone != .neutral || large ? .semibold : .regular))
            .monospacedDigit()
            .foregroundStyle(tone == .neutral ? Color.quiet : tone.textColor)
            .accessibilityLabel(Text(label(elapsed, tone)))
        }
    }

    private func label(_ elapsed: String, _ tone: Tone) -> String {
        // The spoken words contain the words on screen, so what is heard matches what is seen.
        let base = oldest ? String(localized: "Oldest ticket · \(elapsed), waiting") : String(localized: "Waiting \(elapsed)")
        switch tone {
        case .critical: return base + ", " + String(localized: "a long wait")
        case .warning: return base + ", " + String(localized: "getting long")
        default: return base
        }
    }
}

/// A sheet form with Cancel and a confirming action, used for every reasoned change. It closes
/// only by Cancel or by confirming, so a stray swipe never throws away what was typed.
struct FormSheet<Content: View>: View {
    let title: String
    let confirmTitle: String
    var confirmDisabled = false
    /// For a form that is typed into and also has menus or unit buttons. On an iPad a small sheet
    /// moves when the keyboard comes or goes, away from under the finger, and the tap is lost; a
    /// full-height one stays where it is.
    var staysPut = false
    @ObservedObject var runner: ActionRunner
    let confirm: () async -> Bool
    @ViewBuilder let content: () -> Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            // A toolbar has no guaranteed title width between translated actions. A form header
            // can wrap at the current text size and scroll away when the keyboard appears.
            Form {
                Text(title)
                    .font(.title2.bold())
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("sheet-title")
                    .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
                    .listRowBackground(Color.clear)
                content()
            }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        // Not while the answer is on its way: it could no longer be shown.
                        Button("Cancel") { dismiss() }
                            .disabled(runner.busy)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if runner.busy {
                            ProgressView()
                        } else {
                            Button(confirmTitle) {
                                Task { if await confirm() { dismiss() } }
                            }
                            .disabled(confirmDisabled)
                            .accessibilityIdentifier("sheet-confirm")
                        }
                    }
                }
                .actionFeedback(runner)
                .interactiveDismissDisabled()
        }
        .fullHeight(staysPut)
    }
}

extension View {
    /// Read out as these words alone. On its own, the symbol of a Label is an element too, with a
    /// name such as "person.fill".
    func spoken(as words: String) -> some View {
        accessibilityElement(children: .ignore).accessibilityLabel(Text(verbatim: words))
    }
}

/// A row of a form that opens more rows under it: what few people need, one tap away.
struct FoldingRow<Content: View>: View {
    let title: String
    let id: String
    @Binding var open: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        Button { withAnimation { open.toggle() } } label: {
            HStack {
                Text(title).foregroundStyle(Color.primary).multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                Image(systemName: open ? "chevron.up" : "chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.quiet)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .accessibilityValue(open ? Text("Expanded") : Text("Collapsed"))
        .accessibilityIdentifier(id)
        if open { content() }
    }
}

extension View {
    /// For a sheet that is typed into: see `FormSheet.staysPut`.
    @ViewBuilder func fullHeight(_ wanted: Bool) -> some View {
        if wanted { presentationSizing(.page) } else { self }
    }
}

/// The units an amount can be in, side by side: one tap, with the keyboard still open. (A menu
/// would close the keyboard first, and on an iPad the tap that opens it would be lost.)
struct UnitButtons: View {
    var label: String?
    let units: [String]
    @Binding var unit: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let label { Text(label).font(.subheadline).foregroundStyle(Color.quiet) }
            WrappingRow(spacing: 6) {
                ForEach(units, id: \.self) { option in
                    let chosen = option == unit
                    Button { unit = option } label: {
                        Text(Quantity.unitLabel(option))
                            .font(.body.weight(chosen ? .semibold : .regular))
                            .foregroundStyle(chosen ? Color.white : Color.primary)
                            .padding(.horizontal, 10)
                            .frame(minWidth: 44, minHeight: 44)
                            .background(chosen ? Color.actionFill : Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                    .accessibilityIdentifier("unit-\(option)")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(label ?? String(localized: "Unit")))
    }
}

/// Lays its views out in a row and starts another row when the next one does not fit.
struct WrappingRow: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        places(in: proposal.width ?? .infinity, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, place) in zip(subviews, places(in: bounds.width, subviews).frames) {
            subview.place(at: CGPoint(x: bounds.minX + place.minX, y: bounds.minY + place.minY), proposal: ProposedViewSize(place.size))
        }
    }

    private func places(in width: CGFloat, _ subviews: Subviews) -> (frames: [CGRect], size: CGSize) {
        var frames: [CGRect] = []
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            var size = subview.sizeThatFits(.unspecified)
            if size.width > width { size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if x > 0, x + size.width > width + 0.5 {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            widest = max(widest, x + size.width)
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        return (frames, CGSize(width: widest, height: y + rowHeight))
    }
}

/// The reason for a change. The server requires at least three characters and keeps the reason
/// with the history. Common reasons are one tap; anything else can still be typed.
struct ReasonField: View {
    @Binding var text: String
    var suggestions: [String] = []
    var prompt = String(localized: "Reason")

    static func valid(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).count >= 3 }
    static func clean(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        if !suggestions.isEmpty {
            // All of them are in sight: none waits beyond an edge for somebody to find it.
            WrappingRow(spacing: 8) {
                ForEach(suggestions, id: \.self) { suggestion in
                    let chosen = text == suggestion
                    Button {
                        text = suggestion
                    } label: {
                        Label(suggestion, systemImage: chosen ? "checkmark" : "plus")
                            .labelStyle(.titleAndIcon)
                            .frame(minHeight: 30)
                    }
                    .buttonStyle(.bordered)
                    .tint(chosen ? Color.actionFill : nil)
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                    .accessibilityIdentifier("reason-choice-\(suggestion)")
                }
            }
            .padding(.vertical, 2)
            .accessibilityElement(children: .contain)
        }
        TextField(prompt, text: $text, axis: .vertical)
            .lineLimit(2 ... 4)
            .accessibilityIdentifier("reason-field")
    }
}

/// Asks for a reason before a change that needs one, and only allows confirming once the reason
/// is long enough for the server to accept, so nothing is typed and then refused.
struct ReasonSheet: View {
    @StateObject private var runner = ActionRunner()
    let title: String
    let message: String
    let confirmTitle: String
    var suggestions: [String] = []
    let submit: (String) async throws -> Void
    var done: () -> Void = {}
    @State private var reason = ""

    var body: some View {
        FormSheet(title: title, confirmTitle: confirmTitle, confirmDisabled: !ReasonField.valid(reason), runner: runner, confirm: confirm) {
            FormSection { Text(message) }
            FormSection {
                ReasonField(text: $reason, suggestions: suggestions)
            } footer: {
                Text("At least three characters.")
            }
        }
    }

    private func confirm() async -> Bool {
        let text = ReasonField.clean(reason)
        let ok = await runner.run("reasoned") { try await submit(text) }
        if ok { done() }
        return ok
    }
}

/// Shows a one-time code (pairing, invitation) that the server will not show again.
struct OneTimeCodeView: View {
    let title: String
    let explanation: String
    let code: String
    var done = String(localized: "Done")
    /// Runs when the person says that they have the code.
    var onDone: () -> Void = {}
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    Text(explanation)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(Color.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                    CodeCard(code: code)
                    Text("You can’t see this code again after you close it.")
                        .font(.footnote)
                        .foregroundStyle(Color.quiet)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    ShareLink(item: code) {
                        Label("Share code", systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity, minHeight: 28)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .accessibilityIdentifier("code-share")
                }
                .padding()
            }
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(done) {
                        onDone()
                        dismiss()
                    }
                    .accessibilityIdentifier("code-done")
                }
            }
        }
        // The code cannot be shown again, so only this button closes it.
        .interactiveDismissDisabled()
    }
}

/// A code to copy by hand: large, on one line where it fits, and read out letter by letter.
struct CodeCard: View {
    let code: String

    /// A code of four groups that does not fit on one line breaks in the middle.
    private var folded: String {
        let groups = code.split(separator: "-")
        guard groups.count == 4 else { return code }
        return "\(groups[0])-\(groups[1])-\n\(groups[2])-\(groups[3])"
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            Text(verbatim: code).lineLimit(1)
            Text(verbatim: folded).lineLimit(2)
            // At accessibility sizes keep each group intact without shrinking the whole code.
            Text(verbatim: code.replacingOccurrences(of: "-", with: "-\n"))
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.system(.largeTitle, design: .monospaced).weight(.semibold))
        .multilineTextAlignment(.center)
        .textSelection(.enabled)
        .padding()
        .frame(maxWidth: .infinity)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isStaticText)
        .accessibilityLabel(Text("Code \(code.map(String.init).joined(separator: " "))"))
        .accessibilityIdentifier("one-time-code")
    }
}

struct IdentifiedText: Identifiable {
    let id = UUID()
    let text: String
}

struct SharedFile: Identifiable {
    let id = UUID()
    let url: URL
}

/// Under a save button: whether what is on the form is saved. It stands in the section's footer, so it
/// has its own space, no line between it and the button, and nothing moves when it comes and goes.
struct SaveNote: View {
    let text: String
    var symbol = "checkmark.circle.fill"
    var done = true
    let identifier: String

    var body: some View {
        Label(text, systemImage: symbol)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(done ? Color.statusGood : Color.quiet)
            .frame(maxWidth: .infinity)
            .padding(.top, 8)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(identifier)
    }
}

/// A tap beside the fields puts the keyboard away. It only listens: the link or button under the finger
/// gets the same tap, which a SwiftUI tap gesture on a form keeps from the form's own links.
struct TapBesideFields: UIGestureRecognizerRepresentable {
    let active: Bool
    let action: () -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            var view = touch.view
            while let here = view {
                if here is UITextField { return false }
                view = here.superview
            }
            return true
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UITapGestureRecognizer {
        let recognizer = UITapGestureRecognizer()
        recognizer.cancelsTouchesInView = false
        recognizer.delaysTouchesEnded = false
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UITapGestureRecognizer, context: Context) { recognizer.isEnabled = active }

    func handleUIGestureRecognizerAction(_ recognizer: UITapGestureRecognizer, context: Context) {
        if recognizer.state == .ended { action() }
    }
}
