import Foundation
import XCTest
@testable import Relay

/// After a PIN the app must know whose session it is before anybody acts.
@MainActor
final class WhoIsHereTests: XCTestCase {
    private let none: [Duration] = [.zero, .zero]
    private let broken = APIError.server(status: 500, code: "HTTP_500", message: "", reasons: [], retryAfterSeconds: nil)

    /// Asks with these answers in turn; nil is a readable one. Says how often the server was asked.
    private func read(_ answers: [APIError?]) async -> (name: String?, error: APIError?, asked: Int) {
        var asked = 0
        do {
            let name: String = try await WhoIsHere.read(pauses: none) {
                asked += 1
                if let error = answers[min(asked, answers.count) - 1] { throw error }
                return "Ana"
            }
            return (name, nil, asked)
        } catch {
            return (nil, error as? APIError, asked)
        }
    }

    func testAServerThatStumblesIsAskedAgain() async {
        for error in [broken, .unreadable("half an answer"), .unreachable] {
            let result = await read([error, error, nil])
            XCTAssertEqual(result.name, "Ana")
            XCTAssertEqual(result.asked, 3)
        }
    }

    func testWithoutAnAnswerNobodyIsHere() async {
        for error in [broken, .unreadable("half an answer"), .unreachable] {
            let result = await read([error])
            XCTAssertNil(result.name)
            XCTAssertEqual(result.error, error, "the reason is said under the PIN")
            XCTAssertEqual(result.asked, 3, "and it is not asked for ever")
        }
    }

    func testARefusalIsNotAskedAgain() async {
        let ended = APIError.server(status: 401, code: "SESSION_REVOKED", message: "", reasons: [], retryAfterSeconds: nil)
        let result = await read([ended, nil])
        XCTAssertEqual(result.error, ended)
        XCTAssertEqual(result.asked, 1)
    }

    func testTheAppsOwnRequestForAPinIsTheServers() {
        XCTAssertTrue(APIError.pinRequired.needsPin)
    }
}
