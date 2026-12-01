import { Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { formatAda, formatCnight, listDelegationLocks } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoLocks extends CardanoCommand {
  static override description = "List this wallet's NIGHT staking delegation locks";

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    all: Flags.boolean({ default: false, description: "Every lock at the staking address, not only this account's" }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoLocks);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const passphrase = await getPassphrase();
    const locks = await this.withCardano(walletName, passphrase, config, flags, (session) =>
      listDelegationLocks(session, { all: flags.all }),
    );
    const now = Date.now();

    // A list on its own, which the text formatter renders as a table.
    this.outputSuccess(
      locks.map((lock) => ({
        lock: `${lock.txHash}#${lock.outputIndex}`,
        pool: lock.poolId,
        rewardAddress: lock.rewardAddress,
        cnight: formatCnight(lock.cnight),
        ada: formatAda(lock.lovelace),
        state: lock.unlockableAt === null
          ? (lock.cnight > 0n ? 'staking' : 'staking (unlock any time)')
          : lock.unlockableAt <= now
            ? 'unlockable'
            : `unbonding, unlockable ${new Date(lock.unlockableAt).toISOString()}`,
        ...(flags.all ? { owner: lock.ownerKeyHash ?? 'script' } : {}),
      })),
    );
  }
}
