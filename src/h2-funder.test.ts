/**
 * 0.8.2: H2 funder check (report 0xbrian111, 15 Dec 2026, Medium).
 * - the funding search window is a day on every network (it was a fixed 7,200 blocks: 4 hours on Base, 30 minutes on Arbitrum)
 * - a dust transfer into the one-time address no longer counts as the funding transfer
 */
import { describe, expect, it } from '@jest/globals';

import { BLOCKS_PER_DAY, CHAINS, SEPOLIA, paymentWindowBlocks } from './chains';
import { TRANSFER_TOPIC, fundingChecks, fundingTransferFound, parseTokenTransferLog } from './withdraw';

const TOKEN = '0x' + 'aa'.repeat(20);
const STEALTH = '0x' + 'bb'.repeat(20);
const PAYER = '0x' + 'cc'.repeat(20);
const word = (a: string) => '0x' + a.replace(/^0x/u, '').padStart(64, '0');
const log = (from: string, value: bigint) => ({ address: TOKEN, topics: [TRANSFER_TOPIC, word(from), word(STEALTH)], data: '0x' + value.toString(16).padStart(64, '0'), transactionHash: '0xab' });

describe('H2 funding window per chain', () => {
  it('is about one day on every network', () => {
    const secondsPerBlock: Record<string, number> = { eth: 12, sepolia: 12, base: 2, arb: 0.25, rh: 0.25 };
    for (const c of [...CHAINS, SEPOLIA]) {
      const day = 86_400 / secondsPerBlock[c.key]!;
      expect(paymentWindowBlocks(c)).toBeGreaterThanOrEqual(day * 0.99);
      expect(paymentWindowBlocks(c)).toBeLessThanOrEqual(day * 1.01);
    }
  });
  it('is larger than the old fixed 7,200 on Base and Arbitrum', () => {
    expect(paymentWindowBlocks({ key: 'base' })).toBe(43_200);
    expect(paymentWindowBlocks({ key: 'arb' })).toBe(345_600);
    expect(paymentWindowBlocks({ key: 'eth' })).toBe(7_200);
  });
  it('falls back to 7,200 for an unknown network', () => {
    expect(paymentWindowBlocks({ key: 'nope' })).toBe(7_200);
    expect(Object.keys(BLOCKS_PER_DAY).sort()).toEqual(['arb', 'base', 'eth', 'rh', 'sepolia']);
  });
});

describe('H2 dust does not count as the funding transfer', () => {
  it('parseTokenTransferLog returns the transferred amount', () => {
    expect(parseTokenTransferLog(log(PAYER, 5_000_000n), TOKEN, STEALTH)).toMatchObject({ from: PAYER, value: 5_000_000n });
  });
  it('1 wei next to a 5 USDC payment is not the funder', () => {
    expect(fundingTransferFound([1n], 5_000_001n)).toBe(false);
  });
  it('the real payment still counts, with or without dust next to it', () => {
    expect(fundingTransferFound([5_000_000n], 5_000_000n)).toBe(true);
    expect(fundingTransferFound([1n, 5_000_000n], 5_000_001n)).toBe(true);
  });
  it('an unknown or zero balance keeps the old behaviour (any non-zero transfer), and zero value never counts', () => {
    expect(fundingTransferFound([1n], null)).toBe(true);
    expect(fundingTransferFound([1n], 0n)).toBe(false);
    expect(fundingTransferFound([0n], 10n)).toBe(false);
    expect(fundingTransferFound([], 10n)).toBe(false);
  });
  it('without the real funding transfer, H2 warns instead of staying silent', () => {
    const ev = { funders: [PAYER], fundersRead: true, funderFound: fundingTransferFound([1n], 5_000_001n), gasFrom: [], gasRead: 'ok' as const, registeredGasFrom: [] };
    expect(fundingChecks({ to: '0x' + 'dd'.repeat(20), tokenWithdrawal: true, ev, linked: [] })[0]).toMatchObject({ level: 'warn', code: 'H2' });
  });
  it('the dust sender is still a funder: sending back to it stays blocked', () => {
    const ev = { funders: [PAYER], fundersRead: true, funderFound: false, gasFrom: [], gasRead: 'ok' as const, registeredGasFrom: [] };
    expect(fundingChecks({ to: PAYER, tokenWithdrawal: true, ev, linked: [] })[0]).toMatchObject({ level: 'block', code: 'H2' });
  });
});
