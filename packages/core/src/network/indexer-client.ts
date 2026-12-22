import { NetworkError } from '../types/errors.js';

export interface Block {
  hash: string;
  height: number;
  timestamp: number;
  protocolVersion: number;
}

export interface ContractAction {
  address: string;
  state: string;
  zswapState: string;
  entryPoint?: string;
  unshieldedBalances: Array<{ tokenType: string; amount: string }>;
  transaction: { hash: string; id: number };
  block: { hash: string; height: number };
}

export interface DustGenerationStatus {
  cardanoRewardAddress: string;
  dustAddress: string | null;
  registered: boolean;
  nightBalance: string;
  generationRate: string;
  maxCapacity: string;
  currentCapacity: string;
}

/**
 * One registration the indexer has ingested for a Cardano stake key.
 *
 * `valid` is the field that matters: it separates "the bridge has not seen the
 * registration" (no entry at all) from "the bridge saw it and rejected it"
 * (entry with valid=false). `dustGenerationStatus` collapses both into zeros,
 * which makes a rejected registration indistinguishable from an unobserved one
 * — and the wait for finality is twelve hours, so the difference is expensive.
 */
export interface DustRegistrationRecord {
  readonly dustAddress: string | null;
  readonly valid: boolean;
  readonly nightBalance: string;
  readonly generationRate: string;
  readonly maxCapacity: string;
  readonly currentCapacity: string;
  readonly utxoTxHash: string;
  readonly utxoOutputIndex: number;
}

export interface DustGenerations {
  readonly cardanoRewardAddress: string;
  readonly registrations: readonly DustRegistrationRecord[];
}

export interface TransactionInfo {
  id: number;
  hash: string;
  protocolVersion: number;
  raw: string;
  block: Block;
}

export class IndexerClient {
  private url: string;

  constructor(url: string) {
    this.url = url;
  }

  async getBlock(offset?: { hash?: string; height?: number }): Promise<Block | null> {
    const query = `
      query ($offset: BlockOffset) {
        block(offset: $offset) {
          hash height timestamp protocolVersion
        }
      }
    `;
    const result = await this.query<{ block: Block | null }>(query, { offset: offset ?? null });
    return result.block;
  }

