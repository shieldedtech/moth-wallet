import { Args, Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import {
  delegateStake,
  explorerTxUrl,
  findStakePool,
  formatAda,
  normalizePoolId,
  readStakeAccount,
} from '@shieldedtech/moth-wallet/cardano';

export default class CardanoDelegate extends CardanoCommand {
  static override description =
    "Delegate this wallet's ADA to a Cardano stake pool, registering its stake key if needed";

  static override args = {
    pool: Args.string({
      description: 'Pool id (pool1…) or its cold key hash in hex, as midnight-node names pools',
      required: true,
    }),
  };

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    yes: Flags.boolean({ char: 'y', default: false, description: 'Skip confirmation prompt' }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(CardanoDelegate);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const poolId = await normalizePoolId(args.pool);
    const passphrase = await getPassphrase();

    const result = await this.withCardano(walletName, passphrase, config, flags, async (session, account) => {
      const [current, pool] = await Promise.all([readStakeAccount(session), findStakePool(config, poolId)]);
      await this.confirmTransaction(
        {
          'Operation': current.registered ? 'Delegate ADA to a stake pool' : 'Register stake key and delegate ADA',
          'Cardano net': config.network,
          'Wallet': walletName,
          'Account': `${account.label} (${account.kind})`,
          'Stake addr': session.addresses.rewardAddress,
          'Pool': pool ? `${poolId} (${pool.hash})` : `${poolId} (NOT REGISTERED)`,
          ...(current.poolId ? { 'Moving from': current.poolId } : {}),
          ...(current.registered
            ? {}
            : { 'Deposit': `${formatAda(session.lucid.config().protocolParameters?.keyDeposit ?? 0n)} ADA, refunded by undelegate` }),
        },
        flags,
      );
      return delegateStake(session, poolId, (stage) => process.stderr.write(`Cardano delegate: ${stage}\n`));
    });

    this.outputSuccess({
      status: 'delegated',
      txHash: result.txHash,
      explorer: explorerTxUrl(config, result.txHash),
      wallet: walletName,
      cardanoNetwork: config.network,
      poolId: result.poolId,
      previousPoolId: result.previousPoolId,
      depositPaid: formatAda(result.depositPaid),
      // Cardano takes its stake distribution at epoch boundaries, and the
      // Midnight snapshot reads it later still.
      note: 'Delegated. The stake counts from the stake snapshot Cardano takes at the next epoch boundary.',
    });
  }
}
