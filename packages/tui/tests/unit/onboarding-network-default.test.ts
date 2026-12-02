// The TUI's first onboarding step picks the network the new wallet lives on.
//
// Moth is a reference wallet and refuses mainnet elsewhere: the CLI exits unless
// MOTH_ALLOW_MAINNET=1, and the extension asks for a real-funds confirmation.
// Here, onboarding opens with mainnet highlighted, the first entry of
// SUPPORTED_NETWORKS, so pressing Enter on the first screen of a fresh install
// creates a mainnet wallet with no warning.
//
// The screen is called as a function and the Select it renders is read off the
// returned element: what is offered, what is highlighted, and what choosing an
// entry does. The Settings network screen has the same gap, but it keeps its
// selection in hook state, so it needs a renderer; it is not covered here.

import { describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { SUPPORTED_NETWORKS } from '@shieldedtech/moth-wallet';
import { Select } from '../../src/components/Select.js';
import { NetworkSelectScreen } from '../../src/screens/onboarding/NetworkSelectScreen.js';

type SelectProps = {
  items: { label: string; value: string }[];
  initialIndex: number;
  onSelect: (value: string) => void;
};

/** The first element of `type` in a rendered tree, found without rendering it. */
function find(node: ReactNode, type: unknown): ReactElement | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, type);
      if (hit) return hit;
    }
    return null;
  }
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === type) return element;
  return find(element.props?.children, type);
}

/** The onboarding network screen, with the earlier answer `network` if any. */
function screen(network?: string) {
  const nav = { push: vi.fn() };
  const route = { params: { onComplete: vi.fn(), partial: network ? { network } : {} } };
  const tree = NetworkSelectScreen({ route, nav } as never);
  const select = find(tree, Select);
  if (!select) throw new Error('the onboarding network screen renders no Select');
  return { nav, props: select.props as SelectProps };
}

describe('onboarding network selection', () => {
  it('offers every supported network', () => {
    expect(screen().props.items.map((i) => i.value)).toEqual([...SUPPORTED_NETWORKS]);
  });

  it('keeps an earlier choice highlighted when the user comes back to this step', () => {
    const { props } = screen('preprod');
    expect(props.items[props.initialIndex]!.value).toBe('preprod');
  });

  it('moves straight on with a testnet, keeping the onboarding callback and earlier answers', () => {
    const nav = { push: vi.fn() };
    const onComplete = vi.fn();
    const partial = { name: 'alice' };
    const tree = NetworkSelectScreen({ route: { params: { onComplete, partial } }, nav } as never);
    (find(tree, Select)!.props as SelectProps).onSelect('preprod');
    expect(nav.push).toHaveBeenCalledWith('onboarding-source', {
      onComplete,
      partial: { name: 'alice', network: 'preprod' },
    });
  });

  // EXPECTED RED: index 0 is mainnet.
  it.fails('highlights a testnet, not mainnet, on a fresh start', () => {
    const { props } = screen();
    expect(props.items[props.initialIndex]!.value).not.toBe('mainnet');
  });

  // EXPECTED RED: choosing mainnet goes straight to the next step.
  it.fails('asks for a real-funds confirmation before going on with mainnet', () => {
    const { nav, props } = screen();
    props.onSelect('mainnet');
    expect(nav.push).not.toHaveBeenCalledWith('onboarding-source', expect.anything());
  });
});
