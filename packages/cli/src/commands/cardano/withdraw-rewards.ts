import { Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { explorerTxUrl, formatAda, readStakeAccount, withdrawStakeRewards } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoWithdrawRewards extends CardanoCommand {
  static override description = "Withdraw this wallet's Cardano staking rewards to its address";

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    yes: Flags.boolean({ char: 'y', default: false, description: 'Skip confirmation prompt' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoWithdrawRewards);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const passphrase = await getPassphrase();

    const result = await this.withCardano(walletName, passphrase, config, flags, async (session, account) => {
      const stake = await readStakeAccount(session);
      await this.confirmTransaction(
        {
          'Operation': 'Withdraw Cardano staking rewards',
          'Cardano net': config.network,
          'Wallet': walletName,
          'Account': `${account.label} (${account.kind})`,
          'Rewards': `${formatAda(stake.rewards)} ADA`,
          'To': session.addresses.address,
        },
        flags,
      );
      return withdrawStakeRewards(session, (stage) => process.stderr.write(`Cardano withdraw: ${stage}\n`));
    });

    this.outputSuccess({
      status: 'withdrawn',
      txHash: result.txHash,
      explorer: explorerTxUrl(config, result.txHash),
      wallet: walletName,
      cardanoNetwork: config.network,
      withdrawn: formatAda(result.withdrawn),
    });
  }
}
