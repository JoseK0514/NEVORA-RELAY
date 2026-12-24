import Foundation
import XCTest
@testable import Relay

/// Reads responses recorded from the real API (see `backend/scripts/contracts.ts`).
enum Fixture {
    static func url(_ name: String, file: StaticString = #filePath) -> URL {
        if let directory = ProcessInfo.processInfo.environment["RELAY_FIXTURES_DIR"] {
            return URL(fileURLWithPath: directory).appendingPathComponent("\(name).json")
        }
        return URL(fileURLWithPath: "\(file)")
            .deletingLastPathComponent() // RelayTests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // repository root
            .appendingPathComponent("contracts/fixtures/\(name).json")
    }

    static func data(_ name: String) throws -> Data {
        try Data(contentsOf: url(name))
    }

    static func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        try RelayJSON.decoder.decode(type, from: data(name))
    }
}
