// In-process balance query. Spins up its own sync, waits for it to
// reach synced=true, reads the WalletBalances snapshot, and exits.
//
// This is the standalone counterpart to `moth wallet status` (which
// reads the same snapshot from a daemon-hosted facade). Use the
// daemon-mode version when a daemon is already running — it's
// instant. This command is for "no daemon, one-off check".

import {Flags} from '@oclif/core';
import {BaseCommand} from '../base-command.js';
import {getPassphrase} from '../adapters/passphrase.js';
import {
  unshieldedSplit,
  shieldedCoinRows,
  startWalletSync,
  NIGHT_TOKEN_ID,
  NIGHT_DENOMINATION,
  formatBalance,
  type SyncedWallet,
  type WalletBalances,
} from '@shieldedtech/moth-wallet';

interface BalanceResult {
  readonly wallet: string;
  readonly network: string;
  readonly synced: boolean;
  readonly balances: {
    readonly night: {
      readonly unshielded: string; // raw STARS
      readonly shielded: string; // raw STARS
      readonly total: string; // raw STARS
      readonly totalDecimal: string; // major units, formatted
      /**
       * What a transfer can actually use. The figures above count coins
       * reserved by transactions in flight, because dropping them would flash
       * the balance to zero mid-send — but the SDK spends from available coins
       * alone, so a wallet can report a balance it cannot spend (#72).
       */
      readonly unshieldedAvailable: string; // raw STARS
      readonly unshieldedReserved: string; // raw STARS
    };
    readonly dust: string; // raw SPECK
    /**
     * Where the DUST capacity comes from, or null when the wallet reports no
     * generation. `fromOtherSources` is generated to this wallet by NIGHT it
     * does not hold, such as cNIGHT registered on Cardano.
     */
    readonly dustGeneration: {
      readonly capacity: string; // raw SPECK
      readonly fromWalletNight: string; // raw SPECK
      readonly fromOtherSources: string; // raw SPECK
      readonly walletNightRegistered: string; // raw STARS
    } | null;
    readonly otherTokens: ReadonlyArray<{
      readonly tokenId: string;
      readonly type: 'unshielded' | 'shielded';
      readonly amount: string; // raw smallest units
    }>;
  };
  /**
   * Each shielded coin, with --coins. `nonce`, `type`, `value` and `mt_index` are the
   * QualifiedShieldedCoinInfo a circuit takes to spend it; a pending coin has no
   * `mt_index` because it is not in the commitment tree yet.
   */
  readonly shieldedCoins?: ReadonlyArray<{
    readonly type: string;
    readonly value: string; // raw smallest units
    readonly nonce: string | null;
    readonly mt_index: string | null;
    readonly commitment: string | null;
    readonly status: 'available' | 'pending';
  }>;
}

export default class Balance extends BaseCommand {
  static override description =
    "Show the wallet's NIGHT (shielded + unshielded), DUST, and any non-NIGHT token balances. Spins up its own sync, so first-call latency is the full sync time; subsequent calls share the on-disk cache and complete faster. Use `moth wallet status` instead when a daemon is already running for this wallet — that path is instant.";

