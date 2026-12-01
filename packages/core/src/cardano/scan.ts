import type { UTxO } from '@lucid-evolution/lucid';
import { NetworkError } from '../types/errors.js';
import { blockfrostUtxoToUtxo, fetchUtxosWithUnit, type BlockfrostUtxo } from './blockfrost.js';
import { usesKupmios } from './network.js';
import type { CardanoSession } from './session.js';

/**
 * One output found by a scan: its reference and inline datum, read without
 * building the full UTxO, which on Blockfrost can cost a request of its own.
 */
export interface ScannedOutput {
  readonly txHash: string;
  readonly outputIndex: number;
  /** Inline datum, CBOR hex, or null when the output has none. */
  readonly datum: string | null;
  /** The spendable UTxO, reference script included. */
  readonly resolve: () => Promise<UTxO>;
}

/**
 * Every output at `address` holding `unit`.
 *
 * On Blockfrost the pages are read raw and in parallel (see
 * `fetchUtxosWithUnit`), so a scan over thousands of registrations stays fast
 * and only the outputs a caller keeps are converted. Kupo answers a whole
 * address in one request, so Lucid's own provider does there.
 */
export async function scanUtxosWithUnit(
  session: CardanoSession,
  address: string,
  unit: string,
): Promise<ScannedOutput[]> {
  if (usesKupmios(session.config)) {
    let utxos: UTxO[];
    try {
      utxos = await session.lucid.utxosAtWithUnit(address, unit);
    } catch (err) {
      throw new NetworkError(`Could not read ${address} from Kupo at ${session.config.kupoUrl}.`, err);
    }
    return utxos.map((utxo) => ({
      txHash: utxo.txHash,
      outputIndex: utxo.outputIndex,
      datum: utxo.datum ?? null,
      resolve: async () => utxo,
    }));
  }
  const rows = await fetchUtxosWithUnit(session.config, address, unit);
  return rows.map((row) => ({
    txHash: row.tx_hash,
    outputIndex: row.output_index,
    datum: row.inline_datum,
    resolve: () => blockfrostRowUtxo(session, row),
  }));
}

/**
 * The spendable UTxO for a Blockfrost row. One carrying a reference script goes
 * through Lucid, which fetches the script the fee depends on.
 *
 * Lucid answers a failed lookup with nothing rather than an error, so a missing
 * answer throws: reading it as "not there" would let a caller act as if the
 * output did not exist, `register` minting a second registration for one.
 */
async function blockfrostRowUtxo(session: CardanoSession, row: BlockfrostUtxo): Promise<UTxO> {
  if (!row.reference_script_hash) return blockfrostUtxoToUtxo(row);
  const [utxo] = await session.lucid.utxosByOutRef([
    { txHash: row.tx_hash, outputIndex: row.output_index },
  ]);
  if (!utxo) throw new NetworkError(`Could not read ${row.tx_hash}#${row.output_index} from Blockfrost. Try again.`);
  return utxo;
}
