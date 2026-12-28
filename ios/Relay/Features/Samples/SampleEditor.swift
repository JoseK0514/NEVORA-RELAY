#if RELAY_SAMPLES || DEBUG
import SwiftUI

struct SampleEditor: View {
    enum Kind: Hashable, Identifiable {
        case ingredient, restock(Int), dish, order
        var id: Self { self }

        var title: String {
            switch self {
            case .ingredient: practice("Add ingredient")
            case .restock: practice("Add stock")
            case .dish: practice("Add dish")
            case .order: practice("Send an order")
            }
        }
    }

    let kind: Kind
    @Binding var kitchen: SampleKitchen
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var quantity = 1
    @State private var ingredients: Set<Int> = []
    @State private var problem = false

    var body: some View {
        NavigationStack {
            Form {
                if kind == .order {
                    FormSection {
                        ForEach(kitchen.menu) { item in
                            Button {
                                if kitchen.send(item.id) { dismiss() }
                            } label: {
                                Label(item.name, systemImage: "plus.circle.fill").frame(minHeight: 44)
                            }
                            .accessibilityIdentifier("sample-send-\(item.id)")
                        }
                    } footer: {
                        Text(practice("Tap a dish to send one order to the kitchen."))
                    }
                } else {
                    FormSection {
                        if case let .restock(index) = kind {
                            Text(kitchen.stock[index].name).font(.headline)
                                .fixedSize(horizontal: false, vertical: true).frame(minHeight: 44)
                        } else {
                            TextField(practice("Name"), text: $name)
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("sample-name")
                                .onChange(of: name) { problem = false }
                        }
                        if kind != .dish {
                            Stepper(value: $quantity, in: 1...999) {
                                LabeledContent(practice("Quantity"), value: quantity.formatted())
                            }
                            .frame(minHeight: 44)
                        }
                    } footer: {
                        if problem {
                            Text(practice("Use a different name, up to 50 characters.")).foregroundStyle(Color.statusCritical)
                        }
                    }
                    if kind == .dish {
                        FormSection(verbatim: practice("Choose ingredients")) {
                            ForEach(kitchen.stock) { item in
                                Toggle(item.name, isOn: Binding(get: {
                                    ingredients.contains(item.id)
                                }, set: { included in
                                    if included { ingredients.insert(item.id) } else { ingredients.remove(item.id) }
                                }))
                                .accessibilityIdentifier("sample-use-\(item.id)")
                            }
                        }
                    }
                    FormSection {
                        ActionButton(title: kind.title, disabled: cannotSave, action: save)
                            .formButton().accessibilityIdentifier("sample-save")
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }

    private var cannotSave: Bool {
        if case .restock = kind { return false }
        return name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (kind == .dish && ingredients.isEmpty)
    }

    private func save() {
        let added: Bool
        switch kind {
        case .ingredient: added = kitchen.addIngredient(name, count: quantity)
        case let .restock(index): added = kitchen.restock(index, by: quantity)
        case .dish: added = kitchen.addDish(name, ingredients: ingredients)
        case .order: return
        }
        if added { dismiss() } else { problem = true }
    }
}
#endif
