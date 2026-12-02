import { Flags } from '@oclif/core';
import { BaseCommand } from '../../base-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import {
  claimBlockRewards,
  deriveWalletKeys,
  formatNight,
  parseNightAmount,
  readClaimableRewards,
  rewardsAddressOf,
} from '@shieldedtech/moth-wallet';

export default class RewardsClaim extends BaseCommand {
  static override description =
    'Claim block rewards owed to this wallet: an unshielded NIGHT output to its address, no fee';

  static override flags = {
    ...BaseCommand.baseFlags,
    amount: Flags.string({ description: 'NIGHT to claim, e.g. 100.5 (default: everything claimable)' }),
    yes: Flags.boolean({ char: 'y', default: false, description: 'Skip confirmation prompt' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(RewardsClaim);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const network = await this.getNetworkConfig(flags.network, this.getNetworkOverrides(flags));
    const amount = flags.amount ? parseNightAmount(flags.amount) : undefined;
    const passphrase = await getPassphrase();
    const secret = deriveWalletKeys(await this.walletManager.exportSeedHex(walletName, passphrase)).unshielded;
    const address = rewardsAddressOf(secret);
    const claimable = await readClaimableRewards(network, address);

    await this.confirmTransaction(
      {
        'Operation': 'Claim block rewards',
        'Network': network.id,
        'Wallet': walletName,
        'Address': address,
        'Claim': `${formatNight(amount ?? claimable)} of ${formatNight(claimable)} NIGHT`,
      },
      flags,
    );
    const result = await claimBlockRewards(network, secret, amount);

    this.outputSuccess({
      status: 'claimed',
      txHash: result.txHash,
      wallet: walletName,
      network: network.id,
      claimed: formatNight(result.amount),
      remaining: formatNight(result.remaining),
      // The ledger mints the output when the block applies the claim; the
      // unshielded balance shows it once the wallet has synced that block.
      note: 'Submitted. The claimed NIGHT arrives as an unshielded output in the block that includes it.',
    });
  }
}
