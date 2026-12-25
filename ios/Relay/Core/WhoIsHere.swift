import Foundation

/// Reads whose session is open after a PIN was accepted. A server that stumbles is asked again, for a
/// few seconds. Without an answer nobody is at the screen: it must not name one person and act as
/// another.
@MainActor
enum WhoIsHere {
    static func read<Answer>(pauses: [Duration] = [.milliseconds(500), .milliseconds(1500)], within limit: Duration = .seconds(8),
                             _ ask: () async throws -> Answer) async throws -> Answer {
        let began = ContinuousClock.now
        for pause in pauses {
            do {
                return try await ask()
            } catch let error as APIError where mayPass(error) && ContinuousClock.now - began < limit {
                try await Task.sleep(for: pause)
            }
        }
        return try await ask()
    }

    /// Not a refusal, which would be the same the next time.
    nonisolated static func mayPass(_ error: APIError) -> Bool {
        switch error {
        case .unreachable, .unreadable: return true
        case let .server(status, _, _, _, _): return status >= 500
        case .notConfigured: return false
        }
    }
}
