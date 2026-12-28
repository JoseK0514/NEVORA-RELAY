import SwiftUI

/// Large keys for a PIN, so a tablet on the wall never opens its keyboard. A hardware keyboard types
/// too. What is typed shows as dots, and nothing on screen or read aloud says which digits they are.
struct PinPad: View {
    @Binding var pin: PinDraft
    /// The PIN is on its way: keys do nothing, and look the same, so a quick answer never flashes.
    var paused = false

    private let rows: [[Character]] = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"]]

    var body: some View {
        VStack(spacing: 10) {
            ForEach(rows, id: \.self) { row in
                HStack(spacing: 10) {
                    ForEach(row, id: \.self) { key($0) }
                }
            }
            HStack(spacing: 10) {
                Button { if !paused { pin.clear() } } label: {
                    Text("Clear").font(.headline).lineLimit(1).minimumScaleFactor(0.4)
                }
                .buttonStyle(PinKeyStyle(quiet: true))
                .disabled(pin.isEmpty)
                .accessibilityIdentifier("pin-clear")
                key("0")
                Button { if !paused { pin.deleteLast() } } label: {
                    Image(systemName: "delete.left").font(.title2)
                }
                .buttonStyle(PinKeyStyle(quiet: true))
                .keyboardShortcut(.delete, modifiers: [])
                .disabled(pin.isEmpty)
                .accessibilityLabel(Text("Delete the last digit"))
                .accessibilityIdentifier("pin-delete")
            }
        }
        // The digits are large to begin with. Past this size three of them no longer fit side by side.
        .dynamicTypeSize(...DynamicTypeSize.accessibility3)
        .accessibilityElement(children: .contain)
    }

    private func key(_ digit: Character) -> some View {
        Button {
            guard !paused, pin.add(digit) else { return }
            // VoiceOver has just said the key; this says that it was taken, without the digit.
            AccessibilityNotification.Announcement(PinDots.spoken(pin.count)).post()
        } label: {
            Text(verbatim: String(digit)).font(.title.weight(.medium)).monospacedDigit()
        }
        .buttonStyle(PinKeyStyle())
        .keyboardShortcut(KeyEquivalent(digit), modifiers: [])
        .accessibilityLabel(Text("Digit \(String(digit))"))
        .accessibilityInputLabels([Text(verbatim: String(digit))])
        .accessibilityIdentifier("pin-key-\(digit)")
    }
}

private struct PinKeyStyle: ButtonStyle {
    /// Clear and delete stand back behind the digits.
    var quiet = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(Color.primary)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, minHeight: 60)
            .background(quiet ? Color.clear : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Color.primary.opacity(configuration.isPressed ? 0.14 : 0))
            }
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .opacity(isEnabled ? 1 : 0.4)
    }
}

/// One dot for each digit typed, in at least four places.
struct PinDots: View {
    let pin: PinDraft
    var refused = false
    let identifier: String
    @ScaledMetric(relativeTo: .title2) private var size: CGFloat = 16

    static func spoken(_ count: Int) -> String {
        switch count {
        case 0: return String(localized: "Empty")
        case 1: return String(localized: "1 digit entered")
        default: return String(localized: "\(count) digits entered")
        }
    }

    var body: some View {
        let dot = min(size, 24)
        HStack(spacing: dot * 0.75) {
            ForEach(0 ..< pin.places, id: \.self) { index in
                Circle()
                    .fill(index < pin.count ? Color.primary : Color.clear)
                    .overlay(Circle().strokeBorder(refused ? Color.statusCritical : Color.secondary, lineWidth: index < pin.count ? 0 : 2))
                    .frame(width: dot, height: dot)
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("PIN"))
        .accessibilityValue(Text(Self.spoken(pin.count)))
        .accessibilityIdentifier(identifier)
    }
}

/// Why a PIN was refused. The line has its room before it is needed, so the keys stay under the fingers.
struct PinRefusalLine: View {
    let text: String?
    let identifier: String

