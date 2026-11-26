import { describe, expect, it } from '@jest/globals';

import { ignoreErrors, safeMessage } from './uisafe';
import { TEST_PIN } from './testkit';

describe('uisafe', () => {
  it('ignoreErrors swallows a failing UI update (closed popup) and reports false; success reports true', async () => {
    expect(await ignoreErrors(async () => { throw new Error('Interface not found'); })).toBe(false);
    expect(await ignoreErrors(async () => 1)).toBe(true);
  });
  it('a failing UI update does not stop the steps that come after it', async () => {
    const steps: string[] = [];
    await ignoreErrors(async () => { throw new Error('stale interface'); });
    steps.push('sign');
    expect(steps).toEqual(['sign']);
  });
  it('safeMessage handles errors, strings, unknown values and caps the length', () => {
    expect(safeMessage(new Error('boom'))).toBe('boom');
    expect(safeMessage('plain')).toBe('plain');
    expect(safeMessage({ x: 1 })).toBe('Unknown error');
    expect(safeMessage({ code: -32603, message: 'wallet said no' })).toBe('wallet said no');
    expect(safeMessage({ code: 4001, message: 'User rejected the request.' })).toContain('rejected');
    expect(safeMessage(new Error('x'.repeat(1000))).length).toBe(300);
    expect(safeMessage(new Error('fine')).includes(TEST_PIN)).toBe(false);
  });
});
