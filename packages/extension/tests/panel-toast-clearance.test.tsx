// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toast } from 'sonner';
import { PanelScreen, PanelToaster } from '../components/moth/panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CTA_HEIGHT = 84;
const published = () => document.documentElement.style.getPropertyValue('--panel-cta-height');

let container: HTMLElement;
let root: Root;
let offsetHeight: PropertyDescriptor | undefined;

describe('toast clearance above the CTA row', () => {
  beforeEach(() => {
    // happy-dom does no layout, so every element reports the CTA row's height.
    offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => CTA_HEIGHT });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight);
  });

  it('publishes the CTA row height while a screen with a CTA is mounted', () => {
    act(() => root.render(<PanelScreen cta={<button>Done</button>}>body</PanelScreen>));
    expect(published()).toBe(`${CTA_HEIGHT}px`);
  });

  it('publishes nothing for a screen without a CTA', () => {
    act(() => root.render(<PanelScreen>body</PanelScreen>));
    expect(published()).toBe('');
  });

  it('clears the height when the screen loses its CTA or unmounts', () => {
    act(() => root.render(<PanelScreen cta={<button>Done</button>}>body</PanelScreen>));
    act(() => root.render(<PanelScreen>body</PanelScreen>));
    expect(published()).toBe('');

    act(() => root.render(<PanelScreen cta={<button>Done</button>}>body</PanelScreen>));
    act(() => root.render(null));
    expect(published()).toBe('');
  });

  it('offsets toasts by the published height at both panel widths', async () => {
    act(() => root.render(<PanelToaster />));
    await act(async () => {
      toast('saved');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const toaster = document.querySelector<HTMLElement>('[data-sonner-toaster]')!;
    const expected = 'calc(var(--panel-cta-height, 8px) + 8px)';
    expect(toaster.style.getPropertyValue('--offset-bottom')).toBe(expected);
    expect(toaster.style.getPropertyValue('--mobile-offset-bottom')).toBe(expected);
  });
});
