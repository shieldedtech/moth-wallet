import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { serverProver, SUPPORTED_NETWORKS } from '@shieldedtech/moth-wallet';
import { isCardanoApiUrlAllowed } from '@shieldedtech/moth-wallet/cardano/network';
import type { NetworkState } from '../types.js';
import type { NetworkOverrides } from '../settings.js';
import { SectionHeader } from '../components/SectionHeader.js';
import { HelpFooter, type HelpHint } from '../components/HelpFooter.js';
import type { CardanoSettingsPatch, CardanoSettingsView } from '../cardano-settings.js';

export type { CardanoSettingsPatch, CardanoSettingsView } from '../cardano-settings.js';

interface NetworkProps {
  network: NetworkState;
  onSwitch: (networkId: string) => void;
  onSaveOverrides: (networkId: string, overrides: NetworkOverrides) => void;
  /**
   * Cardano config, or null while it loads (or if it failed to). The section
   * renders its own unavailable line rather than disappearing — a section that
   * is sometimes absent is harder to find than one that says why it is empty.
   */
  cardano: CardanoSettingsView | null;
  onSaveCardano: (patch: CardanoSettingsPatch) => void;
  onBack: () => void;
}




const NETWORKS: readonly string[] = SUPPORTED_NETWORKS;

type UrlField = 'nodeUrl' | 'indexerUrl' | 'proofServerUrl';

const ENDPOINT_ROWS: { field: Exclude<UrlField, 'proofServerUrl'>; label: string }[] = [
  { field: 'nodeUrl', label: 'Node' },
  { field: 'indexerUrl', label: 'Indexer' },
];

type SettingRow =
  | { kind: 'url'; field: UrlField; label: string }
  | { kind: 'prover'; label: string };

type CardanoRow =
  | { kind: 'cardanoNetwork'; label: string }
  | { kind: 'blockfrostUrl'; label: string }
  | { kind: 'blockfrost'; label: string };

const CARDANO_ROWS: CardanoRow[] = [
  { kind: 'cardanoNetwork', label: 'Cardano' },
  { kind: 'blockfrostUrl', label: 'API URL' },
  { kind: 'blockfrost', label: 'API key' },
];

