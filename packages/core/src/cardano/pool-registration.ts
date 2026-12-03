import type { Constr, Data as LucidData, TxSignBuilder, UTxO } from '@lucid-evolution/lucid';
import { InvalidInputError, WalletError } from '../types/errors.js';
import { blueprintValidator } from './blueprint.js';
import { NIGHT_REGISTRATION_TITLE } from './locks.js';
import { scanUtxosWithUnit } from './scan.js';
import type { CardanoReader, CardanoSession } from './session.js';
import { normalizePoolId, readStakeAccount } from './staking.js';

/**
 * Registering a Cardano stake pool as a Midnight block producer: a Create or a
 * Deactivate in midnight-reserve-contracts' `night_registration` set.
 *
 * The set is two sorted linked lists of nodes, by cross-chain key (`crch`) and
 * by pool id, ending in one Tail. A Create inserts a Registration node into
 * both, rewriting the node after it in each (its anchors); a Deactivate empties
 * the node and unlinks it from the pool list. Both must be signed by the pool's
 * cold key, whose hash is the pool id: the script requires it among the
 * transaction's signatories, and nothing else uses it. A Create also carries a
 * delegation certificate to the pool, here from this account's stake key.
 *
 * Building and signing are separate steps, so a caller can show the
 * transaction before asking for the cold key.
 */

/** `RegistrationAction`'s constructor indices. */
const ACTION = { CreateTwoAnchors: 1, CreateOneAnchor: 2, Deactivate: 4 } as const;

export class PoolRegistrationError extends WalletError {
  constructor(message: string) {
    super('WALLET_ERROR', message);
    this.name = 'PoolRegistrationError';
  }
}

/** One node of the set, as moth reads it. */
interface SetNode {
  readonly utxo: UTxO;
  readonly datum: Constr<LucidData>;
  readonly kind: 'Tail' | 'Reserved' | 'Registration';
  readonly active: boolean;
  /** `""` for the Tail. */
  readonly crch: string;
  readonly prevCrch: string;
  /** `""` for nodes outside the pool list. */
  readonly poolId: string;
  readonly prevPool: string;
}

/** What `midnight-node night-registration-signatures` writes for a pool's node. */
export interface NodeSignatures {
  readonly crossChainPubKey: string;
  readonly crossChainSignature: string;
  readonly keys: ReadonlyArray<{ readonly id: string; readonly public: string; readonly proof: string }>;
}

const HEX = /^[0-9a-fA-F]*$/;

export function parseNodeSignatures(text: string): NodeSignatures {
  let parsed: {
    cross_chain_pub_key?: unknown;
    cross_chain_signature?: unknown;
    keys?: Array<{ id?: unknown; public?: unknown; proof?: unknown }>;
  };
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new InvalidInputError(`The node signatures are not JSON: ${(err as Error).message}`);
  }
  const hex = (value: unknown, what: string): string => {
    if (typeof value !== 'string' || !value || !HEX.test(value) || value.length % 2) {
      throw new InvalidInputError(`The node signatures have no valid ${what}.`);
    }
    return value.toLowerCase();
  };
  if (!Array.isArray(parsed.keys) || parsed.keys.length === 0) {
    throw new InvalidInputError('The node signatures list no session keys.');
  }
  const keys = parsed.keys.map((key, i) => ({
    id: hex(key.id, `id of key ${i}`),
    public: hex(key.public, `public key of key ${i}`),
    proof: hex(key.proof, `proof of key ${i}`),
  }));
  if (new Set(keys.map((k) => k.id)).size !== keys.length) {
    throw new InvalidInputError('The node signatures repeat a key id; Midnight would reject the registration.');
  }
  return {
    crossChainPubKey: hex(parsed.cross_chain_pub_key, 'cross_chain_pub_key'),
    crossChainSignature: hex(parsed.cross_chain_signature, 'cross_chain_signature'),
    keys,
  };
}

/**
 * The cold key's 32 secret bytes from its hex, from the `cborHex` of a
 * `cardano-cli` signing key (`5820` then the bytes), or from that whole JSON
 * envelope; with the key hash it signs for, which is the pool id.
 */
