/**
 * 0.8.2 (report saepulambri, 15 Dec 2026):
 * - H1 against the destination: the key wallet, a shared wallet or an address with registered stealth keys blocks
 * - a later announcement for the same one-time address is no longer dropped (the Announcer is permissionless)
 */
import { describe, expect, it } from '@jest/globals';

import { MAX_ALT, noteDuplicate, promoteFundedToken } from './announcements';
import { H1_KEY_WALLET, H1_REGISTERED, WHY_KEY_WALLET, WHY_SHARED_WALLET, destinationLinkChecks } from './withdraw';

const KEY = '0x' + '11'.repeat(20);
const SHARED = '0x' + '22'.repeat(20);
const OTHER = '0x' + '33'.repeat(20);
const FRESH = '0x' + '44'.repeat(20);
const USDC = '0x' + 'aa'.repeat(20);
const FAKE = '0x' + 'bb'.repeat(20);
const ATTACKER = '0x' + 'cc'.repeat(20);
const PAYER = '0x' + 'dd'.repeat(20);
const linked = [
  { address: KEY, why: WHY_KEY_WALLET },
  { address: SHARED, why: WHY_SHARED_WALLET },
  { address: OTHER, why: 'another of your one-time addresses' },
];

describe('H1 destination checks', () => {
  it('blocks the key wallet and a shared wallet, in any letter case', () => {
    expect(destinationLinkChecks({ to: KEY, linked, registered: false })).toEqual([{ level: 'block', code: 'H1', text: H1_KEY_WALLET }]);
    expect(destinationLinkChecks({ to: SHARED.toUpperCase().replace('0X', '0x'), linked, registered: false })[0]).toMatchObject({ level: 'block', code: 'H1' });
  });
  it('blocks an address that registered stealth keys', () => {
    expect(destinationLinkChecks({ to: FRESH, linked, registered: true })).toEqual([{ level: 'block', code: 'H1', text: H1_REGISTERED }]);
  });
  it('a fresh address that is not registered gets no extra check', () => {
    expect(destinationLinkChecks({ to: FRESH, linked, registered: false })).toEqual([]);
  });
  it('an unreadable registry only warns, it never blocks', () => {
    expect(destinationLinkChecks({ to: FRESH, linked, registered: null })).toMatchObject([{ level: 'warn', code: 'H1' }]);
  });
  it('another one-time address is left to the existing H3 check', () => {
    expect(destinationLinkChecks({ to: OTHER, linked, registered: false })).toEqual([]);
  });
});

describe('later announcements for the same one-time address', () => {
  it('a real token announcement fills the token an ETH-only front-run left empty', () => {
    const ex: { token: string | null; caller?: string; altCallers?: string[] } = { token: null, caller: ATTACKER };
    expect(noteDuplicate(ex, USDC, PAYER)).toBe(true);
    expect(ex.token).toBe(USDC);
    expect(ex.altCallers).toEqual([PAYER]);
  });
  it('a different token is kept as a candidate, the same token or caller is not repeated', () => {
    const ex: { token: string | null; caller?: string; altTokens?: string[]; altCallers?: string[] } = { token: FAKE, caller: ATTACKER };
    noteDuplicate(ex, USDC, PAYER);
    expect(noteDuplicate(ex, USDC.toUpperCase().replace('0X', '0x'), PAYER)).toBe(false);
    expect(ex.token).toBe(FAKE);
    expect(ex.altTokens).toEqual([USDC]);
    expect(ex.altCallers).toEqual([PAYER]);
  });
  it('candidates are capped', () => {
    const ex: { token: string | null; caller?: string; altTokens?: string[] } = { token: FAKE };
    for (let i = 1; i < 40; i++) noteDuplicate(ex, '0x' + i.toString(16).padStart(40, '0'), null);
    expect(ex.altTokens!.length).toBe(MAX_ALT);
  });
  it('a candidate token with a balance replaces a primary token with none', async () => {
    const ex = { token: FAKE as string | null, altTokens: [USDC] };
    const bal: Record<string, bigint> = { [FAKE]: 0n, [USDC]: 5_000_000n };
    expect(await promoteFundedToken(ex, async (t) => bal[t] ?? 0n)).toBe(true);
    expect(ex.token).toBe(USDC);
    expect(ex.altTokens).toEqual([FAKE]);
  });
  it('a primary token with a balance stays, and an unreadable balance changes nothing', async () => {
    const ex = { token: USDC as string | null, altTokens: [FAKE] };
    expect(await promoteFundedToken(ex, async (t) => (t === USDC ? 1n : 9n))).toBe(false);
    expect(ex.token).toBe(USDC);
    expect(await promoteFundedToken({ token: USDC, altTokens: [FAKE] }, async () => null)).toBe(false);
  });
});
