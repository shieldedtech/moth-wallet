// Which Cardano account signs, with which phrase, at which CIP-1852 index: the extension's
// lib/background/cardano-session.ts `requireCardano`, shared by the Cardano screens (main.ts)
// and the CIP-30 connector (connector.ts) so they cannot answer that question two ways.
import { resolveCardanoNetwork, type CardanoNetworkConfig } from '@shieldedtech/moth-wallet/cardano/network';
import { call, sessionOf } from './host';

export interface CardanoContext {
  readonly config: CardanoNetworkConfig;
  readonly mnemonic: string;
  readonly accountIndex: number;
  readonly account: { id: string; label: string; kind: 'derived' | 'imported' };
}

export function cardanoConfig(network: string, blockfrostProjectId?: string | null): CardanoNetworkConfig {
  return resolveCardanoNetwork(network, blockfrostProjectId ? { blockfrostProjectId } : {});
}

/** The active Cardano account of wallet `name` on Midnight `network`, and the key that signs for it. */
export async function cardanoContext(name: string, network: string, blockfrostProjectId?: string | null): Promise<CardanoContext> {
  const session = sessionOf(name);
  const { accounts, activeId } = await call('os/cardanoAccountList', { network, walletName: name });
  const account = accounts.find((a) => a.id === activeId) ?? accounts[0]!;
  let mnemonic: string | undefined;
  if (account.kind === 'imported') {
    mnemonic = session.cardanoImported.get(account.id);
    if (!mnemonic) throw new Error('This imported Cardano account is locked. Lock Moth and unlock it again.');
  } else {
    mnemonic = session.mnemonic;
    if (!mnemonic) {
      throw new Error('This wallet was imported from a seed, so it has no Cardano keys of its own. Import a Cardano account instead.');
    }
  }
  return {
    config: cardanoConfig(network, blockfrostProjectId),
    mnemonic,
    accountIndex: account.accountIndex,
    account: { id: account.id, label: account.label, kind: account.kind },
  };
}