    var body: some View {
        ZStack(alignment: .top) {
            Text(verbatim: "A\nA").hidden().accessibilityHidden(true)
            if let text {
                Text(text)
                    .foregroundStyle(Color.statusCritical)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(identifier)
            }
        }
        .font(.subheadline.weight(.semibold))
        .frame(maxWidth: .infinity)
    }
}

/// One person in a list of who may enter their PIN.
struct PersonButton: View {
    let person: DeviceContext.Staff
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(person.displayName).font(.headline).foregroundStyle(.primary)
                    Text(Format.role(person.role)).font(.subheadline).foregroundStyle(Color.quiet)
                }
                Spacer()
                Image(systemName: "chevron.right").foregroundStyle(.tertiary).accessibilityHidden(true)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("staff-\(person.displayName)")
    }
}

/// One person's PIN: on the lock screen, and over a board that was left alone.
struct PinEntry: View {
    @EnvironmentObject private var model: AppModel
    let person: DeviceContext.Staff
    /// The PIN is on its way to the server.
    @Binding var busy: Bool
    let chooseOther: () -> Void
    var unlocked: () -> Void = {}
    @State private var pin = PinDraft()
    @State private var refusal: PinRefusal?
    @State private var now = Date()

    var body: some View {
        // The whole of it where it fits: one under another, or side by side on a phone held sideways.
        // Otherwise it scrolls, and Unlock stays in reach.
        ViewThatFits(in: [.horizontal, .vertical]) {
            VStack(spacing: 14) {
                heading
                keys
                unlockButton
                otherButton
            }
            .frame(idealWidth: 280, maxWidth: 360)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            HStack(spacing: 32) {
                VStack(spacing: 14) {
                    heading
                    unlockButton
                    otherButton
                }
                .frame(idealWidth: 250, maxWidth: 320)
                keys.frame(idealWidth: 250, maxWidth: 320)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            VStack(spacing: 0) {
                ScrollView {
                    VStack(spacing: 14) {
                        heading
                        keys
                        otherButton
                    }
                    .frame(maxWidth: 360)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity)
                }
                unlockButton
                    .frame(maxWidth: 360)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity)
                    .background(.bar)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemGroupedBackground))
        .onChange(of: pin) { _, typed in
            // The next try has begun. A wait stays until it is over.
            if !typed.isEmpty, case .said? = refusal { refusal = nil }
        }
        .task(id: refusal) {
            now = Date()
            while let refusal, refusal.secondsLeft(now: now) > 0 {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                now = Date()
            }
        }
    }

    @ViewBuilder private var heading: some View {
        VStack(spacing: 2) {
            Text("Enter PIN for \(person.displayName)")
                .font(.title3.weight(.semibold))
            // Two people here have this name: the role says which one it is.
            if model.deviceContext?.sharesName(person) == true {
                Text(Format.role(person.role)).font(.subheadline).foregroundStyle(Color.quiet)
            }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("unlock-person")
        PinDots(pin: pin, refused: refusal != nil, identifier: "unlock-pin")
        PinRefusalLine(text: refusal?.words(now: now), identifier: "unlock-error")
    }

    private var keys: some View { PinPad(pin: $pin, paused: busy) }

    private var unlockButton: some View {
        ActionButton(title: String(localized: "Unlock"), symbol: "lock.open.fill", pending: busy,
                     disabled: !pin.canSend || (refusal?.secondsLeft(now: now) ?? 0) > 0) {
            Task { await unlock() }
        }
        .keyboardShortcut(.defaultAction)
        .accessibilityIdentifier("unlock-submit")
    }

    private var otherButton: some View {
        Button("Choose someone else", action: chooseOther)
            .frame(minHeight: 44)
            .disabled(busy)
            .accessibilityIdentifier("unlock-other")
    }

    private func unlock() async {
        guard pin.canSend, !busy else { return }
        busy = true
        refusal = nil
        do {
            try await model.unlock(membershipId: person.membershipId, pin: pin.digits)
            pin.clear()
            unlocked()
        } catch is CancellationError {
            // The screen went away.
        } catch {
            let said = PinRefusal(error, now: Date())
            refusal = said
            // What was typed was refused. Without a connection it was not, and can be sent again.
            if (error as? APIError)?.isUnreachable != true { pin.clear() }
            AccessibilityNotification.Announcement(said.words(now: Date())).post()
        }
        busy = false
    }
}

