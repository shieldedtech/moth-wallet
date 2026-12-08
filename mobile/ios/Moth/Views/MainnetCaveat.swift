import SwiftUI

/// What Moth says wherever a value-bearing network (mainnet) is in play. The wording follows the
/// extension's real-funds warning (network_valueWarningBody), so the two surfaces say the same.
enum MainnetCaveat {
    static func title(_ network: String) -> String { "\(network) — real funds" }

    static func body(_ network: String) -> String {
        "\(network) carries real value. Moth is experimental, unaudited and comes with no support or warranty. "
            + "It is intended for development and testing, not production use. Anything you lose here is unrecoverable. "
            + "Do not use it to hold funds you care about."
    }

    /// One line for confirmations and approvals, where the full text would crowd out what is being approved.
    static func short(_ network: String) -> String {
        "This is \(network): real funds, on an unaudited wallet that isn't for production use. It can't be undone."
    }
}

/// A banner for screens shown while the account is on a value-bearing network.
struct MainnetBanner: View {
    let network: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(MainnetCaveat.title(network), systemImage: "exclamationmark.triangle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.orange)
            Text(MainnetCaveat.body(network)).font(.caption)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("mainnet-caveat")
    }
}
