// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { t } from '../lib/i18n';
import { DEFAULT_SETTINGS } from '../lib/background/settings';

const sendMessage = vi.fn();
vi.mock('../lib/messaging/protocol', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/messaging/protocol')>()),
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

const { Settings } = await import('../components/screens/Settings');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORED = 'https://cardano-preprod.example/api/v0';

let container: HTMLElement;
let root: Root;

const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

function urlField(): HTMLInputElement {
  return container.querySelector(`input[aria-label="${t('cardano_settingsBlockfrostUrlLabel')}"]`)!;
}

/** Types `value` into the URL field and leaves it, as a user would. */
async function enterUrl(value: string) {
  const input = urlField();
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  await flush();
}

const settingsSetCalls = () => sendMessage.mock.calls.filter(([type]) => type === 'settingsSet');

/** Mounts the Settings screen with `settings` stored, answering what it asks for on load. */
async function mount(settings: typeof DEFAULT_SETTINGS) {
  sendMessage.mockReset().mockImplementation((type: string, data: unknown) => {
    switch (type) {
      case 'settingsGet':
        return Promise.resolve(settings);
      case 'settingsSet':
        return Promise.resolve({ ...settings, ...(data as object) });
      case 'permissionsList':
        return Promise.resolve({});
      case 'addressBookGet':
        return Promise.resolve([]);
      default:
        return Promise.reject(new Error(`unexpected ${type}`));
    }
  });
  await act(async () => root.render(<Settings onBack={() => {}} navigate={() => {}} />));
  await flush();
}

describe('Settings: Cardano API URL field', () => {
  beforeEach(async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '0.0.0' } as never);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('says why a plain-http URL to another host was not saved, and keeps the stored one', async () => {
    await mount({ ...DEFAULT_SETTINGS, network: 'preprod', blockfrostUrls: { Preprod: STORED } });
    expect(urlField().value).toBe(STORED);

    await enterUrl('http://cardano-preprod.example/api/v0');

    expect(container.textContent).toContain(t('cardano_settingsBlockfrostUrlInvalid'));
    expect(settingsSetCalls()).toEqual([]);
    expect(urlField().value).toBe('http://cardano-preprod.example/api/v0');
  });

  it('saves an https URL without a message', async () => {
    await mount({ ...DEFAULT_SETTINGS, network: 'preprod', blockfrostUrls: { Preprod: STORED } });
    await enterUrl('https://cardano-preprod.other.example/api/v0');

    expect(container.textContent).not.toContain(t('cardano_settingsBlockfrostUrlInvalid'));
    expect(settingsSetCalls()).toEqual([
      ['settingsSet', { blockfrostUrls: { Preprod: 'https://cardano-preprod.other.example/api/v0' } }],
    ]);
  });

  // An empty field must not suggest the default while the legacy single URL is the one in use.
  it('shows the legacy single URL as the placeholder when the network has none of its own', async () => {
    await mount({ ...DEFAULT_SETTINGS, network: 'preprod', blockfrostUrl: STORED });

    expect(urlField().value).toBe('');
    expect(urlField().placeholder).toBe(STORED);
  });

  it('shows the default endpoint as the placeholder otherwise', async () => {
    await mount({ ...DEFAULT_SETTINGS, network: 'preprod' });

    expect(urlField().placeholder).toBe('https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0');
  });
});
