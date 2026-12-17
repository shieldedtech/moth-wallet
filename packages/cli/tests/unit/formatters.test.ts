// Text output is read by humans; a nested value must never surface as
// "[object Object]". `cardano status` shipped exactly that for weeks: the
// indexer's generation object went through the key-value renderer's String().
// These tests pin the faithful forms for every renderer path.

import { describe, expect, it } from 'vitest';
import { formatOutput } from '../../src/formatters/index.js';

describe('formatOutput text mode', () => {
  it('renders nested objects in key-value output as JSON, not [object Object]', () => {
    const out = formatOutput(
      { wallet: 'murmillo', generation: { current: '1', max: '5' } },
      'text',
    );
    expect(out).not.toContain('[object Object]');
    expect(out).toContain('{"current":"1","max":"5"}');
  });

  it('renders nested objects in table cells as JSON', () => {
    const out = formatOutput(
      [
        { name: 'a', meta: { k: 1 } },
        { name: 'b', meta: null },
      ],
      'text',
    );
    expect(out).not.toContain('[object Object]');
    expect(out).toContain('{"k":1}');
  });

  it('keeps scalars and null untouched', () => {
    const out = formatOutput({ n: 1, s: 'x', b: true, missing: null }, 'text');
    expect(out).toContain('n        1');
    expect(out).toContain('missing  null');
  });
});
