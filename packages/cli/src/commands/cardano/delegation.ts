import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { findStakePool, formatAda, readStakeAccount } from '@shieldedtech/moth-wallet/cardano';

export default class CardanoDelegation extends CardanoCommand {
  static override description = "Show this wallet's ADA delegation: stake key, pool and Cardano rewards";

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoDelegation);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const passphrase = await getPassphrase();

    const { account, stake, rewardAddress } = await this.withCardano(
      walletName,
      passphrase,
      config,
      flags,
      async (session, acct) => ({
        account: acct,
        stake: await readStakeAccount(session),
        rewardAddress: session.addresses.rewardAddress,
      }),
    );
    const pool = stake.poolId ? await findStakePool(config, stake.poolId) : null;

    this.outputSuccess({
      wallet: walletName,
      account: account.label,
      accountId: account.id,
      cardanoNetwork: config.network,
      stakeAddress: rewardAddress,
      registered: stake.registered,
      poolId: stake.poolId,
      // The hex form is how midnight-node and local-env name the pool.
      poolHash: pool?.hash ?? null,
      rewards: formatAda(stake.rewards),
      deposit: stake.deposit === null ? null : formatAda(stake.deposit),
    });
  }
}
