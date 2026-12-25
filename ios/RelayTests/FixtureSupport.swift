import Foundation
import XCTest
@testable import Relay

/// Reads responses recorded from the real API (see `backend/scripts/contracts.ts`).
enum Fixture {
    static func url(_ name: String, file: StaticString = #filePath) -> URL {
        if let directory = ProcessInfo.processInfo.environment["RELAY_FIXTURES_DIR"] {
            return URL(fileURLWithPath: directory).appendingPathComponent("\(name).json")
        }
        // Up from this file to the folder that holds the recorded responses. The core check reaches
        // this file through a link of its own, some folders deeper than the app's tests.
        var folder = URL(fileURLWithPath: "\(file)").deletingLastPathComponent()
        while folder.path != "/" {
            let found = folder.appendingPathComponent("contracts/fixtures/\(name).json")
            if FileManager.default.fileExists(atPath: found.path) { return found }
            folder.deleteLastPathComponent()
        }
        return URL(fileURLWithPath: "contracts/fixtures/\(name).json")
    }

    static func data(_ name: String) throws -> Data {
        try Data(contentsOf: url(name))
    }

    static func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        try RelayJSON.decoder.decode(type, from: data(name))
    }
}
