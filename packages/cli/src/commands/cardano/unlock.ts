import { Args, Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import {
  explorerTxUrl,
  formatAda,
  formatCnight,
  listDelegationLocks,
  unlockDelegationLock,
} from '@shieldedtech/moth-wallet/cardano';

export default class CardanoUnlock extends CardanoCommand {
  static override description =
    'Unlock a delegation lock: at once without cNIGHT, after its unbonding delay with cNIGHT';

  static override args = {
    lock: Args.string({ description: 'The lock, <tx hash>#<index> (see `moth cardano locks`)', required: true }),
  };

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    wait: Flags.boolean({ default: false, description: 'Wait for the unbonding delay to pass instead of refusing' }),
    yes: Flags.boolean({ char: 'y', default: false, description: 'Skip confirmation prompt' }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(CardanoUnlock);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const passphrase = await getPassphrase();

    const result = await this.withCardano(walletName, passphrase, config, flags, async (session, account) => {
      const lock = (await listDelegationLocks(session)).find((l) => `${l.txHash}#${l.outputIndex}` === args.lock);
      await this.confirmTransaction(
        {
          'Operation': 'Unlock a delegation lock',
          'Cardano net': config.network,
          'Wallet': walletName,
          'Account': `${account.label} (${account.kind})`,
          'Lock': args.lock,
          ...(lock
            ? {
                'Returns': `${formatCnight(lock.cnight)} cNIGHT and ${formatAda(lock.lovelace)} ADA`,
                ...(lock.cnight > 0n && lock.returnAddress ? { 'To': lock.returnAddress } : {}),
              }
            : {}),
        },
        flags,
      );
      if (flags.wait && lock?.unlockableAt) {
        // One slot past the delay, plus the slot of margin the lower bound keeps.
        const ms = lock.unlockableAt + 2_000 - Date.now();
        if (ms > 0) {
          process.stderr.write(`Waiting ${Math.ceil(ms / 1000)} s for the unbonding delay to pass...\n`);
          await new Promise((resolve) => setTimeout(resolve, ms));
        }
      }
      return unlockDelegationLock(session, args.lock, (stage) => process.stderr.write(`Cardano unlock: ${stage}\n`));
    });

    this.outputSuccess({
      status: 'unlocked',
      txHash: result.txHash,
      explorer: explorerTxUrl(config, result.txHash),
      cnight: formatCnight(result.cnight),
      ada: formatAda(result.lovelace),
    });
  }
}
