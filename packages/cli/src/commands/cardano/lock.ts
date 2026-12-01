import { Flags } from '@oclif/core';
import { CardanoCommand, cardanoFlags } from '../../cardano-command.js';
import { getPassphrase } from '../../adapters/passphrase.js';
import { canonicalNetworkId } from '@shieldedtech/moth-wallet';
import {
  createDelegationLock,
  explorerTxUrl,
  findStakePool,
  formatCnight,
  midnightRewardAddressBytes,
  normalizePoolId,
  parseCnight,
  readCardanoBalance,
} from '@shieldedtech/moth-wallet/cardano';

export default class CardanoLock extends CardanoCommand {
  static override description =
    'Create a NIGHT staking delegation lock naming a pool and where its Midnight rewards are paid';

  static override flags = {
    ...CardanoCommand.baseFlags,
    ...cardanoFlags,
    pool: Flags.string({
      description: 'Pool registered for Midnight: pool1… or its cold key hash in hex',
      required: true,
    }),
    'reward-address': Flags.string({
      description: "Midnight unshielded address paid the rewards, mn_addr… or 32 bytes hex (default: this wallet's)",
    }),
    cnight: Flags.string({
      description: 'cNIGHT to lock, e.g. 1000 (default none: the lock only names where an ADA delegation is paid)',
    }),
    yes: Flags.boolean({ char: 'y', default: false, description: 'Skip confirmation prompt' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(CardanoLock);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const config = await this.getCardanoConfig(flags.network, flags);
    const poolId = await normalizePoolId(flags.pool);
    const cnight = flags.cnight ? parseCnight(flags.cnight) : 0n;
    const passphrase = await getPassphrase();
    const own = await this.getOwnRewardAddress(walletName, passphrase, flags.network);
    const network = canonicalNetworkId(flags.network);
    const rewardAddress = midnightRewardAddressBytes(flags['reward-address'] ?? own, network);
    const ownBytes = midnightRewardAddressBytes(own, network);

    const result = await this.withCardano(walletName, passphrase, config, flags, async (session, account) => {
      const [pool, balance] = await Promise.all([findStakePool(config, poolId), readCardanoBalance(session)]);
      await this.confirmTransaction(
        {
          'Operation': cnight > 0n ? 'Lock cNIGHT for NIGHT staking' : 'Lock a reward address for ADA delegation',
          'Cardano net': config.network,
          'Wallet': walletName,
          'Account': `${account.label} (${account.kind})`,
          'Owner': `stake key ${session.addresses.stakeKeyHash}`,
          'Pool': pool ? `${pool.hash} (${poolId})` : `${poolId} (NOT A CARDANO POOL)`,
          'Rewards to': rewardAddress === ownBytes ? `${rewardAddress} (this wallet)` : `${rewardAddress} (NOT this wallet)`,
          ...(cnight > 0n ? { 'cNIGHT': `${formatCnight(cnight)} of ${formatCnight(balance.cnight)}` } : {}),
          'Deposit': `${(config.staking?.lockDepositLovelace ?? 0) / 1_000_000} ADA, returned at unlock`,
        },
        flags,
      );
      return createDelegationLock(session, { pool: poolId, rewardAddress, cnight }, (stage) =>
        process.stderr.write(`Cardano lock: ${stage}\n`),
      );
    });

    this.outputSuccess({
      status: 'locked',
      lock: result.lockRef,
      txHash: result.txHash,
      explorer: explorerTxUrl(config, result.txHash),
      wallet: walletName,
      cardanoNetwork: config.network,
      poolId: result.poolId,
      rewardAddress,
      cnight: formatCnight(cnight),
      note: 'Locked. Midnight counts it from the stake snapshot four Cardano epochs on.',
    });
  }
}