export async function parseColdKey(input: string): Promise<{ readonly privateKey: string; readonly keyHash: string }> {
  const { CML } = await import('@lucid-evolution/lucid');
  let text = input.trim();
  if (text.startsWith('{')) {
    try {
      text = String((JSON.parse(text) as { cborHex?: unknown }).cborHex ?? '');
    } catch {
      throw new InvalidInputError('The cold key looks like JSON but does not parse.');
    }
  }
  if (/^5820[0-9a-fA-F]{64}$/.test(text)) text = text.slice(4);
  if (!/^[0-9a-fA-F]{64}$/.test(text)) {
    throw new InvalidInputError('A cold key is 32 bytes of hex, or a cardano-cli signing key (its cborHex or the whole file).');
  }
  const key = CML.PrivateKey.from_normal_bytes(Buffer.from(text, 'hex'));
  return { privateKey: key.to_bech32(), keyHash: key.to_public().hash().to_hex() };
}

/** `crch` order: by length, then by bytes, so `""` is the smallest (the contract's `crch_less`). */
function crchLess(a: string, b: string): boolean {
  return a.length === b.length ? a < b : a.length < b.length;
}

async function registrationContracts(session: CardanoReader) {
  const { validatorToAddress, validatorToRewardAddress } = await import('@lucid-evolution/lucid');
  const validator = blueprintValidator(session.config, NIGHT_REGISTRATION_TITLE);
  return {
    script: validator.script,
    hash: validator.hash,
    address: validatorToAddress(session.config.network, validator.script),
    withdrawalAddress: validatorToRewardAddress(session.config.network, validator.script),
  };
}

async function readSet(session: CardanoReader, address: string, hash: string): Promise<SetNode[]> {
  const { Constr, Data } = await import('@lucid-evolution/lucid');
  const nodes: SetNode[] = [];
  for (const output of await scanUtxosWithUnit(session, address, hash)) {
    if (!output.datum) continue;
    let datum: LucidData;
    try {
      datum = Data.from(output.datum);
    } catch {
      continue;
    }
    if (!(datum instanceof Constr)) continue;
    const f = datum.fields as string[];
    const utxo = await output.resolve();
    if (datum.index === 0) {
      nodes.push({ utxo, datum, kind: 'Tail', active: true, crch: '', prevCrch: f[0]!, poolId: '', prevPool: f[1]! });
    } else if (datum.index === 1) {
      nodes.push({ utxo, datum, kind: 'Reserved', active: false, crch: f[0]!, prevCrch: f[1]!, poolId: '', prevPool: '' });
    } else if (datum.index === 2) {
      const active = (datum.fields[0] as Constr<LucidData>).index === 1;
      nodes.push({ utxo, datum, kind: 'Registration', active, crch: f[1]!, prevCrch: f[2]!, poolId: f[3]!, prevPool: f[4]! });
    }
  }
  if (nodes.filter((n) => n.kind === 'Tail').length !== 1) {
    throw new PoolRegistrationError('The NIGHT registration set has no single Tail; it is not initialized.');
  }
  return nodes;
}

/** A pool's active registration in the NIGHT registration set, as Cardano holds it. */
export interface PoolRegistrationView {
  /** The pool's cold key hash, hex. */
  readonly poolId: string;
  readonly crossChainKey: string;
  /** The Midnight address paid the operator's rewards, 32 bytes hex. */
  readonly rewardAddress: string;
  /** STAR per Cardano epoch the operator takes before the margin. */
  readonly fixedCost: bigint;
}

/**
 * The pools with an active registration in the set. That is what Cardano holds;
 * whether Midnight admitted it (its signatures and keys) is `readAdmittedPools`.
 */
export async function readPoolRegistrations(reader: CardanoReader): Promise<PoolRegistrationView[]> {
  const contracts = await registrationContracts(reader);
  return (await readSet(reader, contracts.address, contracts.hash))
    .filter((n) => n.kind === 'Registration' && n.active)
    .map((n) => ({
      poolId: n.poolId,
      crossChainKey: n.crch,
      // Registration { …, reward_address (9), fixed_cost (10), attributes }
      rewardAddress: n.datum.fields[9] as string,
      fixedCost: n.datum.fields[10] as bigint,
    }));
}

/** In the pool list: the Tail and active Registrations. */
const inPoolList = (node: SetNode) => node.kind === 'Tail' || (node.kind === 'Registration' && node.active);

async function withLinks(node: SetNode, links: { prevCrch?: string; prevPool?: string }): Promise<string> {
  const { Constr, Data } = await import('@lucid-evolution/lucid');
  const fields = [...node.datum.fields];
  const crchField = node.kind === 'Tail' ? 0 : node.kind === 'Reserved' ? 1 : 2;
  const poolField = node.kind === 'Tail' ? 1 : 4;
  if (links.prevCrch !== undefined) fields[crchField] = links.prevCrch;
  if (links.prevPool !== undefined) fields[poolField] = links.prevPool;
  return Data.to(new Constr(node.datum.index, fields));
}

