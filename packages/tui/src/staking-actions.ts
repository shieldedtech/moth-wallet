// The Staking & rewards screen's side effects: core calls over the unlocked
// wallet. Kept out of app.tsx so the screen's wiring reads in one place.

import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NetworkConfig, WalletKeys } from '@shieldedtech/moth-wallet';
import type { CardanoNetworkConfig } from '@shieldedtech/moth-wallet/cardano/network';
import type { CardanoSession, PoolRegistrationPlan } from '@shieldedtech/moth-wallet/cardano';
import type { PreparedPoolRegistration, StakingActionResult } from './screens/staking.js';
import type { StakingOverview } from './screens/staking-model.js';

export interface StakingDeps {
  /**
   * The Cardano side: the network's config and the active account's phrase and
   * CIP-1852 index, read at the moment of use. Null for a wallet with no Cardano
   * keys (imported from a raw seed) or a network with no Cardano: the screen then
   * offers only what Midnight's side needs, seeing and claiming rewards.
   */
  readonly cardano: {
    readonly config: CardanoNetworkConfig;
    readonly activeKey: () => Promise<{ mnemonic: string; accountIndex: number; account: { label: string } }>;
  } | null;
  readonly network: NetworkConfig;
  readonly walletKeys: WalletKeys;
  /** Where moth keeps its files; unsigned pool registrations are written under it. */
  readonly mothHome: string;
  readonly log: { info: (m: string) => void; error: (m: string) => void };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function stakingProps(deps: StakingDeps) {
  const { cardano, network, walletKeys, log } = deps;
  const NO_CARDANO = 'This wallet has no Cardano keys: it was imported from a raw seed.';

  /** One short-lived Cardano session per call, as the Cardano screen does: a stale UTxO cache builds on spent inputs. */
  const session = async <T>(fn: (s: CardanoSession) => Promise<T>): Promise<T> => {
    if (!cardano) throw new Error(NO_CARDANO);
    const { withCardanoSession } = await import('@shieldedtech/moth-wallet/cardano');
    const { mnemonic, accountIndex } = await cardano.activeKey();
    return withCardanoSession(mnemonic, cardano.config, fn, accountIndex);
  };

  const run = async (label: string, fn: (s: CardanoSession) => Promise<string>): Promise<StakingActionResult> => {
    try {
      log.info(`${label}: building transaction`);
      const txHash = await session(fn);
      log.info(`${label} submitted: ${txHash}`);
      return { success: true, txHash };
    } catch (err) {
      log.error(`${label} failed: ${message(err)}`);
      return { success: false, error: message(err) };
    }
  };

  const ownRewardAddress = async () => {
    const { rewardsAddressOf } = await import('@shieldedtech/moth-wallet');
    return rewardsAddressOf(walletKeys.unshielded);
  };

  const rewardAddressOf = async (input?: string) => {
    if (!input) return ownRewardAddress();
    const { midnightRewardAddressBytes } = await import('@shieldedtech/moth-wallet/cardano');
    return midnightRewardAddressBytes(input, network.id);
  };

  /** Build a pool registration, write it out for offline signing, and hold it for the cold key. */
  const prepared = async (label: string, plan: PoolRegistrationPlan, rows: Array<readonly [string, string]>): Promise<PreparedPoolRegistration> => {
    const dir = join(deps.mothHome, 'cardano', 'unsigned');
    await mkdir(dir, { recursive: true });
    const envelopePath = join(dir, `${plan.action.toLowerCase()}-${plan.poolId.slice(0, 8)}-${Date.now()}.json`);
    await writeFile(envelopePath, `${JSON.stringify({
      type: 'Unwitnessed Tx ConwayEra',
      description: `${plan.action} of pool ${plan.poolId} in the NIGHT registration set`,
      cborHex: plan.tx.toCBOR(),
      json: plan.tx.toJSON(),
    }, null, 2)}\n`);
    await chmod(envelopePath, 0o600);
    log.info(`${label}: unsigned transaction written to ${envelopePath}`);
    return {
      rows,
      envelopePath,
      submit: async (coldKey) => {
        try {
          const { signPoolRegistration } = await import('@shieldedtech/moth-wallet/cardano');
          const signed = await signPoolRegistration(plan, coldKey);
          const txHash = await signed.submit();
          log.info(`${label} submitted: ${txHash}`);
          return { success: true, txHash };
        } catch (err) {
          log.error(`${label} failed: ${message(err)}`);
          return { success: false, error: message(err) };
        }
      },
    };
  };

  return {
    loadOverview: async (): Promise<StakingOverview> => {
      const core = await import('@shieldedtech/moth-wallet');
      const api = await import('@shieldedtech/moth-wallet/cardano');
      const rewardAddress = await ownRewardAddress();

      const cardanoSide = cardano ? await session(async (s) => {
        const stake = await api.readStakeAccount(s).then(
          async (a) => ({
            stakeAddress: s.addresses.rewardAddress,
            stakeKeyHash: s.addresses.stakeKeyHash,
            registered: a.registered,
            poolId: a.poolId ? await api.poolIdHex(a.poolId) : null,
            rewards: a.rewards,
          }),
          (err: unknown) => ({ error: message(err) }),
        );
        let lockList: StakingOverview['locks'] = null;
        if (cardano?.config.staking) {
          try {
            lockList = (await api.listDelegationLocks(s)).map((l) => ({
              ref: `${l.txHash}#${l.outputIndex}`,
              poolId: l.poolId,
              rewardAddress: l.rewardAddress,
              cnight: l.cnight,
              lovelace: l.lovelace,
              unlockableAt: l.unlockableAt,
            }));
          } catch (err) {
            log.error(`Delegation locks could not be read: ${message(err)}`);
          }
        }
        return { delegation: stake, locks: lockList, stakeKeyHash: s.addresses.stakeKeyHash };
      }) : null;
      const delegation: StakingOverview['delegation'] = cardanoSide?.delegation ?? { error: NO_CARDANO };
      const locks = cardanoSide?.locks ?? null;
      const stakeKeyHash = cardanoSide?.stakeKeyHash ?? null;

      let midnight: StakingOverview['midnight'];
      try {
        const claimable = await core.readClaimableRewards(network, rewardAddress);
        let escrow: bigint | null = null;
        let escrowNote: string | undefined;
        try {
          if (!stakeKeyHash) {
            escrowNote = 'Escrow is kept per Cardano stake key, and this wallet has none.';
          } else {
            escrow = await core.readEscrowBalance(network, stakeKeyHash);
            if (escrow > 0n) escrowNote = 'Released to the reward address of a lock you own for the pool, a few minutes after one exists.';
          }
        } catch (err) {
          escrowNote = err instanceof core.RuntimeApiUnavailableError
            ? 'This network has no NIGHT staking, so nothing is held in escrow.'
            : `Escrow unavailable: ${message(err)}`;
        }
        midnight = { rewardAddress, claimable, escrow, ...(escrowNote ? { escrowNote } : {}) };
      } catch (err) {
        midnight = { error: message(err) };
      }
      return { midnight, delegation, locks };
    },

    loadPools: async () => {
      if (!cardano) throw new Error(NO_CARDANO);
      const { listMidnightPools, withCardanoReader } = await import('@shieldedtech/moth-wallet/cardano');
      const { pools } = await withCardanoReader(cardano.config, (reader) => listMidnightPools(reader, network));
      return pools.map((p) => ({
        poolId: p.poolId,
        margin: `${p.margin[0]}/${p.margin[1]}`,
        cost: p.fixedCostLovelace,
        pledge: p.pledgeLovelace,
        registeredOnCardano: p.registeredOnCardano,
        admitted: p.admitted,
        fixedNight: p.fixedCostStars,
      }));
    },

    onClaim: async (amount?: bigint): Promise<StakingActionResult> => {
      try {
        const { claimBlockRewards } = await import('@shieldedtech/moth-wallet');
        log.info('Claim rewards: submitting');
        const result = await claimBlockRewards(network, walletKeys.unshielded, amount);
        log.info(`Claim rewards submitted: ${result.txHash} (${result.amount} STAR)`);
        return { success: true, txHash: result.txHash };
      } catch (err) {
        log.error(`Claim rewards failed: ${message(err)}`);
        return { success: false, error: message(err) };
      }
    },

    onDelegate: (pool: string) =>
      run('Delegate', async (s) => (await (await import('@shieldedtech/moth-wallet/cardano')).delegateStake(s, pool)).txHash),
    onUndelegate: () =>
      run('Undelegate', async (s) => (await (await import('@shieldedtech/moth-wallet/cardano')).undelegateStake(s)).txHash),
    onWithdraw: () =>
      run('Withdraw', async (s) => (await (await import('@shieldedtech/moth-wallet/cardano')).withdrawStakeRewards(s)).txHash),
    onLock: (pool: string, cnight: bigint, rewardAddress?: string) =>
      run('Lock', async (s) => {
        const { createDelegationLock } = await import('@shieldedtech/moth-wallet/cardano');
        return (await createDelegationLock(s, { pool, cnight, rewardAddress: await rewardAddressOf(rewardAddress) })).txHash;
      }),
    onUnbond: (ref: string) =>
      run('Unbond', async (s) => (await (await import('@shieldedtech/moth-wallet/cardano')).unbondDelegationLock(s, ref)).txHash),
    onUnlock: (ref: string) =>
      run('Unlock', async (s) => (await (await import('@shieldedtech/moth-wallet/cardano')).unlockDelegationLock(s, ref)).txHash),

    onPreparePoolRegistration: async (input: { pool: string; signaturesPath: string; fixedCost: bigint; rewardAddress?: string }) => {
      const { buildPoolRegistration, parseNodeSignatures } = await import('@shieldedtech/moth-wallet/cardano');
      const signatures = parseNodeSignatures(await readFile(input.signaturesPath, 'utf8'));
      const rewardAddress = await rewardAddressOf(input.rewardAddress);
      const plan = await session((s) => buildPoolRegistration(s, {
        pool: input.pool, signatures, rewardAddress, fixedCost: input.fixedCost,
      }));
      return prepared('Register pool', plan, [
        ['Pool', plan.poolId],
        ['Cross-chain key', plan.crch],
        ['Rewards to', rewardAddress],
        ['Fixed cost', `${(await import('@shieldedtech/moth-wallet')).formatNight(input.fixedCost)} NIGHT per Cardano epoch`],
        ['Owner', `stake key ${plan.owner} (this account)`],
        ['Delegation', `${plan.delegation === 'delegate' ? 'delegates' : 'registers and delegates'} this account's stake key to the pool`],
        ['Anchors', plan.anchors.join(', ')],
      ]);
    },

    onPreparePoolDeregistration: async (pool: string) => {
      const { buildPoolDeregistration } = await import('@shieldedtech/moth-wallet/cardano');
      const plan = await session((s) => buildPoolDeregistration(s, pool));
      return prepared('Deregister pool', plan, [
        ['Pool', plan.poolId],
        ['Cross-chain key', `${plan.crch} (taken for good)`],
        ['Anchor', plan.anchors.join(', ')],
      ]);
    },
  };
}
