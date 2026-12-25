import SwiftUI

/// The Relay logo, drawn to the same proportions as the app icon: two tickets and a short amber
/// one on teal. Decorative wherever the word "Relay" is already on screen.
struct RelayMark: View {
    var size: CGFloat = 64

    private static let teal = Color(red: 24 / 255, green: 74 / 255, blue: 84 / 255)
    private static let amber = Color(red: 255 / 255, green: 196 / 255, blue: 87 / 255)

    var body: some View {
        // Measurements are the icon's own, on its 1024-point grid.
        let unit = size / 1024
        ZStack(alignment: .topLeading) {
            Self.teal
            bar(width: 561, y: 300, color: .white, unit: unit)
            bar(width: 561, y: 452, color: .white, unit: unit)
            bar(width: 329, y: 604, color: Self.amber, unit: unit)
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.2237, style: .continuous))
        .accessibilityHidden(true)
    }

    private func bar(width: CGFloat, y: CGFloat, color: Color, unit: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 38 * unit)
            .fill(color)
            .frame(width: width * unit, height: 121 * unit)
            .offset(x: 232 * unit, y: y * unit)
    }
}
