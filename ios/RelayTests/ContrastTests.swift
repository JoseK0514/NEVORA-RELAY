import SwiftUI
import UIKit
import XCTest
@testable import Relay

/// Every colour pairing the app defines for words must be readable: at least 4.5:1 (WCAG AA) in
/// light and in dark appearance, on a list row, on the page behind it and on the tinted badge
/// fill. System text colours are Apple's to keep; this covers the colours chosen here.
final class ContrastTests: XCTestCase {
    private let appearances: [(String, UITraitCollection)] = [
        ("light", UITraitCollection(userInterfaceStyle: .light)),
        ("dark", UITraitCollection(userInterfaceStyle: .dark)),
        ("light, increased contrast", UITraitCollection { $0.userInterfaceStyle = .light; $0.accessibilityContrast = .high }),
        ("dark, increased contrast", UITraitCollection { $0.userInterfaceStyle = .dark; $0.accessibilityContrast = .high }),
    ]

    func testStatusWordsAreReadableOnEverySurface() throws {
        let accent = try XCTUnwrap(UIColor(named: "AccentColor"), "the accent colour is in the asset catalog")
        let tones: [(String, UIColor, UIColor)] = [
            ("good", UIColor(Color.statusGood), UIColor(Tone.good.color)),
            ("warning", UIColor(Color.statusWarning), UIColor(Tone.warning.color)),
            ("critical", UIColor(Color.statusCritical), UIColor(Tone.critical.color)),
            ("info", accent, accent),
        ]
        let surfaces: [(String, UIColor)] = [
            ("row", .secondarySystemGroupedBackground),
            ("page", .systemGroupedBackground),
            ("plain", .systemBackground),
        ]
        for (appearance, traits) in appearances {
            for (surfaceName, surface) in surfaces {
                let base = RGB(surface, traits)
                for (name, text, tint) in tones {
                    let words = RGB(text, traits)
                    let onSurface = words.contrast(with: base)
                    XCTAssertGreaterThanOrEqual(onSurface, 4.5, "\(name) words on a \(surfaceName) in \(appearance) appearance: \(onSurface)")
                    // A badge fills its shape with 14% of the tone's colour over the surface.
                    let badge = RGB(tint, traits).over(base, alpha: 0.14)
                    let onBadge = words.contrast(with: badge)
                    XCTAssertGreaterThanOrEqual(onBadge, 4.5, "\(name) words on their badge on a \(surfaceName) in \(appearance) appearance: \(onBadge)")
                }
            }
        }
    }

    func testButtonLabelsAreReadableOnTheirFill() {
        let white = RGB(red: 1, green: 1, blue: 1)
        for (appearance, traits) in appearances {
            let action = white.contrast(with: RGB(UIColor(Color.actionFill), traits))
            XCTAssertGreaterThanOrEqual(action, 4.5, "white on the main action fill in \(appearance) appearance: \(action)")
            let ready = white.contrast(with: RGB(UIColor(Color.readyFill), traits))
            XCTAssertGreaterThanOrEqual(ready, 4.5, "white on the ready fill in \(appearance) appearance: \(ready)")
        }
    }
}

/// A colour as plain red, green and blue, with the WCAG contrast calculation.
private struct RGB {
    let red: CGFloat
    let green: CGFloat
    let blue: CGFloat

    init(red: CGFloat, green: CGFloat, blue: CGFloat) {
        self.red = red
        self.green = green
        self.blue = blue
    }

    init(_ color: UIColor, _ traits: UITraitCollection) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
        self.init(red: r, green: g, blue: b)
    }

    /// This colour painted over another at the given opacity.
    func over(_ base: RGB, alpha: CGFloat) -> RGB {
        RGB(red: red * alpha + base.red * (1 - alpha), green: green * alpha + base.green * (1 - alpha), blue: blue * alpha + base.blue * (1 - alpha))
    }

    private var luminance: CGFloat {
        func linear(_ value: CGFloat) -> CGFloat {
            value <= 0.03928 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

    func contrast(with other: RGB) -> CGFloat {
        let lighter = max(luminance, other.luminance)
        let darker = min(luminance, other.luminance)
        return (lighter + 0.05) / (darker + 0.05)
    }
}