async function actionRedeemer(action: keyof typeof ACTION): Promise<string> {
  const { Constr, Data } = await import('@lucid-evolution/lucid');
  return Data.to(new Constr(ACTION[action], []));
}

/** What a built registration transaction does, for the user to check before the cold key signs it. */
export interface PoolRegistrationPlan {
  readonly action: 'Create' | 'Deactivate';
  /** The pool's cold key hash, which must sign. */
  readonly poolId: string;
  readonly crch: string;
  readonly anchors: readonly string[];
  /** Create only. */
  readonly rewardAddress?: string;
  readonly fixedCost?: bigint;
  readonly owner?: string;
  readonly delegation?: 'delegate' | 'register-and-delegate';
  /** The built, unsigned transaction. */
  readonly tx: TxSignBuilder;
}

export interface PoolRegistrationRequest {
  /** `pool1…` or the cold key hash in hex. */
  readonly pool: string;
  readonly signatures: NodeSignatures;
  /** The Midnight unshielded address paid the pool's operator rewards, 32 bytes hex. */
  readonly rewardAddress: string;
  /** NIGHT STARs per Cardano epoch, taken from the pool's rewards before its margin. */
  readonly fixedCost: bigint;
}

/**
 * Build the Create of a Registration node for the pool. Its owner, which may
 * later update the node's keys and terms without the cold key, is this
 * account's stake key; so is the delegation certificate the Create carries.
 */
export async function buildPoolRegistration(
  session: CardanoSession,
  request: PoolRegistrationRequest,
): Promise<PoolRegistrationPlan> {
  const { CML, Constr, Data } = await import('@lucid-evolution/lucid');
  const poolBech32 = await normalizePoolId(request.pool);
  const poolId = CML.Ed25519KeyHash.from_bech32(poolBech32).to_hex();
  const crch = request.signatures.crossChainPubKey;
  if (!/^[0-9a-f]{64}$/.test(request.rewardAddress)) {
    throw new InvalidInputError('The reward address must be 32 bytes of hex.');
  }
  if (request.fixedCost < 0n || request.fixedCost >= 2n ** 128n) {
    throw new InvalidInputError('The fixed cost must be between 0 and 2^128 - 1 STAR.');
  }

  const contracts = await registrationContracts(session);
  const nodes = await readSet(session, contracts.address, contracts.hash);
  if (nodes.some((n) => n.crch === crch)) {
    throw new PoolRegistrationError(`The cross-chain key ${crch} is already in the set; a crch is taken for good.`);
  }
  if (nodes.some((n) => n.kind === 'Registration' && n.active && n.poolId === poolId)) {
    throw new PoolRegistrationError(`Pool ${poolId} already has an active registration.`);
  }
  const crchAnchor = nodes.find(
    (n) => crchLess(n.prevCrch, crch) && (n.kind === 'Tail' || crchLess(crch, n.crch)),
  );
  const poolAnchor = nodes.find(
    (n) => inPoolList(n) && n.prevPool < poolId && (n.kind === 'Tail' || poolId < n.poolId),
  );
  if (!crchAnchor || !poolAnchor) throw new PoolRegistrationError('No place for the new node in the set; it is inconsistent.');
  const oneAnchor = crchAnchor.utxo.txHash === poolAnchor.utxo.txHash
    && crchAnchor.utxo.outputIndex === poolAnchor.utxo.outputIndex;

  const node = Data.to(
    new Constr(2, [
      new Constr(1, []),
      crch,
      crchAnchor.prevCrch,
      poolId,
      poolAnchor.prevPool,
      new Constr(0, [session.addresses.stakeKeyHash]),
      request.signatures.crossChainSignature,
      new Map(request.signatures.keys.map((k) => [k.id, k.public])),
      new Map(request.signatures.keys.map((k) => [k.id, k.proof])),
      request.rewardAddress,
      request.fixedCost,
      new Map(),
    ]),
  );

  const action = oneAnchor ? 'CreateOneAnchor' : 'CreateTwoAnchors';
  const redeemer = await actionRedeemer(action);
  const unit = Data.void();
  const token = { [contracts.hash]: 1n };
  const builder = session.lucid.newTx();
  builder.withdraw(contracts.withdrawalAddress, 0n, redeemer);
  builder.attach.WithdrawalValidator(contracts.script);
  builder.mintAssets(token, unit);
  builder.attach.MintingPolicy(contracts.script);
  builder.collectFrom(oneAnchor ? [crchAnchor.utxo] : [crchAnchor.utxo, poolAnchor.utxo], unit);
  builder.attach.SpendingValidator(contracts.script);
  // The script reads the first outputs in this order; Lucid raises each to the ledger's minimum ADA.
  builder.pay.ToContract(contracts.address, { kind: 'inline', value: node }, { lovelace: 0n, ...token });
  if (oneAnchor) {
    builder.pay.ToContract(
      contracts.address,
      { kind: 'inline', value: await withLinks(crchAnchor, { prevCrch: crch, prevPool: poolId }) },
      crchAnchor.utxo.assets,
    );
  } else {
    builder.pay.ToContract(
      contracts.address,
      { kind: 'inline', value: await withLinks(crchAnchor, { prevCrch: crch }) },
      crchAnchor.utxo.assets,
    );
    builder.pay.ToContract(
      contracts.address,
      { kind: 'inline', value: await withLinks(poolAnchor, { prevPool: poolId }) },
      poolAnchor.utxo.assets,
    );
  }
  const stake = await readStakeAccount(session);
  if (stake.registered) builder.delegate.ToPool(session.addresses.rewardAddress, poolBech32);
  else builder.registerAndDelegate.ToPool(session.addresses.rewardAddress, poolBech32);
  builder.addSignerKey(poolId);

  return {
    action: 'Create',
    poolId,
    crch,
    anchors: (oneAnchor ? [crchAnchor] : [crchAnchor, poolAnchor]).map(
      (n) => `${n.kind} ${n.utxo.txHash}#${n.utxo.outputIndex}`,
    ),
    rewardAddress: request.rewardAddress,
    fixedCost: request.fixedCost,
    owner: session.addresses.stakeKeyHash,
    delegation: stake.registered ? 'delegate' : 'register-and-delegate',
    tx: await builder.complete(),
  };
}