  static override flags = {
    ...BaseCommand.baseFlags,
    'wait-timeout-ms': Flags.integer({
      description:
        'How long to wait for the sync to reach synced=true before reading balances. Default 5 minutes. After timeout the command emits whatever the latest snapshot showed (likely 0s if sync was still catching up) with synced=false.',
      default: 300_000,
    }),
    coins: Flags.boolean({
      description:
        'Also list each shielded coin with the fields a circuit needs to spend it (nonce, type, value, ' +
        'Merkle index), as a QualifiedShieldedCoinInfo.',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const {flags} = await this.parse(Balance);
    this.outputFormat = (flags.output as 'text' | 'json') ?? 'text';
    this.verbose = flags.verbose;

    const walletName = await this.resolveWalletName(flags);
    const passphrase = await getPassphrase();
    const wallet = await this.walletManager.unlock(walletName, passphrase);
    const network = await this.getNetworkConfig(flags.network, this.getNetworkOverrides(flags));

    process.stderr.write('Syncing wallet…\n');
    // Same instrument the extension uses, writing timings.json under the moth home. Off
    // unless enabled, so this costs one file read otherwise. Worth having here
    // in particular: a headless sync gives no other signal about where the time
    // went, and sync is the phase that takes it.
    await this.timings.record('marker', 'balance: sync start');
    const synced: SyncedWallet = await startWalletSync(
      wallet.walletKeys,
      network,
      (msg) => {
        this.log_verbose(`[sync] ${msg}`);
        void this.timings.record('sync', msg);
      },
      walletName,
      false,
      await this.syncBirthday(walletName, network.id),
    );

    try {
      await waitForSynced(synced, flags['wait-timeout-ms']);
      await this.timings.record('marker', 'balance: synced (balances readable)');

      const b = synced.balances;
      const unshNight = (b.unshielded[NIGHT_TOKEN_ID] ?? 0n) as bigint;
      const shNight = (b.shielded[NIGHT_TOKEN_ID] ?? 0n) as bigint;
      const totalNight = unshNight + shNight;

      const otherTokens: BalanceResult['balances']['otherTokens'][number][] = [];
      for (const [tokenId, amount] of Object.entries(b.unshielded)) {
        if (tokenId === NIGHT_TOKEN_ID) continue;
        otherTokens.push({tokenId, type: 'unshielded', amount: amount.toString()});
      }
      for (const [tokenId, amount] of Object.entries(b.shielded)) {
        if (tokenId === NIGHT_TOKEN_ID) continue;
        otherTokens.push({tokenId, type: 'shielded', amount: amount.toString()});
      }

      const split = unshieldedSplit(b.coins, NIGHT_TOKEN_ID);

      const result: BalanceResult = {
        wallet: walletName,
        network: network.id,
        synced: b.synced,
        balances: {
          night: {
            unshielded: unshNight.toString(),
            shielded: shNight.toString(),
            total: totalNight.toString(),
            totalDecimal: formatBalance(totalNight, NIGHT_DENOMINATION),
            unshieldedAvailable: split.available.toString(),
            unshieldedReserved: split.reserved.toString(),
          },
          dust: b.dust.toString(),
          dustGeneration: b.dustGeneration
            ? {
                capacity: b.dustGeneration.limit.toString(),
                fromWalletNight: b.dustGeneration.walletLimit.toString(),
                fromOtherSources: b.dustGeneration.externalLimit.toString(),
                walletNightRegistered: b.dustGeneration.registeredNight.toString(),
              }
            : null,
          otherTokens,
        },
        ...(flags.coins
          ? {
              shieldedCoins: shieldedCoinRows(b.coins).map((c) => ({
                ...c,
                value: c.value.toString(),
                mt_index: c.mt_index?.toString() ?? null,
              })),
            }
          : {}),
      };

      if (this.outputFormat === 'json') {
        this.outputSuccess(result);
        return;
      }

      this.log(`Wallet:  ${walletName}`);
      this.log(`Network: ${network.id}`);
      this.log(`Synced:  ${b.synced ? 'yes' : 'no (snapshot may be incomplete)'}`);
      this.log('');
      this.log('NIGHT:');
      this.log(`  unshielded: ${formatBalance(unshNight, NIGHT_DENOMINATION)}  (${unshNight.toString()} STARS)`);
      // Only when it matters. On a wallet with nothing reserved this line is
      // noise; on one that cannot spend what it shows, it is the whole story.
      if (split.reserved > 0n) {
        this.log(`    available:  ${formatBalance(split.available, NIGHT_DENOMINATION)}  ← what a transfer can use`);
        this.log(`    reserved:   ${formatBalance(split.reserved, NIGHT_DENOMINATION)}  (a transaction in flight holds these)`);
      }
      this.log(`  shielded:   ${formatBalance(shNight, NIGHT_DENOMINATION)}  (${shNight.toString()} STARS)`);
      this.log(`  total:      ${formatBalance(totalNight, NIGHT_DENOMINATION)}  (${totalNight.toString()} STARS)`);
      this.log('');
      this.log(`DUST:     ${b.dust.toString()} SPECK`);
      const generation = result.balances.dustGeneration;
      if (generation && generation.capacity !== '0') {
        this.log(`  capacity:           ${generation.capacity} SPECK`);
        this.log(`    from wallet NIGHT:  ${generation.fromWalletNight}  (${formatBalance(b.dustGeneration?.registeredNight ?? 0n, NIGHT_DENOMINATION)} NIGHT registered)`);
        this.log(`    from elsewhere:     ${generation.fromOtherSources}  (cNIGHT on Cardano, or NIGHT in another wallet)`);
      }
      if (otherTokens.length > 0) {
        this.log('');
        this.log('Other tokens:');
        for (const t of otherTokens) {
          this.log(`  ${t.tokenId.slice(0, 16)}…  ${t.type.padEnd(10)}  ${t.amount}`);
        }
      }
      if (result.shieldedCoins) {
        this.log('');
        if (result.shieldedCoins.length === 0) {
          this.log(b.syncProgress.shieldedSynced ? 'Shielded coins: none' : 'Shielded coins: none yet (shielded sync incomplete)');
        } else {
          this.log(`Shielded coins (${result.shieldedCoins.length}):`);
          for (const c of result.shieldedCoins) {
            this.log(`  ${c.value}  type ${c.type}  ${c.status}`);
            this.log(`    nonce       ${c.nonce ?? '(not reported)'}`);
            this.log(`    mt_index    ${c.mt_index ?? '(pending: not in the commitment tree yet)'}`);
            this.log(`    commitment  ${c.commitment ?? '(not reported)'}`);
          }
        }
      }
    } finally {
      // Always stop the sync subscription so the process can exit
      // cleanly. Without this, leftover WS handles keep the event
      // loop alive past the command's nominal completion.
      await synced.stop().catch(() => {});
    }
  }
}

/**
 * Resolve once `balances.synced` flips to true, or once `timeoutMs`
 * elapses (whichever comes first). On timeout the latest snapshot is
 * returned — the caller can read `b.synced` to know whether the
 * answer is authoritative or pending.
 */
function waitForSynced(synced: SyncedWallet, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolveOuter) => {
    if (synced.balances.synced) return resolveOuter();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        unsub();
      } catch {
        /* idempotent */
      }
      clearTimeout(timer);
      resolveOuter();
    };
    const unsub = synced.subscribe((b: WalletBalances) => {
      if (b.synced) finish();
    });
    const timer = setTimeout(finish, timeoutMs).unref();
  });
}
