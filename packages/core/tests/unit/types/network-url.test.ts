// URL scheme allow-list for network endpoints (CWE-918).
//
// Node, indexer and proof-server URLs are operator input, and the wallet
// fetches them. Without a scheme check, `file:///etc/passwd` or a `data:` URI
// is a request the wallet makes on someone else's behalf.
//
// SCOPE — this suite tests the allow-list, not its adoption. Two surfaces call
// it: `cli/src/base-command.ts` (getNetworkConfig, so CLI flags, MOTH_* vars
// and persisted config are covered) and `extension/lib/background/handlers.ts`
// (the custom-endpoint save path). Two are not, and a green run here says
// nothing about them:
//
//   - the TUI applies operator overrides in `useNetwork.ts` unvalidated;
//   - `extension/lib/background/settings.ts` re-reads persisted endpoints with
//     a `typeof === 'string'` check and does not re-check the scheme.
//
// The two rejection paths must stay distinguishable — a disallowed scheme is a
// configuration mistake the operator can fix, a malformed URL is a typo — so
// each is asserted on its message, not just on throwing.

import { describe, expect, it } from 'vitest';
import {
  validateNetworkUrl,
  validateNetworkConfig,
  serverProver,
  type NetworkConfig,
} from '../../../src/types/network.js';

describe('validateNetworkUrl allow-list', () => {
  it('accepts the four schemes the wallet actually speaks', () => {
    // http/https for the indexer and proof server, ws/wss for the node.
    expect(() => validateNetworkUrl('http://localhost:8088', 'Indexer URL')).not.toThrow();
    expect(() => validateNetworkUrl('https://indexer.devnet.midnight.network/api/v4/graphql', 'Indexer URL')).not.toThrow();
    expect(() => validateNetworkUrl('ws://localhost:9944', 'Node URL')).not.toThrow();
    expect(() => validateNetworkUrl('wss://rpc.preview.midnight.network', 'Node URL')).not.toThrow();
  });

  it('rejects file:, which would turn an endpoint into a local file read', () => {
    expect(() => validateNetworkUrl('file:///etc/passwd', 'Node URL')).toThrow(
      'Node URL: scheme "file:" not allowed. Use http, https, ws, or wss.',
    );
  });

  it('rejects ftp: and data:', () => {
    expect(() => validateNetworkUrl('ftp://example.com/x', 'Indexer URL')).toThrow('scheme "ftp:" not allowed');
    expect(() => validateNetworkUrl('data:text/plain,hello', 'Indexer URL')).toThrow('scheme "data:" not allowed');
  });

  it('rejects a malformed URL with a different message than a bad scheme', () => {
    // Both are rejections, but they mean different things to the operator, and
    // the caller-supplied label has to survive into both.
    expect(() => validateNetworkUrl('not a url', 'Proof server URL')).toThrow(
      'Proof server URL: invalid URL "not a url"',
    );
    expect(() => validateNetworkUrl('', 'Proof server URL')).toThrow('Proof server URL: invalid URL ""');
  });

  it('labels the failure with the endpoint that caused it', () => {
    // Three endpoints are validated in a row; without the label the operator
    // cannot tell which one they typed wrong.
    expect(() => validateNetworkUrl('file:///x', 'Node URL')).toThrow(/^Node URL:/);
    expect(() => validateNetworkUrl('file:///x', 'Indexer URL')).toThrow(/^Indexer URL:/);
  });
});

describe('validateNetworkConfig', () => {
  const good: NetworkConfig = {
    id: 'devnet',
    nodeUrl: 'ws://localhost:9944',
    indexerUrl: 'http://localhost:8088',
    prover: serverProver('http://localhost:6300'),
  };

  it('accepts a well-formed config', () => {
    expect(() => validateNetworkConfig(good)).not.toThrow();
  });

  it('rejects a bad node URL, naming it', () => {
    expect(() => validateNetworkConfig({ ...good, nodeUrl: 'file:///etc/passwd' })).toThrow(/^Node URL:/);
  });

  it('rejects a bad indexer URL, naming it', () => {
    expect(() => validateNetworkConfig({ ...good, indexerUrl: 'ftp://evil.example' })).toThrow(/^Indexer URL:/);
  });

  it('validates the proof-server URL through the resolved prover config', () => {
    expect(() => validateNetworkConfig({ ...good, prover: serverProver('file:///etc/passwd') })).toThrow(
      /^Proof server URL:/,
    );
  });

  it('validates the proof-server URL supplied in the legacy shape', () => {
    // proofServerUrl is the pre-prover-selection input shape. It is normalised
    // into a server prover before validation, so it must not skip the check.
    const legacy = {
      id: 'devnet',
      nodeUrl: 'ws://localhost:9944',
      indexerUrl: 'http://localhost:8088',
      proofServerUrl: 'file:///etc/passwd',
    } as NetworkConfig;

    expect(() => validateNetworkConfig(legacy)).toThrow(/^Proof server URL:/);
  });

  it('skips proof-server validation for a WASM prover, which has no URL', () => {
    expect(() => validateNetworkConfig({ ...good, prover: { type: 'wasm' } })).not.toThrow();
  });
});
