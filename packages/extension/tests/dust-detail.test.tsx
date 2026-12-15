import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WalletBalances } from '@shieldedtech/moth-browser';
import { DustDetail, looksLikeDustAddress } from '../components/screens/DustDetail';
import { makeBalances } from './balances-fixture';

const OWN_DUST_ADDRESS = `mn_dust_preprod1${'w'.repeat(50)}`;
const STAR = 10n ** 6n;
const DUST = 10n ** 15n;

function render(balances: WalletBalances): string {
  return renderToStaticMarkup(
    <DustDetail
      balances={balances}
      txStage={null}
      proverType="server"
      network="preprod"
      ownDustAddress={OWN_DUST_ADDRESS}
      onBack={() => {}}
    />,
  );
}

describe('looksLikeDustAddress', () => {
  it('accepts bech32m dust addresses and rejects other shapes', () => {
    expect(looksLikeDustAddress(OWN_DUST_ADDRESS)).toBe(true);
    expect(looksLikeDustAddress(`  ${OWN_DUST_ADDRESS}  `)).toBe(true);
    expect(looksLikeDustAddress(`mn_addr_preprod1${'a'.repeat(30)}`)).toBe(false);
    expect(looksLikeDustAddress('mn_dust_preprod1short')).toBe(false);
    expect(looksLikeDustAddress('')).toBe(false);
  });
});