export function Network({ network, onSwitch, onSaveOverrides, cardano, onSaveCardano, onBack }: NetworkProps) {
  const networkCount = NETWORKS.length;
  const settingRows: SettingRow[] = [
    ...ENDPOINT_ROWS.map((row): SettingRow => ({ kind: 'url', ...row })),
    { kind: 'prover', label: 'Proving' },
    ...(network.proverType === 'server'
      ? [{ kind: 'url', field: 'proofServerUrl', label: 'Proof URL' } satisfies SettingRow]
      : []),
  ];
  const cardanoRows = CARDANO_ROWS;
  const itemCount = networkCount + settingRows.length + cardanoRows.length;

  const [highlighted, setHighlighted] = useState(() => {
    const active = NETWORKS.indexOf(network.id);
    return active >= 0 ? active : 0;
  });
  const [editField, setEditField] = useState<UrlField | 'blockfrost' | 'blockfrostUrl' | null>(null);
  const [editValue, setEditValue] = useState('');
  const [message, setMessage] = useState('');
  const [messageIsError, setMessageIsError] = useState(false);
  const say = (text: string, isError = false) => { setMessage(text); setMessageIsError(isError); };
  // Rows for settings that need a Cardano pair. Without one there is nothing
  // for a URL or key to apply to, so they say so instead of opening an editor.
  const hasCardano = Boolean(cardano?.effectiveNetwork);

  const isNetworkRow = highlighted < networkCount;
  const settingIndex = highlighted - networkCount;
  const settingRow = isNetworkRow || settingIndex >= settingRows.length
    ? null
    : settingRows[settingIndex] ?? null;
  const cardanoIndex = settingIndex - settingRows.length;
  const cardanoRow = cardanoIndex >= 0 ? cardanoRows[cardanoIndex] ?? null : null;

  useInput((input, key) => {
    if (key.escape) {
      if (editField) { setEditField(null); return; }
      onBack();
      return;
    }
    if (editField) return; // text input handles its own keys
    if (key.upArrow) {
      setHighlighted(i => (i <= 0 ? itemCount - 1 : i - 1));
      return;
    }
    if (key.downArrow) {
      setHighlighted(i => (i >= itemCount - 1 ? 0 : i + 1));
      return;
    }
    if (key.return) {
      if (isNetworkRow) {
        const target = NETWORKS[highlighted];
        if (target !== network.id) {
          onSwitch(target);
          say(`Switched to ${target}`);
        }
      } else if (settingRow?.kind === 'prover') {
        const proverType = network.proverType === 'server' ? 'wasm' : 'server';
        onSaveOverrides(
          network.id,
          { prover: proverType === 'wasm' ? { type: 'wasm' } : serverProver(network.proofServerUrl) },
        );
        say(`Proving set to ${proverType === 'wasm' ? 'local WASM' : 'proof server'}`);
      } else if (settingRow?.kind === 'url') {
        setEditValue(network[settingRow.field]);
        setEditField(settingRow.field);
        say('');
      } else if (cardanoRow?.kind === 'cardanoNetwork') {
        // Not editable. The pairing is derived from the Midnight network above;
        // choosing them separately is how cNIGHT ends up registered on a chain
        // the Midnight side never reads.
        say('Cardano network follows the Midnight network above');
      } else if (cardanoRow && !hasCardano) {
        say(`${network.id} has no Cardano network, so there is nothing to set`);
      } else if (cardanoRow?.kind === 'blockfrostUrl') {
        // Pre-filled, unlike the key: a URL is not a secret, and editing the
        // one in effect is easier than retyping it.
        setEditValue(cardano?.blockfrostUrl ?? '');
        setEditField('blockfrostUrl');
        say('');
      } else if (cardanoRow?.kind === 'blockfrost') {
        // Always starts empty. Pre-filling would mean reading the stored
        // credential back out to put it on screen, which is the one thing this
        // row is careful not to do.
        setEditValue('');
        setEditField('blockfrost');
        say('');
      }
      return;
    }
  });

  const saveEdit = () => {
    if (!editField) return;
    if (editField === 'blockfrost') {
      const value = editValue.trim();
      // An empty submit is "I changed my mind", not "clear it" — clearing a
      // credential by pressing Enter on a blank field is too easy to do by
      // accident, and there is no undo.
      if (value === '') {
        say('Cardano API key unchanged');
      } else {
        onSaveCardano({ blockfrostProjectId: value });
        say(cardano?.blockfrostProjectIdEnv
          ? `Cardano API key saved, but ${cardano.blockfrostProjectIdEnv} is set and takes precedence`
          : `Cardano API key saved for ${cardano?.effectiveNetwork}`);
      }
      setEditValue('');
      setEditField(null);
      return;
    }
    if (editField === 'blockfrostUrl') {
      const value = editValue.trim();
      // Unlike the key, an empty URL has an obvious meaning and an easy undo:
      // go back to the default.
      if (value === '') {
        onSaveCardano({ blockfrostUrl: null });
        say(`Cardano API URL reset to the default for ${cardano?.effectiveNetwork}`);
      } else if (!isCardanoApiUrlAllowed(value)) {
        // Keep the editor open with the value, so a typo is a fix, not a retype.
        say('The Cardano API URL must be https:// (http:// only for localhost or 127.0.0.1)', true);
        return;
      } else if (value === cardano?.blockfrostUrl) {
        say('Cardano API URL unchanged');
      } else {
        onSaveCardano({ blockfrostUrl: value });
        say(cardano?.blockfrostUrlEnv
          ? `Cardano API URL saved, but ${cardano.blockfrostUrlEnv} is set and takes precedence`
          : `Cardano API URL saved for ${cardano?.effectiveNetwork}`);
      }
      setEditField(null);
      return;
    }
    const overrides: NetworkOverrides = editField === 'proofServerUrl'
      ? { prover: serverProver(editValue) }
      : { [editField]: editValue };
    onSaveOverrides(network.id, overrides);
    say(`Saved ${editField}`);
    setEditField(null);
  };

  const hints = (): HelpHint[] => {
    if (editField) {
      return [
        { key: 'Enter', label: 'save' },
        { key: 'ESC', label: 'cancel' },
      ];
    }
    const out: HelpHint[] = [{ key: '↑/↓', label: 'select' }];
    if (isNetworkRow) {
      const target = NETWORKS[highlighted];
      if (target !== network.id) out.push({ key: 'Enter', label: 'switch' });
    } else if (settingRow?.kind === 'prover') {
      out.push({ key: 'Enter', label: 'toggle' });
    } else {
      out.push({ key: 'Enter', label: 'edit' });
    }
    out.push({ key: 'ESC', label: 'back' });
    return out;
  };

  return (
    <Box flexDirection="column" padding={1}>
      <SectionHeader title="Network Configuration" />
      <Box flexDirection="column" paddingLeft={2}>
        <Box>
          <Text>Status: </Text>
          <Text color={network.connected ? 'green' : 'red'}>
            {network.connected ? `Connected (block ${network.blockHeight})` : 'Disconnected'}
          </Text>
        </Box>

        <Box marginTop={1} flexDirection="column">
          <Text bold>Networks</Text>
          {NETWORKS.map((id, i) => {
            const isHi = i === highlighted;
            const isActive = id === network.id;
            return (
              <Box key={id}>
                <Text color={isHi ? 'cyan' : (isActive ? 'cyan' : undefined)} bold={isHi}>
                  {isHi ? '› ' : '  '}{id}{isActive ? ' ← active' : ''}
                </Text>
              </Box>
            );
          })}
        </Box>

        <Box marginTop={1} flexDirection="column">
          <Text bold>Endpoints ({network.id})</Text>
          {settingRows.map((row, i) => {
            const idx = networkCount + i;
            const isHi = idx === highlighted;
            const editing = row.kind === 'url' && editField === row.field;
            return (
              <Box key={row.kind === 'url' ? row.field : row.kind} flexDirection="column">
                <Box>
                  <Text color={isHi ? 'cyan' : undefined} bold={isHi}>
                    {isHi ? '› ' : '  '}{row.label.padEnd(9)}
                  </Text>
                  {!editing && (
                    <Text dimColor>
                      {row.kind === 'prover'
                        ? (network.proverType === 'wasm' ? 'WASM (local)' : 'Proof server')
                        : network[row.field]}
                    </Text>
                  )}
                </Box>
                {editing && row.kind === 'url' && (
                  <Box paddingLeft={11}>
                    <TextInput value={editValue} onChange={setEditValue}
                      onSubmit={saveEdit} placeholder="https://..." />
                  </Box>
                )}
              </Box>
            );
          })}
        </Box>

        <Box marginTop={1} flexDirection="column">
          <Text bold>Cardano (cNIGHT)</Text>
          {cardanoRows.map((row, i) => {
            const idx = networkCount + settingRows.length + i;
            const isHi = idx === highlighted;
            const editing = row.kind !== 'cardanoNetwork' && editField === row.kind;
            return (
              <Box key={row.kind} flexDirection="column">
                <Box>
                  <Text color={isHi ? 'cyan' : undefined} bold={isHi}>
                    {isHi ? '› ' : '  '}{row.label.padEnd(9)}
                  </Text>
                  {!editing && row.kind === 'cardanoNetwork' && (
                    <Text dimColor>
                      {cardano?.effectiveNetwork
                        ? `${cardano.effectiveNetwork} (follows ${network.id})`
                        : `none for ${network.id}`}
                    </Text>
                  )}
                  {!editing && hasCardano && row.kind === 'blockfrostUrl' && (
                    <Text dimColor>
                      {cardano?.blockfrostUrl
                        ? `${cardano.blockfrostUrl} (${cardano.blockfrostUrlSource})`
                        : 'unavailable'}
                    </Text>
                  )}
                  {!editing && hasCardano && row.kind === 'blockfrost' && (
                    <Text color={cardano?.blockfrostProjectIdSet ? undefined : 'yellow'} dimColor={cardano?.blockfrostProjectIdSet}>
                      {cardano?.blockfrostProjectIdSet
                        ? `set (${cardano.blockfrostProjectIdSource})`
                        : 'not set — required to read Cardano'}
                    </Text>
                  )}
                </Box>
                {editing && row.kind === 'blockfrostUrl' && (
                  <Box paddingLeft={11}>
                    <TextInput value={editValue} onChange={setEditValue}
                      onSubmit={saveEdit} placeholder="empty for the default" />
                  </Box>
                )}
                {editing && row.kind === 'blockfrost' && (
                  <Box paddingLeft={11}>
                    {/* Masked: this is a credential, and a TUI sits in a
                        terminal someone may be sharing or recording. */}
                    <TextInput value={editValue} onChange={setEditValue} mask="*"
                      onSubmit={saveEdit} placeholder="Cardano API key" />
                  </Box>
                )}
              </Box>
            );
          })}
          {cardano?.warnings.map((warning) => (
            <Box key={warning} marginTop={1}><Text color="yellow">{warning}</Text></Box>
          ))}
          <Box marginTop={1} flexDirection="column">
            <Text dimColor>Saved per Cardano network, shared with the CLI and daemon (~/.moth/config).</Text>
            <Text dimColor>The default URL is Demeter's: create a Blockfrost port at demeter.run for its API key.</Text>
            <Text dimColor>For blockfrost.io, set the URL to its endpoint for this network as well as the key.</Text>
            <Text dimColor>MOTH_BLOCKFROST_URL and MOTH_BLOCKFROST_PROJECT_ID (or their _MAINNET/_PREPROD/_PREVIEW forms) override what is saved here.</Text>
          </Box>
        </Box>

        <Box marginTop={1} flexDirection="column">
          <Text dimColor>The selected proving method is used for wallet and dApp transactions.</Text>
          <Text dimColor>WASM runs locally and is recommended for simple transactions, such as token transfers.</Text>
          <Text dimColor>Complex transactions, such as contract calls, require a proof server.</Text>
        </Box>

        {message && <Box marginTop={1}><Text color={messageIsError ? 'red' : 'green'}>{message}</Text></Box>}

        <HelpFooter hints={hints()} />
      </Box>
    </Box>
  );
}
