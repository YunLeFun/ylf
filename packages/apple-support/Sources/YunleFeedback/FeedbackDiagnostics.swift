import Foundation
import YunleDiagnostics

// Keep existing callers compatible while isolating the ticket transport.
public typealias FeedbackDiagnostics = YunleDiagnostics.FeedbackDiagnostics
public typealias FeedbackFailures = YunleDiagnostics.FeedbackFailures

extension FeedbackDiagnostics {
    /// Use the original feedback session and CSRF header.
    public func attachment(ticketID: String) throws -> (path: String, body: Data) {
        guard ticketID.range(of: #"^[A-Za-z0-9_-]{1,128}\z"#, options: .regularExpression) != nil
        else { throw URLError(.badURL) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return ("api/v1/tickets/\(ticketID)/diagnostics", try encoder.encode(self))
    }
}
