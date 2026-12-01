import { Args, Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { explorerTxUrl, unbondDelegationLock } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoUnbond extends CardanoCommand {
  static override description =
    'Unbond a cNIGHT delegation lock: it stops staking now and can be unlocked after the unbonding delay';

  static override args = {
    lock: Args.string({ description: 'The lock, <tx hash>#<index> (see `moth cardano locks`)', required: true }),
  };

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    yes: Flags.boolean({ char: 'y', default: false, description: 'Skip confirmation prompt' }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(CardanoUnbond);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const passphrase = await getPassphrase();

    const result = await this.withCardano(walletName, passphrase, config, flags, async (session, account) => {
      await this.confirmTransaction(
        {
          'Operation': 'Unbond a cNIGHT delegation lock',
          'Cardano net': config.network,
          'Wallet': walletName,
          'Account': `${account.label} (${account.kind})`,
          'Lock': args.lock,
          'Unbonding delay': `${(config.staking?.unbondingDelayMs ?? 0) / 60_000} min; the lock stops staking at once`,
        },
        flags,
      );
      return unbondDelegationLock(session, args.lock, (stage) => process.stderr.write(`Cardano unbond: ${stage}\n`));
    });

    this.outputSuccess({
      status: 'unbonding',
      lock: result.lockRef,
      txHash: result.txHash,
      explorer: explorerTxUrl(config, result.txHash),
      unbondAt: new Date(result.unbondAt).toISOString(),
      unlockableAt: new Date(result.unlockableAt).toISOString(),
    });
  }
}
