import Foundation

/// Formats YunLeFun AI micro-points (`1 point = 1,000 micro-points`) for concise display.
public enum YunlePointFormatter {
    public static let microPointsPerPoint: Decimal = 1_000

    /// Formats a signed micro-points amount with up to 3 fractional digits (trimming trailing zeros).
    public static func string(fromMicroPoints amount: Int64) -> String {
        (Decimal(amount) / microPointsPerPoint).formatted(.number.precision(.fractionLength(0...3)))
    }

    /// Formats the unsigned magnitude of a micro-points amount without overflowing on `Int64.min`.
    public static func string(fromMicroPointMagnitude amount: Int64) -> String {
        (Decimal(amount.magnitude) / microPointsPerPoint).formatted(.number.precision(.fractionLength(0...3)))
    }
}
