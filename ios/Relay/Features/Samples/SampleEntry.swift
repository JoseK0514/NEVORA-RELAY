#if RELAY_SAMPLES || DEBUG
import SwiftUI

/// The sign-in form shows the selected kitchen, but stores no sample email, password or token.
struct SampleSignIn {
    var choosing = false
    var manual = false
    var selection: SampleAccount?
    var active: SampleAccount?
    var usesPicker: Bool { SampleAccount.enabled && !manual }

    mutating func choose(_ account: SampleAccount?) {
        selection = account
        manual = account == nil
        choosing = false
    }

    mutating func submit() {
        if let selection { active = selection } else { choosing = true }
    }
}

struct SampleFields: View {
    @Binding var sample: SampleSignIn

    var body: some View {
        Button { sample.choosing = true } label: {
            HStack(spacing: 10) {
                Text(sample.selection?.title ?? SampleAccount.pickerTitle)
                    .foregroundStyle(sample.selection == nil ? Color.quiet : Color.primary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .foregroundStyle(Color.accentColor).accessibilityHidden(true)
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Email"))
        .accessibilityValue(Text(sample.selection?.title ?? SampleAccount.pickerTitle))
        .accessibilityHint(Text(practice("Opens the list of kitchens and email sign-in.")))
        .accessibilityIdentifier("sample-picker")

        Button { sample.choosing = true } label: {
            Group {
                if sample.selection == nil {
                    Text("Password").foregroundStyle(Color.quiet)
                } else {
                    Text(verbatim: "••••••••")
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Password"))
        .accessibilityValue(Text(sample.selection == nil ? SampleAccount.pickerTitle : practice("No password needed")))
        .accessibilityIdentifier(sample.selection == nil ? "sample-password" : "sample-filled")
    }
}

private extension SampleAccount {
    var icon: String {
        switch self {
        case .empty: "storefront"
        case .orders: "fork.knife"
        }
    }
}

struct SamplePicker: View {
    let selected: SampleAccount?
    let choose: (SampleAccount?) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var rowGap: CGFloat = 5

    var body: some View {
        NavigationStack {
            List {
                FormSection {
                    ForEach(SampleAccount.allCases) { account in
                        Button {
                            dismiss()
                            choose(account)
                        } label: {
                            HStack(spacing: 16) {
                                Image(systemName: account.icon).symbolVariant(.fill).font(.title2)
                                    .foregroundStyle(Color.accentColor).frame(width: 32)
                                    .accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: rowGap) {
                                    Text(account.title).font(.headline)
                                    Text(account.detail).font(.subheadline).foregroundStyle(Color.quiet)
                                }
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                if selected == account {
                                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.accentColor)
                                        .accessibilityHidden(true)
                                }
                            }
                            .multilineTextAlignment(.leading).padding(.vertical, 10)
                            .frame(minHeight: 54).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(account.title))
                        .accessibilityValue(Text(account.detail))
                        .accessibilityAddTraits(selected == account ? .isSelected : [])
                        .accessibilityIdentifier("sample-\(account.rawValue)")
                    }
                }
                FormSection {
                    Button {
                        dismiss()
                        choose(nil)
                    } label: {
                        Label(practice("Use my email and password"), systemImage: "person.badge.key")
                            .frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("sample-email")
                }
            }
            .navigationTitle(SampleAccount.pickerTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.accessibilityIdentifier("sample-cancel")
                }
            }
        }
        .presentationDetents(reduceMotion || typeSize >= .xxLarge ? [.large] : [.height(424), .large])
        .presentationDragIndicator(.visible)
    }
}
#endif