describe('DustDetail', () => {
  it('overlays the screen and holds the register CTA while dust syncs', () => {
    const balances = makeBalances({ dust: 5_000_000n, limit: 5_000_000n, night: 1_000_000n, dustSynced: false });
    const html = renderToStaticMarkup(
      <DustDetail
        balances={balances}
        txStage={null}
        proverType="server"
        network="preprod"
        ownDustAddress={OWN_DUST_ADDRESS}
        onBack={() => {}}
      />,
    );

    expect(html).toContain('Syncing DUST');
    expect(html).not.toContain('Syncing tDUST');
    expect(html).toContain('Final amounts show once sync completes.');
    expect(html).not.toContain('Fully generated');
    expect(html).not.toContain('Start generating');
  });

  it('shows final amounts and the register CTA once synced', () => {
    const unregistered = render(makeBalances({ night: 1_000_000n, dustSynced: true }));
    expect(unregistered).not.toContain('Syncing DUST');
    expect(unregistered).toContain('Start generating tDUST');

    const full = makeBalances({ dust: 5_000_000n, limit: 5_000_000n, night: 1_000_000n, registered: true });
    expect(render(full)).toContain('Fully generated');
  });

  // The fixed six-place core formatter made a whole holding read as
  // "120.000000" here while the activity feed trimmed it, so the same balance
  // read two different ways depending on the surface.
  it('names the backing NIGHT balance as a whole number', () => {
    const balances = makeBalances({ night: 120n * 10n ** 6n });
    const html = render(balances);

    expect(html).toContain('From your 120 tNIGHT');
    expect(html).not.toContain('120.000000');
  });

  it('attributes the cap to the generating NIGHT, not the whole balance', () => {
    // Key registered (all UTXOs flagged) but generation records only back
    // 3,000 of 4,424 tNIGHT — the caption must reflect the generating amount
    // and the note must quantify the idle remainder. No register CTA: the key
    // is registered, so there is nothing the register op could add.
    const balances = makeBalances({
      dust: 5_000_000n,
      limit: 15_000n * 10n ** 15n,
      night: 4_424n * 10n ** 6n,
      registered: true,
      generatingNight: 3_000n * 10n ** 6n,
      dustSynced: true,
    });
    const html = render(balances);

    expect(html).toContain('From your 3,000 tNIGHT generating now');
    // renderToStaticMarkup escapes the apostrophe in "isn't".
    expect(html).toContain('1,424 tNIGHT isn&#x27;t generating tDUST yet');
    // The invariant is that no register-amount CTA renders at all (canRegister
    // is false — nothing is unregistered), so match any number formatting. A
    // literal needle carrying today's grouping would pass vacuously against a
    // regression to fixed decimals, which renders "Register 1424.000000".
    expect(html).not.toMatch(/Register [\d.,]+ tNIGHT/);
    expect(html).toContain('Registered — generating');
  });

  it('offers to register NIGHT that is not flag-registered', () => {
    const balances = makeBalances({
      dust: 5_000_000n,
      limit: 15_000n * 10n ** 15n,
      night: 4_424n * 10n ** 6n,
      registered: true,
      registeredNight: 3_000n * 10n ** 6n,
      generatingNight: 3_000n * 10n ** 6n,
      dustSynced: true,
    });
    const html = render(balances);

    expect(html).toContain('Register 1,424 tNIGHT');
    expect(html).toContain('registered for tDUST generation');
  });

  it('offers no register CTA when the whole balance is registered and generating', () => {
    const balances = makeBalances({
      dust: 5_000_000n,
      limit: 5_000n * 10n ** 15n,
      night: 1_000n * 10n ** 6n,
      registered: true,
      dustSynced: true,
    });
    const html = render(balances);

    expect(html).not.toContain('Register 0');
    expect(html).not.toContain('Start generating tDUST');
    expect(html).toContain('From your 1,000 tNIGHT generating now');
  });

  it('offers to stop generation while registered and synced', () => {
    const registered = makeBalances({
      dust: 5_000_000n,
      limit: 5_000n * 10n ** 15n,
      night: 1_000n * 10n ** 6n,
      registered: true,
      dustSynced: true,
    });
    expect(render(registered)).toContain('Stop generating tDUST');

    const syncing = makeBalances({ dust: 5_000_000n, limit: 5_000n * 10n ** 15n, night: 1_000n * 10n ** 6n, registered: true, dustSynced: false });
    expect(render(syncing)).not.toContain('Stop generating tDUST');

    const unregistered = makeBalances({ dust: 0n, limit: 0n, night: 1_000n * 10n ** 6n, dustSynced: true });
    expect(render(unregistered)).not.toContain('Stop generating tDUST');

    // DUST generated from elsewhere is not this wallet's to stop.
    const externalOnly = makeBalances({ dust: 500n * DUST, limit: 500n * DUST, night: 37n * STAR, generatingNight: 100n * STAR });
    expect(render(externalOnly)).not.toContain('Stop generating');
  });

  // 500 tDUST from 100 cNIGHT on Cardano beside 37 unregistered tNIGHT read as
  // "from your 100 tNIGHT generating now", "Registered — generating" and offered
  // to stop generation it could not stop.
  describe('when DUST is also generated from elsewhere', () => {
    const externalOnly = () =>
      render(makeBalances({ dust: 500n * DUST, limit: 500n * DUST, night: 37n * STAR, generatingNight: 100n * STAR }));
    const both = () =>
      render(
        makeBalances({
          dust: 600n * DUST,
          limit: 685n * DUST,
          night: 37n * STAR,
          registered: true,
          generatingNight: 137n * STAR,
          externalLimit: 500n * DUST,
        }),
      );

    it('gives each source its own row and status', () => {
      const html = externalOnly();
      expect(html).toContain('Other sources');
      expect(html).toContain('cNIGHT on Cardano, or tNIGHT in another wallet');
      expect(html).toContain('tNIGHT in this wallet');
      expect(html).toContain('37 tNIGHT not registered');
      expect(html).toContain('0 tDUST');
    });

    it('attributes none of the cap to NIGHT in the wallet', () => {
      const html = externalOnly();
      expect(html).not.toContain('From your');
      expect(html).not.toContain('Registered — generating');
    });

    it('offers to register the NIGHT in the wallet to add to the total', () => {
      const html = externalOnly();
      expect(html).toContain('Register 37 tNIGHT');
      expect(html).not.toContain('Start generating');
      expect(html).toContain('to add to the tDUST generated for you elsewhere');
    });

    it('splits the cap when the wallet generates too', () => {
      const html = both();
      expect(html).toContain('37 tNIGHT registered');
      expect(html).toContain('185 tDUST');
      expect(html).toContain('500 tDUST');
      expect(html).not.toContain('>Dust generation<');
    });

    it('says the stop action covers only NIGHT in the wallet', () => {
      expect(both()).toContain('Stop generating from tNIGHT in this wallet');
    });

    it('omits the wallet row when the wallet holds no NIGHT', () => {
      const html = render(makeBalances({ dust: 500n * DUST, limit: 500n * DUST, generatingNight: 100n * STAR }));
      expect(html).not.toContain('tNIGHT in this wallet');
      expect(html).toContain('generated for you from cNIGHT on Cardano, or tNIGHT in another wallet');
    });
  });

  // The detail screen is the one that contradicted itself: the gauge caption was
  // guarded but the three figures under it were not, so a wallet with a real
  // balance and no records read "Capacity unknown", then "0% generated", then
  // "Total possible: 0 tDUST" — the same statement the guard just denied.
  describe('when the generation records are missing', () => {
    const missingRecords = () =>
      render(
        makeBalances({
          dust: 3_301_040n * 10n ** 12n,
          limit: 0n,
          night: 944n * 10n ** 6n,
          registered: true,
          generatingNight: 0n,
          newestRegisteredAt: new Date(Date.now() - 5 * 3_600_000),
          dustSynced: true,
        }),
      );

    it('does not caption the gauge with a percentage of nothing', () => {
      const html = missingRecords();
      expect(html).not.toContain('0% generated');
      expect(html).toContain('Capacity unknown');
    });

    it('does not state a total possible of zero', () => {
      expect(missingRecords()).not.toContain('0 tDUST');
    });

    it('does not attribute the cap to zero generating NIGHT', () => {
      // Unguarded this read "From your 0 tNIGHT generating now" beside 3,301.04
      // of held DUST — the caption has no figure to give when the records are
      // the thing that is missing.
      expect(missingRecords()).not.toContain('From your 0 tNIGHT');
    });

    it('still shows the balance, which is not what went missing', () => {
      expect(missingRecords()).toContain('3,301.04');
    });
  });
});
