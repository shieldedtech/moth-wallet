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

describe('Settings: Cardano API URL field', () => {
  beforeEach(async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '0.0.0' } as never);
    const settings = { ...DEFAULT_SETTINGS, network: 'preprod', blockfrostUrls: { Preprod: STORED } };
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
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<Settings onBack={() => {}} navigate={() => {}} />));
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('says why a plain-http URL to another host was not saved, and keeps the stored one', async () => {
    expect(urlField().value).toBe(STORED);

    await enterUrl('http://cardano-preprod.example/api/v0');

    expect(container.textContent).toContain(t('cardano_settingsBlockfrostUrlInvalid'));
    expect(settingsSetCalls()).toEqual([]);
    expect(urlField().value).toBe('http://cardano-preprod.example/api/v0');
  });

  it('saves an https URL without a message', async () => {
    await enterUrl('https://cardano-preprod.other.example/api/v0');

    expect(container.textContent).not.toContain(t('cardano_settingsBlockfrostUrlInvalid'));
    expect(settingsSetCalls()).toEqual([
      ['settingsSet', { blockfrostUrls: { Preprod: 'https://cardano-preprod.other.example/api/v0' } }],
    ]);
  });
});
