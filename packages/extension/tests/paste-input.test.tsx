// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PasteInput } from '../components/moth/address-picker';
import { t } from '../lib/i18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const readText = vi.fn<() => Promise<string>>();

let container: HTMLElement;
let root: Root;

const pasteButton = () =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === t('addressBook_paste'))!;

describe('PasteInput', () => {
  beforeEach(() => {
    readText.mockReset();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('hands the trimmed clipboard text to onPasted', async () => {
    const onPasted = vi.fn();
    readText.mockResolvedValue('  addr_test1qxyz\n');
    act(() => root.render(<PasteInput value="" onChange={() => {}} onPasted={onPasted} />));
    await act(async () => pasteButton().click());
    expect(onPasted).toHaveBeenCalledExactlyOnceWith('addr_test1qxyz');
  });

  it('leaves the field alone when the clipboard read is refused', async () => {
    const onPasted = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    readText.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    act(() => root.render(<PasteInput value="kept" onChange={() => {}} onPasted={onPasted} />));
    await act(async () => pasteButton().click());
    expect(onPasted).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    expect(container.querySelector('input')!.value).toBe('kept');
  });

  it('does not submit a surrounding form', () => {
    act(() => root.render(<PasteInput value="" onChange={() => {}} onPasted={() => {}} />));
    expect(pasteButton().type).toBe('button');
  });
});
