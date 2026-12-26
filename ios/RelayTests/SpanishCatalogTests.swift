import XCTest
@testable import Relay

/// The whole app is carried in Spanish too. This reads the built app's own Spanish
/// strings, so a catalog that was not compiled into the app fails here and not in a kitchen.
final class SpanishCatalogTests: XCTestCase {
    private func spanish() throws -> Bundle {
        let path = try XCTUnwrap(Bundle.main.path(forResource: "es", ofType: "lproj"), "The app has no Spanish strings")
        return try XCTUnwrap(Bundle(path: path))
    }

    func testKitchenWordsAreInSpanish() throws {
        let bundle = try spanish()
        let expected = [
            "Start": "Empezar", "Ready": "Listo", "Hand off": "Entregar", "Report a mistake": "Avisar de un error",
            "Dropped": "Se cayó", "Made wrong": "Mal hecho", "To make": "Por hacer", "Being made": "En preparación",
        ]
        for (english, translated) in expected {
            XCTAssertEqual(bundle.localizedString(forKey: english, value: nil, table: nil), translated)
        }
    }

    func testOwnerWordsAreInSpanish() throws {
        let bundle = try spanish()
        for (english, translated) in ["Today": "Hoy", "Setup": "Ajustes", "Inventory": "Inventario", "Team": "Equipo", "Waste": "Desperdicio"] {
            XCTAssertEqual(bundle.localizedString(forKey: english, value: nil, table: nil), translated)
        }
    }

    func testSentencesWithNamesAndNumbersKeepTheirPlaces() throws {
        let bundle = try spanish()
        let ready = bundle.localizedString(forKey: "%@ ready: %lld of %lld", value: nil, table: nil)
        XCTAssertEqual(String(format: ready, "Parrilla", 1, 2), "Parrilla listo: 1 de 2")
        let missing = bundle.localizedString(forKey: "%@ at %@", value: nil, table: nil)
        XCTAssertEqual(String(format: missing, "2 Burger", "Assembly"), "2 Burger en Assembly")
    }

    /// iOS itself shows this one, when somebody turns Face ID on.
    func testFaceIDIsExplainedInBothLanguages() throws {
        XCTAssertNotNil(Bundle.main.object(forInfoDictionaryKey: "NSFaceIDUsageDescription") as? String)
        let words = try spanish().localizedString(forKey: "NSFaceIDUsageDescription", value: nil, table: "InfoPlist")
        XCTAssertTrue(words.hasPrefix("Relay pide Face ID"), words)
    }
}
