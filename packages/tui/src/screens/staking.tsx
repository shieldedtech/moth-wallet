// Staking & rewards screen — Midnight block rewards, ADA delegation, NIGHT
// staking delegation locks, and registering a pool as a block producer.
//
// Presentational only, like cardano.tsx: every side effect is a prop, so the
// screen renders in a test without a chain behind it. What to show and offer
// is decided in staking-model.ts.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import Spinner from 'ink-spinner';
import { SectionHeader } from '../components/SectionHeader.js';
import { HelpFooter, type HelpHint } from '../components/HelpFooter.js';
import {
  availableActions,
  formatSixDecimals,
  lockState,
  locksFor,
  parsePoolInput,
  parseSixDecimals,
  yesNo,
  type ActionItem,
  type LockView,
  type PoolView,
  type StakingAction,
  type StakingOverview,
} from './staking-model.js';

export type StakingActionResult = { success: true; txHash: string } | { success: false; error: string };

/**
 * A pool registration built and waiting for the pool's cold key. The unsigned
 * transaction is already written to `envelopePath`, for anyone who would
 * rather sign it on an offline machine.
 */
export interface PreparedPoolRegistration {
  readonly rows: ReadonlyArray<readonly [string, string]>;
  readonly envelopePath: string;
  readonly submit: (coldKey: string) => Promise<StakingActionResult>;
}

export interface PoolRegistrationInput {
  readonly pool: string;
  readonly signaturesPath: string;
  /** STARs. */
  readonly fixedCost: bigint;
  /** Blank for this wallet's. */
  readonly rewardAddress?: string;
}

interface StakingProps {
  /** No Cardano account or no Midnight keys: nothing here applies. */
  unavailableReason?: string;
  /** The account is fine but the Cardano chain cannot be read. */
  chainUnavailableReason?: string;
  loadOverview: () => Promise<StakingOverview>;
  /** Rejects where pools cannot be listed; the screen then asks for a pool id instead. */
  loadPools: () => Promise<readonly PoolView[]>;
  onClaim: (amount?: bigint) => Promise<StakingActionResult>;
  onDelegate: (pool: string) => Promise<StakingActionResult>;
  onUndelegate: () => Promise<StakingActionResult>;
  onWithdraw: () => Promise<StakingActionResult>;
  onLock: (pool: string, cnight: bigint, rewardAddress?: string) => Promise<StakingActionResult>;
  onUnbond: (ref: string) => Promise<StakingActionResult>;
  onUnlock: (ref: string) => Promise<StakingActionResult>;
  onPreparePoolRegistration: (input: PoolRegistrationInput) => Promise<PreparedPoolRegistration>;
  onPreparePoolDeregistration: (pool: string) => Promise<PreparedPoolRegistration>;
  onBack: () => void;
}

/** One question of a form: its prompt and how to read the answer. */
interface Field {
  readonly key: string;
  readonly prompt: string;
  readonly hint?: string;
  /** The error to show, or undefined when the answer is acceptable. */
  readonly check: (value: string) => string | undefined;
}

type FormAction = 'claim' | 'lock' | 'registerPool' | 'deregisterPool' | 'delegate';

type Mode =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'overview'; overview: StakingOverview }
  | { kind: 'pickPool'; action: 'delegate' | 'lock'; overview: StakingOverview; pools: readonly PoolView[] }
  | { kind: 'pickLock'; action: 'unbond' | 'unlock'; overview: StakingOverview; locks: readonly LockView[] }
  | { kind: 'form'; action: FormAction; overview: StakingOverview; fields: readonly Field[]; step: number; values: Record<string, string> }
  | { kind: 'confirm'; label: string; overview: StakingOverview; rows: ReadonlyArray<readonly [string, string]>; note?: string; run: () => Promise<StakingActionResult> }
  | { kind: 'preparing'; label: string }
  | { kind: 'cold'; label: string; overview: StakingOverview; prepared: PreparedPoolRegistration }
  | { kind: 'processing'; label: string }
  | { kind: 'result'; label: string; result: StakingActionResult };