  /** First-block (height 0) hash as 64 lowercase hex digits (MIP-0042 chain identity). */
  async getGenesisHash(): Promise<string> {
    const result = await this.query<{ block: { hash?: unknown } | null }>(
      '{ block(offset: { height: 0 }) { hash } }',
      {},
    );
    const hash = result.block?.hash;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash)) {
      throw new NetworkError(`Indexer at ${this.url} returned no valid first-block hash`);
    }
    return hash.toLowerCase();
  }

  /**
   * Size of the DUST generation tree after the block at `height`, or null when the
   * block is unknown or the indexer predates the field (4.2). Its own query, so an
   * indexer without the field cannot break `getBlock`.
   */
  async getDustGenerationEndIndex(height: number): Promise<number | null> {
    try {
      const result = await this.query<{ block: { dustGenerationEndIndex: number | null } | null }>(
        `query ($offset: BlockOffset) { block(offset: $offset) { dustGenerationEndIndex } }`,
        { offset: { height } },
      );
      const size = result.block?.dustGenerationEndIndex;
      return typeof size === 'number' ? size : null;
    } catch {
      return null;
    }
  }

  async getTransactions(offset: { hash?: string; identifier?: string }): Promise<TransactionInfo[]> {
    const query = `
      query ($offset: TransactionOffset!) {
        transactions(offset: $offset) {
          id hash protocolVersion raw
          block { hash height timestamp protocolVersion }
        }
      }
    `;
    const result = await this.query<{ transactions: TransactionInfo[] }>(query, { offset });
    return result.transactions;
  }

  async getContractAction(
    address: string,
    offset?: { blockOffset?: { hash?: string; height?: number }; transactionOffset?: { hash?: string } },
  ): Promise<ContractAction | null> {
    const query = `
      query ($address: HexEncoded!, $offset: ContractActionOffset) {
        contractAction(address: $address, offset: $offset) {
          address state zswapState
          ... on ContractCall { entryPoint }
          unshieldedBalances { tokenType amount }
          transaction { hash }
          ... on ContractDeploy { transaction { hash } }
          ... on ContractCall { transaction { hash } deploy { address } }
        }
      }
    `;
    const result = await this.query<{ contractAction: ContractAction | null }>(query, {
      address,
      offset: offset ?? null,
    });
    return result.contractAction;
  }

  /**
   * Registrations the indexer holds for these reward addresses, with the
   * per-registration `valid` flag `dustGenerationStatus` does not expose.
   */
  async getDustGenerations(cardanoRewardAddresses: string[]): Promise<DustGenerations[]> {
    const query = `
      query ($addresses: [CardanoRewardAddress!]!) {
        dustGenerations(cardanoRewardAddresses: $addresses) {
          cardanoRewardAddress
          registrations {
            dustAddress valid nightBalance generationRate
            maxCapacity currentCapacity utxoTxHash utxoOutputIndex
          }
        }
      }
    `;
    const result = await this.query<{ dustGenerations: DustGenerations[] }>(query, {
      addresses: cardanoRewardAddresses,
    });
    return result.dustGenerations;
  }

  async getDustGenerationStatus(cardanoRewardAddresses: string[]): Promise<DustGenerationStatus[]> {
    const query = `
      query ($addresses: [CardanoRewardAddress!]!) {
        dustGenerationStatus(cardanoRewardAddresses: $addresses) {
          cardanoRewardAddress dustAddress registered
          nightBalance generationRate maxCapacity currentCapacity
        }
      }
    `;
    const result = await this.query<{ dustGenerationStatus: DustGenerationStatus[] }>(query, {
      addresses: cardanoRewardAddresses,
    });
    return result.dustGenerationStatus;
  }

  /** Whether the Cardano stake key behind `cardanoRewardAddress` is registered
   *  to generate DUST to `dustAddress` (bech32m). */
  async stakeKeyGeneratesTo(cardanoRewardAddress: string, dustAddress: string): Promise<boolean> {
    const statuses = await this.getDustGenerationStatus([cardanoRewardAddress]);
    return statuses.some((status) => status.registered && status.dustAddress === dustAddress);
  }

  async connect(viewingKey: string): Promise<string> {
    const query = `mutation ($viewingKey: ViewingKey!) { connect(viewingKey: $viewingKey) }`;
    const result = await this.query<{ connect: string }>(query, { viewingKey });
    return result.connect;
  }

  async disconnect(sessionId: string): Promise<void> {
    const query = `mutation ($sessionId: HexEncoded!) { disconnect(sessionId: $sessionId) }`;
    await this.query(query, { sessionId });
  }

  private async query<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new NetworkError(`Indexer request failed: HTTP ${response.status}`);
      }

      const json = await response.json() as Record<string, unknown>;

      // SR-002: Validate GraphQL response structure before acting on data
      if (typeof json !== 'object' || json === null) {
        throw new NetworkError('Indexer response is not a valid JSON object');
      }
      const errors = json.errors as Array<{ message: string }> | undefined;
      if (Array.isArray(errors) && errors.length > 0) {
        throw new NetworkError(`Indexer error: ${errors[0]?.message ?? 'unknown'}`);
      }
      if (!('data' in json)) {
        throw new NetworkError('Indexer response missing data field');
      }
      return json.data as T;
    } catch (err) {
      if (err instanceof NetworkError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new NetworkError(`Indexer timeout after 10s to ${this.url}`);
      }
      throw new NetworkError(`Indexer query failed: ${err}`, err);
    } finally {
      clearTimeout(timeout);
    }
  }
}