// MARK: - Over the board

/// Asks for a PIN over a kitchen screen that was left alone. Whoever tapped waits here for the answer.
@MainActor
final class PinGate: ObservableObject {
    @Published var isAsking = false
    private var accepted = false
    private var waiting: [CheckedContinuation<Bool, Never>] = []

    /// Answers true once somebody has entered their PIN and the board is in front again, and false
    /// when the PIN was closed: then nothing was sent and nothing changes.
    func ask() async -> Bool {
        await withCheckedContinuation { answer in
            waiting.append(answer)
            // Others who tapped meanwhile get the same answer.
            guard waiting.count == 1 else { return }
            accepted = false
            isAsking = true
        }
    }

    /// Does something the server may ask a PIN for first, and does it again once there is one.
    func carry(_ act: () async throws -> Void) async throws {
        while true {
            do {
                return try await act()
            } catch let error as APIError where error.needsPin {
                guard await ask() else { throw CancellationError() }
            }
        }
    }

    func accept() {
        accepted = true
        isAsking = false
    }

    /// The PIN has left the screen.
    func closed() {
        let answer = accepted
        let everyone = waiting
        accepted = false
        waiting = []
        for one in everyone { one.resume(returning: answer) }
    }

    /// The board itself went away: nobody is left to answer.
    func giveUp() {
        accepted = false
        isAsking = false
        closed()
    }
}

extension View {
    /// Shows the PIN over this view when its gate asks for one.
    func pinGate(_ gate: PinGate) -> some View { modifier(PinOverBoard(gate: gate)) }
}

private struct PinOverBoard: ViewModifier {
    @ObservedObject var gate: PinGate

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $gate.isAsking, onDismiss: { gate.closed() }) { PinSheet(gate: gate) }
            .onDisappear { gate.giveUp() }
    }
}

private struct PinSheet: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject var gate: PinGate
    @State private var person: DeviceContext.Staff?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Group {
                if let context = model.deviceContext {
                    List {
                        FormSection {
                            if context.staff.isEmpty {
                                Text("Nobody with a PIN can use this screen yet. Owner: set yours on your own phone, under Setup, then My account. Staff choose theirs when they accept the invitation.")
                                    .foregroundStyle(Color.quiet)
                            }
                            ForEach(context.staff) { one in PersonButton(person: one) { person = one } }
                        } header: {
                            Text("Who’s working?")
                        } footer: {
                            Text("Relay sends what you tapped after your PIN.")
                        }
                    }
                } else if let error {
                    ErrorState(message: error) { Task { await load() } }
                } else {
                    LoadingState()
                }
            }
            .navigationTitle("Enter your PIN")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { cancel(.cancellationAction) }
            .navigationDestination(item: $person) { person in
                PinEntry(person: person, busy: $busy, chooseOther: { self.person = nil }, unlocked: { gate.accept() })
                    .navigationTitle("Enter your PIN")
                    .navigationBarTitleDisplayMode(.inline)
                    .navigationBarBackButtonHidden(busy)
                    .toolbar { cancel(.topBarTrailing) }
            }
        }
        .interactiveDismissDisabled(busy)
        // The list may have changed since the screen was last unlocked.
        .task { await load() }
    }

    private func cancel(_ place: ToolbarItemPlacement) -> some ToolbarContent {
        ToolbarItem(placement: place) {
            // Not while the answer is on its way: the board may already belong to the next person.
            Button("Cancel") { gate.isAsking = false }
                .disabled(busy)
                .accessibilityIdentifier("pin-cancel")
        }
    }

    private func load() async {
        error = nil
        do {
            try await model.loadStaff()
        } catch is CancellationError {
            // Closed again.
        } catch {
            self.error = error.userMessage
        }
    }
}
