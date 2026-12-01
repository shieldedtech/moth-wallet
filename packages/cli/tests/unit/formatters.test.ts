import { describe, expect, it } from 'vitest';
import { formatOutput } from '../../src/formatters/index.js';

describe('formatOutput', () => {
  it('leaves undefined fields out of text, as JSON leaves them out', () => {
    // An explorer link on a network with no explorer printed as "undefined".
    const data = { txHash: 'ab', explorer: undefined, previousPoolId: null };
    expect(formatOutput(data, 'text')).toBe('txHash          ab\npreviousPoolId  null');
    expect(JSON.parse(formatOutput(data, 'json'))).toEqual({ txHash: 'ab', previousPoolId: null });
  });
});
