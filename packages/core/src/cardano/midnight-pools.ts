import { readAdmittedPools, RuntimeApiUnavailableError } from '../network/runtime-api.js';
import type { NetworkConfig } from '../types/network.js';
import { ContractUnavailableError } from './blueprint.js';
import { usesKupmios } from './network.js';
import { readPoolRegistrations } from './pool-registration.js';
import { ogmios, type CardanoReader } from './session.js';
import { listStakePools } from './staking.js';

/**
 * A Cardano stake pool joined with its Midnight standing: the terms of its Cardano
 * certificate, whether the NIGHT registration set on Cardano holds a registration for
 * it, and whether Midnight admitted that registration.
 */
export interface MidnightPoolView {
  /** The pool's cold key hash, hex, as midnight-node names it. */
  readonly poolId: string;
  /** Cardano's margin, numerator and denominator; Midnight's reward split uses the same. */
  readonly margin: readonly [bigint, bigint];
  /** Cardano's fixed cost per epoch, lovelace: what ADA delegators pay on Cardano. */
  readonly fixedCostLovelace: bigint;
  readonly pledgeLovelace: bigint;
  /** An active registration in the NIGHT registration set on Cardano. */
  readonly registeredOnCardano: boolean;
  /** Midnight's fixed cost per Cardano epoch, STAR, from that registration; null without one. */
  readonly fixedCostStars: bigint | null;
  /** The Midnight address paid the operator's rewards; null without a registration. */
  readonly rewardAddress: string | null;
  /** Whether Midnight admitted the pool for `admissionEpoch`; null when that cannot be read. */
  readonly admitted: boolean | null;
}

export interface MidnightPools {
  readonly pools: MidnightPoolView[];
  /** The Cardano epoch whose admission `admitted` reports, the latest Midnight has decided; null when unknown. */
  readonly admissionEpoch: number | null;
}

/**
 * Every registered Cardano pool with its Midnight standing.
 *
 * Admission is read for the latest Cardano epoch Midnight has decided: two epochs on
 * once the next has begun, else one on, else the current. A registration made this
 * epoch shows as registered on Cardano before Midnight has admitted it.
 *
 * Pools are listed through Ogmios only (see `listStakePools`). Where the network has
 * no registration set, or its runtime no permissionless registration, the Midnight
 * columns are empty rather than an error.
 */
export async function listMidnightPools(reader: CardanoReader, network: NetworkConfig): Promise<MidnightPools> {
  const config = reader.config;
  const pools = await listStakePools(config);

  let registrations = new Map<string, { fixedCost: bigint; rewardAddress: string }>();
  try {
    registrations = new Map((await readPoolRegistrations(reader)).map((r) => [r.poolId, r]));
  } catch (err) {
    if (!(err instanceof ContractUnavailableError)) throw err;
  }

  let admitted: Set<string> | null = null;
  let admissionEpoch: number | null = null;
  if (usesKupmios(config)) {
    try {
      const current = await ogmios<number>(config.ogmiosUrl, 'queryLedgerState/epoch');
      for (const epoch of [current + 2, current + 1, current]) {
        const list = await readAdmittedPools(network, epoch);
        if (list) {
          admitted = new Set(list.map((p) => p.poolId));
          admissionEpoch = epoch;
          break;
        }
      }
    } catch (err) {
      if (!(err instanceof RuntimeApiUnavailableError)) throw err;
    }
  }

  return {
    admissionEpoch,
    pools: pools.map((pool) => {
      const registration = registrations.get(pool.hash);
      return {
        poolId: pool.hash,
        margin: pool.margin,
        fixedCostLovelace: pool.cost,
        pledgeLovelace: pool.pledge,
        registeredOnCardano: Boolean(registration),
        fixedCostStars: registration?.fixedCost ?? null,
        rewardAddress: registration?.rewardAddress ?? null,
        admitted: admitted ? admitted.has(pool.hash) : null,
      };
    }),
  };
}
