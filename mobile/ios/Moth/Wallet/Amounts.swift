import Foundation

/// Balances as the engine reports them: base units as decimal strings, so no amount ever
/// passes through a floating-point type.
struct Balances: Decodable, Equatable {
    struct Progress: Decodable, Equatable {
        let applied: Double
        let total: Double
    }
    struct SubProgress: Decodable, Equatable {
        let shielded: Progress
        let unshielded: Progress
        let dust: Progress
    }

    let shielded: [String: String]
    let unshielded: [String: String]
    /// SPECK.
    let dust: String
    let synced: Bool
    let subProgress: SubProgress
    let dustGeneration: DustGeneration?
    /// Whether each sub-wallet is synced; wins over subProgress, as in the extension.
    let subSynced: SubSynced?
    /// Overall progress, 0...1, as the extension computes it.
    let percentage: Double?
    /// Estimated seconds until synced, when known.
    let etaSeconds: Double?

    struct SubSynced: Decodable, Equatable {
        let shielded: Bool
        let unshielded: Bool
        let dust: Bool
    }

    /// One sub-wallet's own progress, 0...1: 1 once it is synced, nil before it reports.
    func fraction(_ part: KeyPath<SubProgress, Progress>, synced: KeyPath<SubSynced, Bool>) -> Double? {
        if subSynced?[keyPath: synced] == true { return 1 }
        let p = subProgress[keyPath: part]
        return p.total > 0 ? min(1, p.applied / p.total) : nil
    }

    /// DUST capacity and generation (moth core's summarizeDustGeneration).
    struct DustGeneration: Decodable, Equatable {
        /// Maximum DUST this account can hold from its generating sources, in SPECK.
        let limit: String
        /// NIGHT backing the generating DUST coins, in STAR: own NIGHT, cNIGHT and other accounts' NIGHT pointed here.
        let designated: String
        /// This account's own NIGHT registered for DUST, in STAR.
        let registeredNight: String
        /// SPECK generated per day.
        let ratePerDay: String
        /// When the balance reaches the limit, in Unix seconds.
        let fillTime: Double?
        let registered: Bool
    }

    /// Overall sync progress, 0...1, or nil before the totals are known.
    var progress: Double? {
        if let percentage { return percentage }
        let parts = [subProgress.shielded, subProgress.unshielded, subProgress.dust]
        let total = parts.reduce(0) { $0 + $1.total }
        return total > 0 ? parts.reduce(0) { $0 + $1.applied } / total : nil
    }
}

enum Amount {
    /// NIGHT has 6 decimals (1 NIGHT = 10^6 STAR).
    static let nightDecimals = 6
    /// ADA has 6 decimals (1 ADA = 10^6 lovelace).
    static let adaDecimals = 6
    /// DUST has 15 decimals (1 DUST = 10^15 SPECK).
    static let dustDecimals = 15

    /// Formats a base-unit decimal string with `decimals` decimals, keeping `places` of them
    /// (truncated, never rounded up) and grouping the whole part.
    static func format(_ base: String, decimals: Int, places: Int) -> String {
        let digits = base.drop { $0 == "0" }
        let padded = String(repeating: "0", count: max(0, decimals + 1 - digits.count)) + digits
        let whole = padded.dropLast(decimals)
        let fraction = padded.suffix(decimals).prefix(places)
        let grouped = stride(from: whole.count, to: 0, by: -3).reversed().map { end -> String in
            let start = max(0, end - 3)
            return String(whole.dropFirst(start).prefix(end - start))
        }.joined(separator: ",")
        return places > 0 ? "\(grouped).\(fraction)" : grouped
    }
}
