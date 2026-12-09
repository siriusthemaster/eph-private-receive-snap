/**
 * Bug reports of 8 Dec 2026 (devs@): (a) a token whose decimals() returns 2^256-1 bricks the home page,
 * (b) the first scan only looks back 50,000 blocks and does not say so.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';

import { ANNOUNCEMENT_TOPIC, encodeAnnouncementData, generateStealthAddress } from './stealth';
import { mockWallet, setupAndUnlock, trackChain } from './testkit';
import { formatUnits, isSaneDecimals } from './withdraw';

const PAYER = `0x${'ab'.repeat(20)}`;
const ATTACKER_TOKEN = '0x00000000000000000000000000000000deadbeef';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const HEAD = 21_008_000;
const HUGE = `0x${'f'.repeat(64)}`;
const text = (x: unknown) => JSON.stringify(x);

function tokenLog(meta: string, token: string, block: number, units = 1000n) {
  const s = generateStealthAddress(meta);
  const md = `0x${s.viewTag.toString(16).padStart(2, '0')}a9059cbb${token.slice(2).toLowerCase()}${units.toString(16).padStart(64, '0')}`;
  return {
    s,
    log: {
      address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
      topics: [ANNOUNCEMENT_TOPIC, `0x${'0'.repeat(63)}1`, `0x${'0'.repeat(24)}${s.stealthAddress.slice(2).toLowerCase()}`, `0x${'0'.repeat(24)}${PAYER.slice(2)}`],
      data: encodeAnnouncementData(s.ephemeralPublicKey, md),
      blockNumber: `0x${block.toString(16)}`,
      transactionHash: `0x${'cd'.repeat(32)}`,
      logIndex: '0x0',
    },
  };
}

function mockChain(snap: any, logs: any[], decimals: Record<string, string>) {
  const chain = trackChain(snap);
  const ranges: { from: number; to: number }[] = [];
  snap.mockJsonRpc((req: any) => {
    if (req.method === 'eth_blockNumber') return `0x${HEAD.toString(16)}`;
    if (req.method === 'eth_getLogs') {
      if (chain.current !== '0x1') return [];
      const from = parseInt(req.params[0].fromBlock, 16);
      const to = parseInt(req.params[0].toBlock, 16);
      ranges.push({ from, to });
      return logs.filter((l) => {
        const b = parseInt(l.blockNumber, 16);
        return b >= from && b <= to;
      });
    }
    if (req.method === 'eth_getBalance') return '0x0';
    if (req.method === 'eth_call') {
      const to = String(req.params[0].to).toLowerCase();
      const data = String(req.params[0].data);
      if (data.startsWith('0x313ce567')) return decimals[to] ?? '0x12';
      if (data.startsWith('0x70a08231')) return `0x${(1000n).toString(16).padStart(64, '0')}`;
      return '0x';
    }
    return undefined;
  });
  return ranges;
}

describe('(a) hostile token decimals()', () => {
  it('formatUnits never throws on out-of-range decimals', () => {
    const huge = Number(BigInt(HUGE));
    expect(() => formatUnits(1000n, huge)).not.toThrow();
    expect(formatUnits(1000n, huge)).toBe('1000 (raw units)');
    expect(formatUnits(1000n, 1e9)).toBe('1000 (raw units)');
    expect(formatUnits(1000n, -1)).toBe('1000 (raw units)');
    expect(formatUnits(1_000_000n, 6)).toBe('1');
    expect(isSaneDecimals(36)).toBe(true);
    expect(isSaneDecimals(37)).toBe(false);
    expect(isSaneDecimals(1.5)).toBe(false);
  });

  it('a scanned payment for a token with decimals() = 2^256-1 does not break the home page', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const meta = await setupAndUnlock(snap);
    const bad = tokenLog(meta, ATTACKER_TOKEN, HEAD - 100);
    mockChain(snap, [bad.log], { [ATTACKER_TOKEN]: HUGE });
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('scan');
    const t = text(home.getInterface().content).toLowerCase();
    expect(t).toContain(bad.s.stealthAddress.toLowerCase().slice(2, 10));
    expect(t).toContain('unknown token');
    // Reopening the home page works, and the buttons are reachable.
    const again = await snap.onHomePage();
    const t2 = text(again.getInterface().content);
    expect(t2).toContain('Scan all networks');
    expect(t2).toContain('Lock');
    expect(t2.toLowerCase()).toContain('withdraw');
  });

  // An entry stored by an older version is covered at the unit level: formatUnits returns raw units for hostile decimals,
  // and rowLabel checks isSaneDecimals before formatting (snap storage cannot be seeded from a dapp request in snaps-jest).
});

describe('(b) first scan lookback', () => {
  it('says which blocks were checked and Scan further back finds a payment 60,000 blocks back', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const meta = await setupAndUnlock(snap);
    const old = tokenLog(meta, USDC, HEAD - 60_000);
    const ranges = mockChain(snap, [old.log], {});
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('scan');
    let t = text(home.getInterface().content);
    expect(t).toContain('No payments found yet.');
    expect(t).toContain(`in blocks ${(HEAD - 50_000).toLocaleString('en-US')} to ${HEAD.toLocaleString('en-US')}`);
    expect(t).toContain('Older blocks were not checked');

    await home.getInterface().clickElement('scan-back');
    t = text(home.getInterface().content).toLowerCase();
    expect(t).toContain(old.s.stealthAddress.toLowerCase().slice(2, 10));
    // The backward pages end exactly where the earlier scan began: no gap, no overlap.
    const back = ranges.filter((r) => r.to < HEAD - 50_000);
    expect(back.length).toBeGreaterThan(0);
    expect(Math.max(...back.map((r) => r.to))).toBe(HEAD - 50_000 - 1);
  });
});
