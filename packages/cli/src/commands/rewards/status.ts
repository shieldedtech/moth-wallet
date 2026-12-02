import { BaseCommand } from '../../base-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { deriveWalletKeys, formatNight, readClaimableRewards, rewardsAddressOf } from '@shieldedtech/moth-wallet';

export default class RewardsStatus extends BaseCommand {
  static override description = 'Show the block rewards Midnight owes this wallet and it can claim';

  static override flags = {
    ...BaseCommand.baseFlags,
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(RewardsStatus);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const network = await this.getNetworkConfig(flags.network, this.getNetworkOverrides(flags));
    const passphrase = await getPassphrase();
    const seedHex = await this.walletManager.exportSeedHex(walletName, passphrase);
    const address = rewardsAddressOf(deriveWalletKeys(seedHex).unshielded);
    const claimable = await readClaimableRewards(network, address);

    this.outputSuccess({
      wallet: walletName,
      network: network.id,
      // The 32 bytes a delegation lock or a pool registration names as its reward address.
      rewardAddress: address,
      claimable: formatNight(claimable),
      claimableStars: claimable.toString(),
    });
  }
}