const POOL_FIELD: Field = {
  key: 'pool',
  prompt: 'Pool: pool1… or its cold key hash in hex',
  check: (v) => (parsePoolInput(v) ? undefined : 'Expected pool1… or 56 hex characters.'),
};

const AMOUNT = (key: string, prompt: string, hint: string): Field => ({
  key,
  prompt,
  hint,
  check: (v) => (parseSixDecimals(v) === null ? 'Enter an amount with at most 6 decimal places, or leave blank.' : undefined),
});

const REWARD_ADDRESS_FIELD: Field = {
  key: 'rewardAddress',
  prompt: 'Midnight address paid the rewards: mn_addr… or 32 bytes hex',
  hint: 'Leave blank for this wallet.',
  check: () => undefined,
};

function shorten(value: string, head = 12, tail = 8): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

const lovelaceToAda = formatSixDecimals;

export function Staking(props: StakingProps) {
  const { unavailableReason, chainUnavailableReason, onBack } = props;
  const [mode, setMode] = useState<Mode>({ kind: 'loading' });
  const [cursor, setCursor] = useState(0);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | undefined>();

  // The loaders arrive as inline arrows; refs keep the effects from re-running on every render (see cardano.tsx).
  const loadOverviewRef = useRef(props.loadOverview);
  loadOverviewRef.current = props.loadOverview;

  const refresh = useCallback(async () => {
    setMode({ kind: 'loading' });
    try {
      setMode({ kind: 'overview', overview: await loadOverviewRef.current() });
    } catch (err) {
      setMode({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  useEffect(() => {
    if (unavailableReason || chainUnavailableReason) return;
    void refresh();
  }, [refresh, unavailableReason, chainUnavailableReason]);

  const startForm = (action: FormAction, overview: StakingOverview, fields: readonly Field[], values: Record<string, string> = {}) => {
    setInput('');
    setInputError(undefined);
    setMode({ kind: 'form', action, overview, fields, step: 0, values });
  };

  const run = async (label: string, fn: () => Promise<StakingActionResult>) => {
    setMode({ kind: 'processing', label });
    setMode({ kind: 'result', label, result: await fn() });
  };

  const prepare = async (label: string, overview: StakingOverview, fn: () => Promise<PreparedPoolRegistration>) => {
    setMode({ kind: 'preparing', label });
    try {
      const prepared = await fn();
      setInput('');
      setInputError(undefined);
      setMode({ kind: 'cold', label, overview, prepared });
    } catch (err) {
      setMode({ kind: 'result', label, result: { success: false, error: err instanceof Error ? err.message : String(err) } });
    }
  };

  const pickPoolThen = async (action: 'delegate' | 'lock', overview: StakingOverview) => {
    setMode({ kind: 'preparing', label: 'Reading pools' });
    try {
      const pools = await props.loadPools();
      setCursor(0);
      setMode({ kind: 'pickPool', action, overview, pools });
    } catch {
      // Pools cannot be listed here (a Blockfrost network); ask for one instead.
      startForm(action, overview, action === 'lock' ? [POOL_FIELD, ...lockFields()] : [POOL_FIELD]);
    }
  };

  const lockFields = (): Field[] => [
    AMOUNT('cnight', 'cNIGHT to lock', 'Leave blank to lock none: the lock then only names where your ADA delegation is paid.'),
    REWARD_ADDRESS_FIELD,
  ];

  /** The form is complete: confirm or prepare what it asked for. */
  const finishForm = (action: FormAction, overview: StakingOverview, values: Record<string, string>) => {
    const reward = values.rewardAddress?.trim() || undefined;
    switch (action) {
      case 'claim': {
        const amount = parseSixDecimals(values.amount ?? '') || undefined;
        setMode({
          kind: 'confirm', label: 'Claim rewards', overview,
          rows: [['Claim', amount ? `${formatSixDecimals(amount)} NIGHT` : 'everything claimable']],
          note: 'A claim pays no fee. The NIGHT arrives as an unshielded output.',
          run: () => props.onClaim(amount),
        });
        return;
      }
      case 'delegate': {
        const pool = parsePoolInput(values.pool!)!;
        setMode({
          kind: 'confirm', label: 'Delegate ADA', overview,
          rows: [['Pool', pool]],
          note: 'Counts from the stake snapshot Cardano takes at the next epoch boundary.',
          run: () => props.onDelegate(pool),
        });
        return;
      }
      case 'lock': {
        const pool = parsePoolInput(values.pool!)!;
        const cnight = parseSixDecimals(values.cnight ?? '') ?? 0n;
        setMode({
          kind: 'confirm', label: 'Lock', overview,
          rows: [
            ['Pool', pool],
            ['cNIGHT', cnight > 0n ? formatSixDecimals(cnight) : 'none (names where your ADA delegation is paid)'],
            ['Rewards to', reward ?? 'this wallet'],
          ],
          note: 'The lock holds a refundable ADA deposit. Midnight counts it from the snapshot four Cardano epochs on.',
          run: () => props.onLock(pool, cnight, reward),
        });
        return;
      }
      case 'registerPool':
        void prepare('Register pool', overview, () => props.onPreparePoolRegistration({
          pool: parsePoolInput(values.pool!)!,
          signaturesPath: values.signatures!.trim(),
          fixedCost: parseSixDecimals(values.fixedCost ?? '') ?? 0n,
          ...(reward ? { rewardAddress: reward } : {}),
        }));
        return;
      case 'deregisterPool':
        void prepare('Deregister pool', overview, () => props.onPreparePoolDeregistration(parsePoolInput(values.pool!)!));
    }
  };

  const submitForm = (value: string) => {
    if (mode.kind !== 'form') return;
    const field = mode.fields[mode.step]!;
    const error = field.check(value);
    if (error) {
      setInputError(error);
      return;
    }
    const values = { ...mode.values, [field.key]: value };
    setInput('');
    setInputError(undefined);
    if (mode.step + 1 < mode.fields.length) {
      setMode({ ...mode, step: mode.step + 1, values });
    } else {
      finishForm(mode.action, mode.overview, values);
    }
  };

  const submitColdKey = (value: string) => {
    if (mode.kind !== 'cold') return;
    if (!value.trim()) {
      setInputError('Paste the cold key, or press Esc to stop here and sign elsewhere.');
      return;
    }
    const { prepared, label } = mode;
    setInput('');
    void run(label, () => prepared.submit(value));
  };

  const chooseAction = (item: ActionItem, overview: StakingOverview) => {
    const locks = overview.locks ?? [];
    const delegation = 'error' in overview.delegation ? null : overview.delegation;
    switch (item.id as StakingAction) {
      case 'claim':
        startForm('claim', overview, [AMOUNT('amount', 'NIGHT to claim', 'Leave blank to claim everything.')]);
        return;
      case 'delegate':
      case 'lock':
        void pickPoolThen(item.id as 'delegate' | 'lock', overview);
        return;
      case 'unbond':
      case 'unlock':
        setCursor(0);
        setMode({ kind: 'pickLock', action: item.id as 'unbond' | 'unlock', overview, locks: locksFor(item.id as 'unbond' | 'unlock', locks) });
        return;
      case 'withdraw':
        setMode({
          kind: 'confirm', label: 'Withdraw Cardano rewards', overview,
          rows: [['Rewards', `${lovelaceToAda(delegation?.rewards ?? 0n)} ADA`]],
          run: props.onWithdraw,
        });
        return;
      case 'undelegate':
        setMode({
          kind: 'confirm', label: 'Undelegate', overview,
          rows: [['Delegated to', delegation?.poolId ?? 'no pool']],
          note: 'Withdraws any Cardano rewards and deregisters the stake key, refunding its deposit.',
          run: props.onUndelegate,
        });
        return;
      case 'registerPool':
        startForm('registerPool', overview, [
          POOL_FIELD,
          {
            key: 'signatures',
            prompt: "Path of the node's signatures file",
            hint: 'Written by `midnight-node night-registration-signatures`.',
            check: (v) => (v.trim() ? undefined : 'Enter the file path.'),
          },
          AMOUNT('fixedCost', 'Fixed cost, NIGHT per Cardano epoch', 'Leave blank for none.'),
          REWARD_ADDRESS_FIELD,
        ]);
        return;
      case 'deregisterPool':
        startForm('deregisterPool', overview, [POOL_FIELD]);
    }
  };

  useInput((key, k) => {
    if (unavailableReason || chainUnavailableReason) {
      if (k.escape) onBack();
      return;
    }
    switch (mode.kind) {
      case 'loading':
      case 'error':
        if (k.escape) onBack();
        else if (mode.kind === 'error' && (k.return || key === 'r')) void refresh();
        return;
      case 'overview': {
        const actions = availableActions(mode.overview);
        if (k.escape) { onBack(); return; }
        if (key === 'r') { void refresh(); return; }
        if (k.upArrow) { setCursor((i) => Math.max(0, i - 1)); return; }
        if (k.downArrow) { setCursor((i) => Math.min(actions.length - 1, i + 1)); return; }
        if (k.return) {
          const item = actions[Math.min(cursor, actions.length - 1)];
          if (item) chooseAction(item, mode.overview);
        }
        return;
      }
      case 'pickPool': {
        if (k.escape) { setCursor(0); setMode({ kind: 'overview', overview: mode.overview }); return; }
        if (k.upArrow) { setCursor((i) => Math.max(0, i - 1)); return; }
        if (k.downArrow) { setCursor((i) => Math.min(mode.pools.length - 1, i + 1)); return; }
        if (key === 'h') { startForm(mode.action, mode.overview, mode.action === 'lock' ? [POOL_FIELD, ...lockFields()] : [POOL_FIELD]); return; }
        if (k.return) {
          const pool = mode.pools[cursor];
          if (!pool) return;
          if (mode.action === 'delegate') finishForm('delegate', mode.overview, { pool: pool.poolId });
          else startForm('lock', mode.overview, lockFields(), { pool: pool.poolId });
        }
        return;
      }
      case 'pickLock': {
        if (k.escape) { setCursor(0); setMode({ kind: 'overview', overview: mode.overview }); return; }
        if (k.upArrow) { setCursor((i) => Math.max(0, i - 1)); return; }
        if (k.downArrow) { setCursor((i) => Math.min(mode.locks.length - 1, i + 1)); return; }
        if (k.return) {
          const lock = mode.locks[cursor];
          if (!lock) return;
          const unbond = mode.action === 'unbond';
          setMode({
            kind: 'confirm', label: unbond ? 'Unbond lock' : 'Unlock lock', overview: mode.overview,
            rows: [['Lock', lock.ref], ['Pool', lock.poolId], ['cNIGHT', formatSixDecimals(lock.cnight)], ['ADA', lovelaceToAda(lock.lovelace)]],
            note: unbond
              ? 'The lock stops counting at once and can be unlocked after the unbonding delay.'
              : "Its ADA and cNIGHT return to you; the pool's rewards for your stake go to escrow until another lock names an address.",
            run: () => (unbond ? props.onUnbond(lock.ref) : props.onUnlock(lock.ref)),
          });
        }
        return;
      }
      case 'form':
      case 'cold':
        if (k.escape) {
          setInput('');
          setInputError(undefined);
          setCursor(0);
          setMode({ kind: 'overview', overview: mode.overview });
        }
        return; // the text input owns the rest
      case 'confirm':
        if (k.escape) { setMode({ kind: 'overview', overview: mode.overview }); return; }
        if (k.return) void run(mode.label, mode.run);
        return;
      case 'preparing':
      case 'processing':
        // Not cancellable: a transaction may already be on its way.
        return;
      case 'result':
        setCursor(0);
        void refresh();
    }
  });

  const row = (label: string, value: React.ReactNode, color?: string) => (
    <Box key={label}>
      <Text dimColor>{label.padEnd(16)}</Text>
      {typeof value === 'string' ? <Text color={color}>{value}</Text> : value}
    </Box>
  );

  const renderOverview = (overview: StakingOverview) => {
    const { midnight, delegation, locks } = overview;
    const actions = availableActions(overview);
    const now = Date.now();
    return (
      <Box flexDirection="column">
        <Text bold>Midnight block rewards</Text>
        {'error' in midnight ? (
          <Text color="red">{midnight.error}</Text>
        ) : (
          <>
            {row('Claimable', `${formatSixDecimals(midnight.claimable)} NIGHT`, midnight.claimable > 0n ? 'green' : undefined)}
            {row('In escrow', midnight.escrow === null ? 'unknown' : `${formatSixDecimals(midnight.escrow)} NIGHT`,
              midnight.escrow ? 'yellow' : undefined)}
            {midnight.escrowNote && <Box><Text dimColor>{midnight.escrowNote}</Text></Box>}
            {row('Paid to', shorten(midnight.rewardAddress, 16, 8))}
          </>
        )}

        <Box marginTop={1}><Text bold>ADA delegation</Text></Box>
        {'error' in delegation ? (
          <Text color="red">{delegation.error}</Text>
        ) : (
          <>
            {row('Stake key', delegation.registered ? shorten(delegation.stakeAddress, 16, 8) : 'not registered')}
            {row('Pool', delegation.poolId ?? 'none')}
            {delegation.rewards > 0n && row('Cardano rewards', `${lovelaceToAda(delegation.rewards)} ADA`)}
          </>
        )}

        {locks !== null && (
          <Box marginTop={1} flexDirection="column">
            <Text bold>Delegation locks</Text>
            {locks.length === 0 ? (
              <Text dimColor>None. Without one, your ADA delegation's Midnight rewards are held in escrow.</Text>
            ) : (
              locks.map((l) => (
                <Box key={l.ref}>
                  <Text>{`${shorten(l.ref, 10, 4).padEnd(18)}`}</Text>
                  <Text dimColor>{`pool ${shorten(l.poolId, 8, 4)}  `}</Text>
                  <Text>{`${formatSixDecimals(l.cnight).padStart(10)} cNIGHT  `}</Text>
                  <Text color={lockState(l, now) === 'unlockable' ? 'green' : undefined} dimColor={lockState(l, now) !== 'unlockable'}>
                    {lockState(l, now)}
                  </Text>
                </Box>
              ))
            )}
          </Box>
        )}

        <Box marginTop={1} flexDirection="column">
          <Text bold>Actions</Text>
          {actions.map((a, i) => {
            const hi = i === Math.min(cursor, actions.length - 1);
            return (
              <Box key={a.id}>
                <Text color={hi ? 'cyan' : undefined} bold={hi}>{`${hi ? '› ' : '  '}${a.label.padEnd(17)}`}</Text>
                <Text dimColor>{a.description}</Text>
              </Box>
            );
          })}
        </Box>
      </Box>
    );
  };

  const body = () => {
    if (unavailableReason) {
      return (
        <Box flexDirection="column">
          <Text color="yellow">Staking and rewards are not available for this wallet.</Text>
          <Box marginTop={1}><Text dimColor>{unavailableReason}</Text></Box>
        </Box>
      );
    }
    if (chainUnavailableReason) {
      return (
        <Box flexDirection="column">
          <Text color="yellow">The Cardano chain cannot be read yet.</Text>
          <Box><Text dimColor>{chainUnavailableReason}</Text></Box>
        </Box>
      );
    }
    switch (mode.kind) {
      case 'loading':
        return <Box><Spinner type="dots" /><Text color="yellow"> Reading rewards, delegation and locks...</Text></Box>;
      case 'error':
        return (
          <Box flexDirection="column">
            <Text color="red">{mode.message}</Text>
            <Box marginTop={1}><Text dimColor>Press r or Enter to retry.</Text></Box>
          </Box>
        );
      case 'overview':
        return renderOverview(mode.overview);
      case 'pickPool':
        return (
          <Box flexDirection="column">
            <Text bold>{mode.action === 'delegate' ? 'Delegate to which pool?' : 'Lock for which pool?'}</Text>
            <Box marginTop={1} flexDirection="column">
              {mode.pools.length === 0 && <Text dimColor>No pools found; press h to enter one.</Text>}
              {mode.pools.length > 0 && (
                <Text dimColor>
                  {`  ${'pool'.padEnd(58)}${'margin'.padEnd(8)}${'fixed ADA'.padEnd(11)}${'fixed NIGHT'.padEnd(13)}${'on Cardano'.padEnd(12)}Midnight`}
                </Text>
              )}
              {mode.pools.map((p, i) => {
                const hi = i === cursor;
                const candidate = p.registeredOnCardano && p.admitted !== false;
                return (
                  <Box key={p.poolId}>
                    <Text color={hi ? 'cyan' : undefined} bold={hi}>{`${hi ? '› ' : '  '}${p.poolId.padEnd(58)}`}</Text>
                    <Text dimColor={!candidate}>
                      {`${p.margin.padEnd(8)}${lovelaceToAda(p.cost).padEnd(11)}${(p.fixedNight === null ? '-' : formatSixDecimals(p.fixedNight)).padEnd(13)}${yesNo(p.registeredOnCardano).padEnd(12)}${yesNo(p.admitted)}`}
                    </Text>
                  </Box>
                );
              })}
            </Box>
            <Box marginTop={1} flexDirection="column">
              <Text dimColor>fixed ADA: Cardano's, paid by ADA delegators there. fixed NIGHT: Midnight's, per Cardano epoch.</Text>
              <Text dimColor>The margin applies on both. Midnight: whether it admitted the pool's registration.</Text>
            </Box>
            {mode.action === 'lock' && (
              <Box marginTop={1}><Text dimColor>A lock needs a pool registered on Cardano for Midnight.</Text></Box>
            )}
          </Box>
        );
      case 'pickLock':
        return (
          <Box flexDirection="column">
            <Text bold>{mode.action === 'unbond' ? 'Unbond which lock?' : 'Unlock which lock?'}</Text>
            <Box marginTop={1} flexDirection="column">
              {mode.locks.map((l, i) => {
                const hi = i === cursor;
                return (
                  <Box key={l.ref}>
                    <Text color={hi ? 'cyan' : undefined} bold={hi}>{`${hi ? '› ' : '  '}${shorten(l.ref, 14, 6)}`}</Text>
                    <Text dimColor>{`  pool ${shorten(l.poolId, 8, 4)}, ${formatSixDecimals(l.cnight)} cNIGHT, ${lockState(l)}`}</Text>
                  </Box>
                );
              })}
            </Box>
          </Box>
        );
      case 'form': {
        const field = mode.fields[mode.step]!;
        return (
          <Box flexDirection="column">
            {Object.entries(mode.values).map(([k, v]) => row(k, v ? shorten(v, 20, 10) : '(blank)'))}
            <Box marginTop={Object.keys(mode.values).length ? 1 : 0}><Text bold>{field.prompt}</Text></Box>
            {field.hint && <Text dimColor>{field.hint}</Text>}
            <Box marginTop={1}>
              <Text>{'› '}</Text>
              <TextInput value={input} onChange={(v) => { setInput(v); setInputError(undefined); }} onSubmit={submitForm} />
            </Box>
            {inputError && <Box marginTop={1}><Text color="red">{inputError}</Text></Box>}
          </Box>
        );
      }
      case 'confirm':
        return (
          <Box flexDirection="column">
            <Text bold>{`Confirm: ${mode.label}`}</Text>
            <Box marginTop={1} flexDirection="column">{mode.rows.map(([k, v]) => row(k, v))}</Box>
            {mode.note && <Box marginTop={1}><Text dimColor>{mode.note}</Text></Box>}
          </Box>
        );
      case 'cold':
        return (
          <Box flexDirection="column">
            <Text bold>{`${mode.label}: sign with the pool's cold key`}</Text>
            <Box marginTop={1} flexDirection="column">{mode.prepared.rows.map(([k, v]) => row(k, v))}</Box>
            <Box marginTop={1} flexDirection="column">
              <Text dimColor>The unsigned transaction (cardano-cli envelope and JSON) is in</Text>
              <Text>{mode.prepared.envelopePath}</Text>
              <Text dimColor>To sign on an offline machine instead, press Esc and take that file there.</Text>
            </Box>
            <Box marginTop={1}><Text bold>Pool cold key: its hex, or the cborHex of cold.skey</Text></Box>
            <Box>
              <Text>{'› '}</Text>
              {/* Masked: a TUI sits in a terminal that may be shared or recorded. */}
              <TextInput value={input} mask="*" onChange={(v) => { setInput(v); setInputError(undefined); }} onSubmit={submitColdKey} />
            </Box>
            {inputError && <Box marginTop={1}><Text color="red">{inputError}</Text></Box>}
          </Box>
        );
      case 'preparing':
      case 'processing':
        return <Box><Spinner type="dots" /><Text color="yellow">{` ${mode.label}...`}</Text></Box>;
      case 'result':
        return mode.result.success ? (
          <Box flexDirection="column">
            <Text color="green">{`${mode.label}: submitted.`}</Text>
            <Box marginTop={1}><Text dimColor>{'Tx  '}</Text><Text>{mode.result.txHash}</Text></Box>
          </Box>
        ) : (
          <Box flexDirection="column">
            <Text color="red">{`${mode.label}: failed.`}</Text>
            <Box marginTop={1}><Text>{mode.result.error}</Text></Box>
          </Box>
        );
    }
  };

  const hints = (): HelpHint[] => {
    if (unavailableReason || chainUnavailableReason) return [{ key: 'esc', label: 'back' }];
    switch (mode.kind) {
      case 'overview':
        return [{ key: '↑↓', label: 'select' }, { key: 'enter', label: 'run' }, { key: 'r', label: 'refresh' }, { key: 'esc', label: 'back' }];
      case 'pickPool':
        return [{ key: '↑↓', label: 'select' }, { key: 'enter', label: 'choose' }, { key: 'h', label: 'enter a pool id' }, { key: 'esc', label: 'cancel' }];
      case 'pickLock':
        return [{ key: '↑↓', label: 'select' }, { key: 'enter', label: 'choose' }, { key: 'esc', label: 'cancel' }];
      case 'form':
        return [{ key: 'enter', label: 'continue' }, { key: 'esc', label: 'cancel' }];
      case 'cold':
        return [{ key: 'enter', label: 'sign and submit' }, { key: 'esc', label: 'stop; sign elsewhere' }];
      case 'confirm':
        return [{ key: 'enter', label: 'submit' }, { key: 'esc', label: 'cancel' }];
      case 'result':
        return [{ key: 'any', label: 'back to overview' }];
      case 'error':
        return [{ key: 'r', label: 'retry' }, { key: 'esc', label: 'back' }];
      default:
        return [];
    }
  };

  return (
    <Box flexDirection="column" paddingX={2}>
      <SectionHeader title="Staking & rewards" hint="NIGHT staking, ADA delegation, block rewards" />
      {body()}
      <HelpFooter hints={hints()} />
    </Box>
  );
}
