import { Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { explorerTxUrl, formatAda, readStakeAccount, undelegateStake } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoUndelegate extends CardanoCommand {
  static override description =
    "Stop staking this wallet's ADA: withdraw its rewards and deregister its stake key, refunding the deposit";

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    yes: Flags.boolean({ char: 'y', default: false, description: 'Skip confirmation prompt' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoUndelegate);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const passphrase = await getPassphrase();

    const result = await this.withCardano(walletName, passphrase, config, flags, async (session, account) => {
      const stake = await readStakeAccount(session);
      await this.confirmTransaction(
        {
          'Operation': 'Deregister stake key (ends ADA delegation)',
          'Cardano net': config.network,
          'Wallet': walletName,
          'Account': `${account.label} (${account.kind})`,
          'Stake addr': session.addresses.rewardAddress,
          'Delegated to': stake.poolId ?? 'no pool',
          'Rewards': `${formatAda(stake.rewards)} ADA, withdrawn in the same transaction`,
        },
        flags,
      );
      return undelegateStake(session, (stage) => process.stderr.write(`Cardano undelegate: ${stage}\n`));
    });

    this.outputSuccess({
      status: 'undelegated',
      txHash: result.txHash,
      explorer: explorerTxUrl(config, result.txHash),
      wallet: walletName,
      cardanoNetwork: config.network,
      depositRefunded: formatAda(result.refunded),
      rewardsWithdrawn: formatAda(result.withdrawn),
    });
  }
}