/** Build the Deactivate of the pool's active Registration node. */
export async function buildPoolDeregistration(session: CardanoSession, pool: string): Promise<PoolRegistrationPlan> {
  const { CML, Constr, Data } = await import('@lucid-evolution/lucid');
  const poolId = CML.Ed25519KeyHash.from_bech32(await normalizePoolId(pool)).to_hex();
  const contracts = await registrationContracts(session);
  const nodes = await readSet(session, contracts.address, contracts.hash);
  const node = nodes.find((n) => n.kind === 'Registration' && n.active && n.poolId === poolId);
  if (!node) throw new PoolRegistrationError(`Pool ${poolId} has no active registration.`);
  const anchor = nodes.find((n) => inPoolList(n) && n.prevPool === poolId);
  if (!anchor) throw new PoolRegistrationError('The pool list has no node after this pool; the set is inconsistent.');

  // The contract's exact emptied node: crch and prev_crch stay, everything else is cleared.
  const emptied = Data.to(
    new Constr(2, [
      new Constr(0, []),
      node.crch,
      node.prevCrch,
      '',
      '',
      new Constr(0, ['']),
      '',
      new Map(),
      new Map(),
      '',
      0n,
      new Map(),
    ]),
  );
  const redeemer = await actionRedeemer('Deactivate');
  const unit = Data.void();
  const builder = session.lucid.newTx();
  builder.withdraw(contracts.withdrawalAddress, 0n, redeemer);
  builder.attach.WithdrawalValidator(contracts.script);
  builder.collectFrom([node.utxo, anchor.utxo], unit);
  builder.attach.SpendingValidator(contracts.script);
  builder.pay.ToContract(contracts.address, { kind: 'inline', value: emptied }, node.utxo.assets);
  builder.pay.ToContract(
    contracts.address,
    { kind: 'inline', value: await withLinks(anchor, { prevPool: node.prevPool }) },
    anchor.utxo.assets,
  );
  builder.addSignerKey(poolId);

  return {
    action: 'Deactivate',
    poolId,
    crch: node.crch,
    anchors: [`${anchor.kind} ${anchor.utxo.txHash}#${anchor.utxo.outputIndex}`],
    tx: await builder.complete(),
  };
}

/**
 * Sign a built registration transaction with this account's keys and the
 * pool's cold key, refusing a cold key that is not the pool's.
 */
export async function signPoolRegistration(plan: PoolRegistrationPlan, coldKey: string) {
  const { privateKey, keyHash } = await parseColdKey(coldKey);
  if (keyHash !== plan.poolId) {
    throw new PoolRegistrationError(`That key's hash is ${keyHash}, not the pool id ${plan.poolId}.`);
  }
  return plan.tx.sign.withWallet().sign.withPrivateKey(privateKey).complete();
}
