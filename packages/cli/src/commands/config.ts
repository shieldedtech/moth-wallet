import { Args } from '@oclif/core';
import { BaseCommand } from '../base-command.js';
import { assertNotMainnet } from '../mainnet-guard.js';
import { blockfrostProjectIdKey, blockfrostUrlKey } from '@shieldedtech/moth-wallet/cardano/config';
import { CARDANO_NETWORKS, isCardanoApiUrlAllowed } from '@shieldedtech/moth-wallet/cardano/network';

/**
 * Per-network Cardano API keys: `blockfrost-url-mainnet`,
 * `blockfrost-project-id-preprod` and so on. Each provider serves each network
 * at its own URL with its own key, so these win over the shared ones below.
 */
const CARDANO_PER_NETWORK_URL_KEYS = CARDANO_NETWORKS.map(blockfrostUrlKey);
const CARDANO_PER_NETWORK_ID_KEYS = CARDANO_NETWORKS.map(blockfrostProjectIdKey);

const ALLOWED_KEYS = [
  'default-network', 'prover', 'proof-server-url', 'node-url', 'indexer-url', 'check-matrix', 'matrix-url',
  // Cardano / cNIGHT. `blockfrost-project-id` is a credential: it is stored
  // here for convenience but never echoed back by `config get`, and
  // MOTH_BLOCKFROST_PROJECT_ID takes precedence for anyone who would rather
  // not have it on disk at all.
  // No 'cardano-network': the Cardano network is derived from the Midnight
  // one, because a mismatched pair registers on a chain the other never reads.
  'blockfrost-url', 'blockfrost-project-id', 'cnight-policy-id', 'cnight-asset-name',
  ...CARDANO_PER_NETWORK_URL_KEYS, ...CARDANO_PER_NETWORK_ID_KEYS,
];

/** Keys whose value `config get` must not print. */
const SECRET_KEYS = new Set(['blockfrost-project-id', ...CARDANO_PER_NETWORK_ID_KEYS]);

/** Keys holding a Cardano API URL, which must pass the https rule. */
const CARDANO_URL_KEYS = new Set(['blockfrost-url', ...CARDANO_PER_NETWORK_URL_KEYS]);

export default class Config extends BaseCommand {
  static override description = 'Get or set configuration values';

  // `action` is required. It was optional, declared ahead of a required `key`,
  // which @oclif/core rejects outright — with `action` absent a single argument
  // is ambiguous between an action and a key — so every invocation of this
  // command failed at spec validation and the body never ran (#53). Requiring it
  // changes no working behaviour, because nothing worked.
  static override args = {
    action: Args.string({ description: 'Action: get or set', required: true, options: ['get', 'set'] }),
    key: Args.string({ description: 'Configuration key', required: true }),
    value: Args.string({ description: 'Value to set (required for set)' }),
  };

  static override flags = {
    ...BaseCommand.baseFlags,
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(Config);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';

    if (!ALLOWED_KEYS.includes(args.key)) {
      this.outputError('INVALID_INPUT', `Unknown config key "${args.key}". Valid keys: ${ALLOWED_KEYS.join(', ')}`);
      this.exit(1);
      return;
    }

    const configKey = `config/${args.key}`;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    if (args.action === 'get') {
      const data = await this.storage.read(configKey);
      if (!data) {
        this.outputError('INVALID_INPUT', `Config key "${args.key}" is not set`);
        this.exit(1);
        return;
      }
      if (SECRET_KEYS.has(args.key)) {
        this.outputSuccess({ key: args.key, value: '(set)', secret: true });
        return;
      }
      this.outputSuccess({ key: args.key, value: decoder.decode(data) });
    } else {
      if (!args.value) {
        this.outputError('INVALID_INPUT', 'Value is required for set');
        this.exit(1);
        return;
      }
      // The second way mainnet can enter: stored, not passed. WalletManager falls
      // back to config.defaultNetwork for a wallet with no network of its own, so
      // a stored value reaches the same code paths without --network ever being
      // used. The flag guard cannot see this one.
      if (args.key === 'default-network') assertNotMainnet(args.value);

      if (args.key === 'prover' && args.value !== 'server' && args.value !== 'wasm') {
        this.outputError('INVALID_INPUT', 'Prover must be "server" or "wasm"');
        this.exit(1);
        return;
      }
      // Checked here as well as at load: a refused URL saved now would only
      // surface later, as Cardano quietly switching off everywhere.
      if (CARDANO_URL_KEYS.has(args.key) && !isCardanoApiUrlAllowed(args.value)) {
        this.outputError(
          'INVALID_INPUT',
          'The Cardano API URL must be an https:// URL (http:// only for localhost or 127.0.0.1).',
        );
        this.exit(1);
        return;
      }
      await this.storage.write(configKey, encoder.encode(args.value));
      // Same masking as `get`. The user typed this value, so echoing it reveals
      // nothing they do not know — but `config set -o json` output gets piped
      // into logs and CI transcripts, and a credential should not ride along.
      if (SECRET_KEYS.has(args.key)) {
        this.outputSuccess({ key: args.key, value: '(set)', secret: true });
        return;
      }
      this.outputSuccess({ key: args.key, value: args.value });
    }
  }
}
