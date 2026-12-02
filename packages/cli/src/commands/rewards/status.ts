import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import {
  RuntimeApiUnavailableError,
  deriveWalletKeys,
  formatNight,
  readClaimableRewards,
  readEscrowBalance,
  rewardsAddressOf,
} from '@shieldedtech/moth-wallet';
import { deriveCardanoAddresses } from '@shieldedtech/moth-wallet/cardano';

export default class RewardsStatus extends CardanoCommand {
  static override description =
    'Show the block rewards Midnight owes this wallet: claimable now, and held in escrow for its Cardano stake key';

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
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

    // Escrow is keyed by the Cardano stake key, not by the Midnight address.
    let escrow: bigint | null = null;
    let stakeKeyHash: string | null = null;
    let escrowNote: string | undefined;
    try {
      const config = await this.getCardanoConfig(flags.network, flags);
      const account = await this.getCardanoAccount(walletName, flags);
      const { mnemonic, accountIndex } = await this.resolveAccountKey(walletName, passphrase, account);
      stakeKeyHash = (await deriveCardanoAddresses(mnemonic, config, accountIndex)).stakeKeyHash;
      escrow = await readEscrowBalance(network, stakeKeyHash);
      if (escrow > 0n) {
        escrowNote = 'Released to the reward address of a delegation lock this stake key owns for the pool, '
          + 'a few minutes after one exists: `moth cardano lock --pool <pool>`.';
      }
    } catch (err) {
      escrowNote = err instanceof RuntimeApiUnavailableError
        ? 'This network has no NIGHT staking, so nothing is held in escrow.'
        : `Escrow unavailable: ${err instanceof Error ? err.message : String(err)}`;
    }

    this.outputSuccess({
      wallet: walletName,
      network: network.id,
      // The 32 bytes a delegation lock or a pool registration names as its reward address.
      rewardAddress: address,
      claimable: formatNight(claimable),
      claimableStars: claimable.toString(),
      escrow: escrow === null ? null : formatNight(escrow),
      escrowStars: escrow === null ? null : escrow.toString(),
      escrowStakeKey: stakeKeyHash,
      ...(escrowNote ? { escrowNote } : {}),
    });
  }
}
