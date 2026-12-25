/**
 * 0.3 multichain receive: Ethereum, Robinhood Chain (4663), Arbitrum One (42161), Base (8453).
 * Synthetic ERC-5564 announcements per chain, a MetaMask-like per-snap network (wallet_switchEthereumChain), no real RPC.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { bytesToHex } from '@noble/hashes/utils';

import { CHAINS, chainById, chainByKey, isRangeError, isRateLimit, startBlock } from './chains';
import { keysFromSignatureAndPin, keysMessage, keysV3FromSignatureAndPin, storedKeyMaterial } from './sigkeys';
import { ANNOUNCEMENT_TOPIC, encodeAnnouncementData, generateStealthAddress, payLink } from './stealth';
import { TEST_PIN, TEST_PRIV, addressOf, mockWallet, setupAndUnlock, signPersonal, trackChain } from './testkit';
import { decodeSignedTx1559 } from './tx';
import { ETH_TRANSFER_GAS, encodeTransfer, feeCaps, gasFromEstimate, l1Reserve, pickGasPrice } from './withdraw';

const PAYER = `0x${'ab'.repeat(20)}`;
const DEST = '0x3333333333333333333333333333333333333333';
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const text = (x: unknown) => JSON.stringify(x).toLowerCase();

type ChainSim = {
  head: number;
  baseFee: bigint;
  prio?: bigint;
  logs: any[];
  balances: Record<string, bigint>;
  tokenUnits?: bigint;
  estimate?: bigint | 'fail';
  l1Bound?: bigint;
  maxRange?: number;
  rateLimitAfter?: number;
};

/** One synthetic Announcement (scheme 1) for meta at block, ETH or token metadata, optional fixed ephemeral key. */
function announce(meta: string, block: number, o: { token?: string; units?: bigint; eph?: Uint8Array; tx?: string } = {}) {
  const s = generateStealthAddress(meta, o.eph);
  const tag = s.viewTag.toString(16).padStart(2, '0');
  const md = o.token ? `0x${tag}a9059cbb${o.token.slice(2)}${(o.units ?? 0n).toString(16).padStart(64, '0')}` : `0x${tag}eeeeeeee${'ee'.repeat(20)}${'0'.repeat(64)}`;
  return {
    s,
    log: {
      address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
      topics: [ANNOUNCEMENT_TOPIC, `0x${'0'.repeat(63)}1`, `0x${'0'.repeat(24)}${s.stealthAddress.slice(2).toLowerCase()}`, `0x${'0'.repeat(24)}${PAYER.slice(2)}`],
      data: encodeAnnouncementData(s.ephemeralPublicKey, md),
      blockNumber: `0x${block.toString(16)}`,
      transactionHash: o.tx ?? `0x${'cd'.repeat(32)}`,
      logIndex: '0x0',
    },
  };
}

/** Per-chain JSON-RPC simulation. Records every request (method, chain, params) so tests can check routing and secrets. */
function mockChains(snap: any, simsIn: Record<string, ChainSim>, opts: { known?: string[]; start?: string } = {}) {
  // 0.8.0: the main Scan also reads scheme 3 on every registry network, Sepolia included. An empty Sepolia keeps the mock answering.
  const sims: Record<string, ChainSim> = { '0xaa36a7': { head: 7_000_000, baseFee: 10n ** 9n, logs: [], balances: {} }, ...simsIn };
  const chain = trackChain(snap, { start: opts.start ?? '0x1', known: opts.known });
  const calls: { chain: string; method: string; params: any }[] = [];
  const sent: { chain: string; raw: string }[] = [];
  const pages: Record<string, number> = {};
  snap.mockJsonRpc((req: any) => {
    const sim = sims[chain.current];
    calls.push({ chain: chain.current, method: req.method, params: req.params });
    if (!sim) return undefined;
    const lo = (a: string) => String(a).toLowerCase();
    switch (req.method) {
      case 'eth_blockNumber': return `0x${sim.head.toString(16)}`;
      case 'eth_getLogs': {
        const from = parseInt(req.params[0].fromBlock, 16);
        const to = parseInt(req.params[0].toBlock, 16);
        if (sim.maxRange && to - from + 1 > sim.maxRange) throw new Error(`query exceeds max block range ${sim.maxRange}`);
        pages[chain.current] = (pages[chain.current] ?? 0) + 1;
        if (sim.rateLimitAfter !== undefined && (pages[chain.current] as number) > sim.rateLimitAfter) throw Object.assign(new Error('Too Many Requests'), { code: 429 });
        const schemeTopic = req.params[0].topics?.[1];
        return sim.logs.filter((l) => {
          const b = parseInt(l.blockNumber, 16);
          return b >= from && b <= to && (!schemeTopic || String(l.topics[1]).toLowerCase() === String(schemeTopic).toLowerCase());
        });
      }
      case 'eth_getBalance': return `0x${(sim.balances[lo(req.params[0])] ?? 0n).toString(16)}`;
      case 'eth_call': {
        if (lo(req.params[0].to) === '0x420000000000000000000000000000000000000f') return `0x${(sim.l1Bound ?? 0n).toString(16).padStart(64, '0')}`;
        return `0x${(sim.tokenUnits ?? 0n).toString(16).padStart(64, '0')}`;
      }
      case 'eth_getBlockByNumber': return req.params[0] === 'latest' ? { baseFeePerGas: `0x${sim.baseFee.toString(16)}`, timestamp: '0x6740000' } : { timestamp: '0x6700000' };
      case 'eth_maxPriorityFeePerGas': return `0x${(sim.prio ?? 10n ** 9n).toString(16)}`;
      case 'eth_getTransactionByHash': return { from: PAYER };
      case 'eth_getCode': return '0x';
      case 'eth_estimateGas':
        if (sim.estimate === 'fail') throw new Error('execution reverted');
        return `0x${(sim.estimate ?? 21_000n).toString(16)}`;
      case 'eth_getTransactionCount': return '0x0';
      case 'eth_sendRawTransaction': sent.push({ chain: chain.current, raw: req.params[0] }); return `0x${'ef'.repeat(32)}`;
      default: return undefined;
    }
  });
  return { chain, calls, sent };
}

const RH_HEAD = 124_166_749;
const ARB_HEAD = 400_000_000;
const BASE_HEAD = 38_000_000;
const ETH_HEAD = 21_008_000;

async function fourChains(extra: Partial<Record<string, Partial<ChainSim>>> = {}, opts: { known?: string[] } = {}) {
  const snap = await installSnap();
  const w = mockWallet(snap);
  const meta = await setupAndUnlock(snap);
  const eth = announce(meta, ETH_HEAD - 100);
  const rh = announce(meta, 16_159_000 + 50_000);
  const arb = announce(meta, ARB_HEAD - 14 * 345_600 + 50_000);
  const base = announce(meta, BASE_HEAD - 14 * 43_200 + 50_000);
  const sims: Record<string, ChainSim> = {
    '0x1': { head: ETH_HEAD, baseFee: 10n ** 10n, logs: [eth.log], balances: { [eth.s.stealthAddress.toLowerCase()]: 10n ** 15n }, ...extra['0x1'] },
    '0x1237': { head: RH_HEAD, baseFee: 20_000_000n, logs: [rh.log], balances: { [rh.s.stealthAddress.toLowerCase()]: 2n * 10n ** 15n }, estimate: 21_438n, ...extra['0x1237'] },
    '0xa4b1': { head: ARB_HEAD, baseFee: 10_000_000n, logs: [arb.log], balances: { [arb.s.stealthAddress.toLowerCase()]: 3n * 10n ** 15n }, estimate: 21_438n, ...extra['0xa4b1'] },
    '0x2105': { head: BASE_HEAD, baseFee: 5_000_000n, prio: 1_000_000n, logs: [base.log], balances: { [base.s.stealthAddress.toLowerCase()]: 4n * 10n ** 15n }, l1Bound: 1_120_000_000n, ...extra['0x2105'] },
  };
  const m = mockChains(snap, sims, opts);
  const home = await snap.onHomePage();
  return { snap, w, meta, home, sims, eth, rh, arb, base, ...m };
}

/** Index of the Withdraw button for a payment on a chain (order of discovery: eth, rh, arb, base). */
async function withdrawTo(home: any, index: number, to = DEST, asset?: string) {
  await home.getInterface().clickElement(`wd-${index}`);
  const ui = home.getInterface();
  await ui.typeInField('to', to);
  if (asset) await ui.selectInDropdown('asset', asset);
  await ui.clickElement('wd-review');
}

describe('chain table', () => {
  it('ids, keys and aliases match the eph.money /r picker (c=rh|arb|base, absent = Ethereum)', () => {
    expect(CHAINS.map((c) => [c.key, c.id, c.hex])).toEqual([['eth', 1, '0x1'], ['rh', 4663, '0x1237'], ['arb', 42161, '0xa4b1'], ['base', 8453, '0x2105']]);
    expect(chainByKey('robinhood')?.id).toBe(4663);
    expect(chainByKey('4663')?.key).toBe('rh');
    expect(chainByKey('arbitrum')?.id).toBe(42161);
    expect(chainByKey('nope')).toBeUndefined();
    expect(chainById(8453)?.fee).toBe('op');
    expect(CHAINS.every((c) => parseInt(c.hex, 16) === c.id)).toBe(true);
  });
  it('first scan start: RH from its first-announcement block, others by lookback', () => {
    expect(startBlock(chainByKey('rh')!, RH_HEAD)).toBe(16_159_000);
    expect(startBlock(chainByKey('eth')!, ETH_HEAD)).toBe(ETH_HEAD - 50_000);
    expect(startBlock(chainByKey('base')!, BASE_HEAD)).toBe(BASE_HEAD - 14 * 43_200);
  });
  it('fee caps: Arbitrum tip 0 and 2x base fee; L1/OP fee == tip (exact sweep)', () => {
    expect(feeCaps('arbitrum', 10_000_000n, 5n)).toEqual({ maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 0n });
    const p = pickGasPrice(10n ** 10n, 10n ** 9n);
    expect(feeCaps('l1', 10n ** 10n, 10n ** 9n)).toEqual({ maxFeePerGas: p, maxPriorityFeePerGas: p });
    expect(gasFromEstimate(21_000n)).toBe(21_000n);
    expect(gasFromEstimate(21_438n)).toBe(25_725n);
  });
  it('error classification: range errors shrink the page, rate limits stop and keep progress', () => {
    expect(isRangeError(new Error('query exceeds max block range 10000'))).toBe(true);
    expect(isRangeError(Object.assign(new Error('Too Many Requests'), { code: 429 }))).toBe(false);
    expect(isRateLimit(Object.assign(new Error('x'), { code: 429 }))).toBe(true);
  });
  it('pay link: c=rh|arb|base like /r, Ethereum link unchanged', () => {
    const meta = `0x${'02'.padEnd(66, '1')}${'03'.padEnd(66, '2')}`;
    expect(payLink(meta, { amount: '0.01', chain: 'rh' })).toMatch(/&a=0\.01&c=rh$/u);
    expect(payLink(meta, { chain: 'eth' })).not.toContain('c=');
    expect(payLink(meta, { chain: 'evil&x=1' })).not.toContain('c=');
  });
});

describe('per-chain scan', () => {
  it('finds one payment on each of the four chains, labels each with its network, keeps separate cursors', async () => {
    const { home, calls, eth, rh, arb, base } = await fourChains();
    await home.getInterface().clickElement('scan');
    const t = text(home.getInterface().content);
    for (const [name, a] of [['ethereum', eth], ['robinhood chain', rh], ['arbitrum one', arb], ['base', base]] as const) {
      expect(t).toContain(`${name}: `);
      expect(t).toContain(a.s.stealthAddress.toLowerCase().slice(2, 10));
    }
    expect(t).toContain('robinhood chain: 0.002 eth');
    expect(t).toContain('base: 0.004 eth');
    // every getLogs ran on the chain it was meant for, and RH started at its announcer block
    const logsOn = (c: string) => calls.filter((x) => x.method === 'eth_getLogs' && x.chain === c).map((x) => parseInt(x.params[0].fromBlock, 16));
    expect(logsOn('0x1237')[0]).toBe(16_159_000);
    expect(logsOn('0x1')[0]).toBe(ETH_HEAD - 50_000);
    // second scan resumes per chain from its own cursor (no rescans, no mixing)
    calls.length = 0;
    await home.getInterface().clickElement('scan');
    expect(logsOn('0x1')).toEqual([]); // already at head
    expect(text(home.getInterface().content).match(/withdraw/gu)?.length).toBeGreaterThanOrEqual(4);
  });

  it('one network only: the dropdown scans just that chain', async () => {
    const { home, calls, rh, eth } = await fourChains();
    const ui = home.getInterface();
    await ui.selectInDropdown('scanChain', 'rh');
    await ui.clickElement('scan-one');
    const t = text(home.getInterface().content);
    expect(t).toContain(rh.s.stealthAddress.toLowerCase().slice(2, 10));
    expect(t).not.toContain(eth.s.stealthAddress.toLowerCase().slice(2, 10));
    expect(new Set(calls.filter((x) => x.method === 'eth_getLogs').map((x) => x.chain))).toEqual(new Set(['0x1237']));
  });

  it('Robinhood Chain not added in MetaMask: clear note, the other chains still scan', async () => {
    const { home, rh, base } = await fourChains({}, { known: ['0x1', '0xa4b1', '0x2105'] });
    await home.getInterface().clickElement('scan');
    const t = text(home.getInterface().content);
    expect(t).toContain('robinhood chain is not in your metamask networks');
    expect(t).toContain('4663');
    expect(t).not.toContain(rh.s.stealthAddress.toLowerCase().slice(2, 10));
    expect(t).toContain(base.s.stealthAddress.toLowerCase().slice(2, 10));
  });

  it('RPC refuses big getLogs ranges: page size halves until it fits, nothing is skipped', async () => {
    const { home, calls, base } = await fourChains({ '0x2105': { maxRange: 5_000 } });
    const ui = home.getInterface();
    await ui.selectInDropdown('scanChain', 'base');
    await ui.clickElement('scan-one');
    let t = text(home.getInterface().content);
    for (let i = 0; i < 12 && t.includes('more blocks left'); i++) {
      await home.getInterface().clickElement('scan-one');
      t = text(home.getInterface().content);
    }
    expect(t).toContain(base.s.stealthAddress.toLowerCase().slice(2, 10));
    const allBase = calls.filter((x) => x.method === 'eth_getLogs' && x.chain === '0x2105' && String(x.params[0].topics?.[1]).endsWith('1')).map((x) => [parseInt(x.params[0].fromBlock, 16), parseInt(x.params[0].toBlock, 16)] as const);
    expect(allBase.every(([f, to]) => to - f + 1 <= 9_999)).toBe(true);
    const ok = allBase.filter(([f, to]) => to - f + 1 <= 5_000);
    // contiguous coverage from the start block to the head
    expect(ok[0]?.[0]).toBe(BASE_HEAD - 14 * 43_200);
    for (let i = 1; i < ok.length; i++) expect(ok[i]?.[0]).toBe((ok[i - 1]?.[1] as number) + 1);
    expect(ok[ok.length - 1]?.[1]).toBe(BASE_HEAD);
  });

  it('rate-limited Robinhood RPC: progress is kept and the next scan resumes after the last good page', async () => {
    const { home, calls, sims } = await fourChains({ '0x1237': { rateLimitAfter: 1, head: 16_159_000 + 30_000_000 } });
    const ui = home.getInterface();
    await ui.selectInDropdown('scanChain', 'rh');
    await ui.clickElement('scan-one');
    expect(text(home.getInterface().content)).toContain('rate limiting');
    sims['0x1237']!.rateLimitAfter = undefined;
    calls.length = 0;
    await home.getInterface().clickElement('scan-one');
    const froms = calls.filter((x) => x.method === 'eth_getLogs' && x.chain === '0x1237').map((x) => parseInt(x.params[0].fromBlock, 16));
    expect(froms[0]).toBe(16_159_000 + 9_999);
  });

  it('migrates 0.2.x state: old payments are Ethereum, the old cursor is reused for Ethereum only (one unlock moves it to 0.5 keys)', async () => {
    const keys = keysFromSignatureAndPin(signPersonal(TEST_PRIV, keysMessage()), TEST_PIN);
    const old = announce(keys.meta, ETH_HEAD - 30_000);
    const state = {
      sigKeys: { version: 2, account: addressOf(TEST_PRIV), meta: keys.meta, ...storedKeyMaterial(keys) },
      lastMeta: keys.meta,
      lastBlock: ETH_HEAD - 10,
      found: [{ stealthAddress: old.s.stealthAddress, ephemeralPublicKey: old.s.ephemeralPublicKey, token: null, blockNumber: ETH_HEAD - 30_000, txHash: `0x${'cd'.repeat(32)}`, caller: PAYER }],
    };
    const snap = await installSnap({ options: { state } as any });
    mockWallet(snap);
    await setupAndUnlock(snap, TEST_PIN, 'keep');
    const { calls } = mockChains(snap, {
      '0x1': { head: ETH_HEAD, baseFee: 10n ** 10n, logs: [], balances: { [old.s.stealthAddress.toLowerCase()]: 10n ** 15n } },
      '0x1237': { head: RH_HEAD, baseFee: 1n, logs: [], balances: {} },
      '0xa4b1': { head: ARB_HEAD, baseFee: 1n, logs: [], balances: {} },
      '0x2105': { head: BASE_HEAD, baseFee: 1n, logs: [], balances: {} },
    });
    const home = await snap.onHomePage();
    expect(text(home.getInterface().content)).toContain(`ethereum, old address: `);
    await home.getInterface().clickElement('scan');
    const ethFroms = calls.filter((x) => x.method === 'eth_getLogs' && x.chain === '0x1').map((x) => parseInt(x.params[0].fromBlock, 16));
    expect(ethFroms[0]).toBe(ETH_HEAD - 9);
    const rhFroms = calls.filter((x) => x.method === 'eth_getLogs' && x.chain === '0x1237').map((x) => parseInt(x.params[0].fromBlock, 16));
    expect(rhFroms[0]).toBe(16_159_000);
    expect(text(home.getInterface().content)).toContain('ethereum, old address: 0.001 eth');
  });

  it('same one-time address announced on two chains: two entries, and H3 blocks collecting one into the other', async () => {
    const eph = new Uint8Array(32).fill(7);
    const snap = await installSnap();
    mockWallet(snap);
    const meta = await setupAndUnlock(snap);
    const a1 = announce(meta, ETH_HEAD - 5, { eph });
    const a2 = announce(meta, ARB_HEAD - 14 * 345_600 + 50_000, { eph });
    const addr = a1.s.stealthAddress.toLowerCase();
    expect(a2.s.stealthAddress.toLowerCase()).toBe(addr);
    const { sent } = mockChains(snap, {
      '0x1': { head: ETH_HEAD, baseFee: 10n ** 10n, logs: [a1.log], balances: { [addr]: 10n ** 15n } },
      '0x1237': { head: RH_HEAD, baseFee: 1n, logs: [], balances: {} },
      '0xa4b1': { head: ARB_HEAD, baseFee: 10_000_000n, logs: [a2.log], balances: { [addr]: 10n ** 15n }, estimate: 21_438n },
      '0x2105': { head: BASE_HEAD, baseFee: 1n, logs: [], balances: {} },
    });
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('scan');
    const t = text(home.getInterface().content);
    expect(t).toContain('ethereum: 0.001 eth');
    expect(t).toContain('arbitrum one: 0.001 eth');
    await withdrawTo(home, 1, a1.s.stealthAddress);
    expect(text(home.getInterface().content)).toContain('blocked (h3)');
    expect(sent).toHaveLength(0);
  });
});

describe('chain-aware withdraw', () => {
  it('Robinhood Chain: signs for chain 4663 from the one-time address, estimated gas (+20%), tip 0, exact accounting', async () => {
    const { home, sent, rh } = await fourChains();
    await home.getInterface().clickElement('scan');
    await withdrawTo(home, 1);
    const review = text(home.getInterface().content);
    expect(review).toContain('robinhood chain (chain id 4663)');
    await home.getInterface().clickElement('wd-confirm');
    expect(text(home.getInterface().content)).toContain('robinhoodchain.blockscout.com/tx/0xefef');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.chain).toBe('0x1237');
    const { tx, from } = decodeSignedTx1559(sent[0]!.raw);
    expect(tx.chainId).toBe(4663n);
    expect(from).toBe(rh.s.stealthAddress.toLowerCase());
    expect(tx.gasLimit).toBe(25_725n);
    expect(tx.maxPriorityFeePerGas).toBe(0n);
    expect(tx.maxFeePerGas).toBe(40_000_000n);
    expect(tx.value + tx.gasLimit * tx.maxFeePerGas).toBe(2n * 10n ** 15n);
    expect(tx.to).toBe(DEST);
  });

  it('Arbitrum One: chain 42161; if gas cannot be estimated it refuses instead of guessing 21000', async () => {
    const ok = await fourChains();
    await ok.home.getInterface().clickElement('scan');
    await withdrawTo(ok.home, 2);
    await ok.home.getInterface().clickElement('wd-confirm');
    const { tx } = decodeSignedTx1559(ok.sent[0]!.raw);
    expect(tx.chainId).toBe(42161n);
    expect(tx.gasLimit).not.toBe(ETH_TRANSFER_GAS);
    expect(text(ok.home.getInterface().content)).toContain('arbiscan.io/tx/');

    const bad = await fourChains({ '0xa4b1': { estimate: 'fail' } });
    await bad.home.getInterface().clickElement('scan');
    await withdrawTo(bad.home, 2);
    expect(text(bad.home.getInterface().content)).toContain('could not estimate the arbitrum one network fee');
    expect(bad.sent).toHaveLength(0);
  });

  it('Base: chain 8453, 21000 gas, L1 data fee reserved from the GasPriceOracle and shown in the review', async () => {
    const { home, sent, base } = await fourChains();
    await home.getInterface().clickElement('scan');
    await withdrawTo(home, 3);
    const review = text(home.getInterface().content);
    expect(review).toContain('base (chain id 8453)');
    expect(review).toContain('l1 data fee reserve');
    await home.getInterface().clickElement('wd-confirm');
    const { tx, from } = decodeSignedTx1559(sent[0]!.raw);
    expect(sent[0]?.chain).toBe('0x2105');
    expect(tx.chainId).toBe(8453n);
    expect(from).toBe(base.s.stealthAddress.toLowerCase());
    expect(tx.gasLimit).toBe(21_000n);
    const gp = pickGasPrice(5_000_000n, 1_000_000n);
    expect(tx.maxFeePerGas).toBe(gp);
    expect(tx.maxPriorityFeePerGas).toBe(gp);
    expect(tx.value + 21_000n * gp + l1Reserve(1_120_000_000n)).toBe(4n * 10n ** 15n);
    expect(text(home.getInterface().content)).toContain('basescan.org/tx/');
  });

  it('Base USDC: no ETH for L2 + L1 fee -> H5 text, nothing sent; with ETH -> full ERC-20 transfer on 8453', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const meta = await setupAndUnlock(snap);
    const a = announce(meta, BASE_HEAD - 14 * 43_200 + 50_000, { token: BASE_USDC, units: 25_000_000n });
    const sims: Record<string, ChainSim> = {
      '0x1': { head: ETH_HEAD, baseFee: 1n, logs: [], balances: {} },
      '0x1237': { head: RH_HEAD, baseFee: 1n, logs: [], balances: {} },
      '0xa4b1': { head: ARB_HEAD, baseFee: 1n, logs: [], balances: {} },
      '0x2105': { head: BASE_HEAD, baseFee: 5_000_000n, prio: 1_000_000n, logs: [a.log], balances: {}, tokenUnits: 25_000_000n, estimate: 60_000n, l1Bound: 2_000_000_000n },
    };
    const { sent } = mockChains(snap, sims);
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('scan');
    expect(text(home.getInterface().content)).toContain('base: 25 usdc');
    await withdrawTo(home, 0, DEST, 'token');
    expect(text(home.getInterface().content)).toContain('h5');
    expect(sent).toHaveLength(0);
    sims['0x2105']!.balances[a.s.stealthAddress.toLowerCase()] = 10n ** 15n;
    await home.getInterface().clickElement('wd-review');
    await home.getInterface().clickElement('wd-confirm');
    const { tx } = decodeSignedTx1559(sent[0]!.raw);
    expect(tx.chainId).toBe(8453n);
    expect(tx.to).toBe(BASE_USDC);
    expect(tx.data).toBe(encodeTransfer(DEST, 25_000_000n));
    expect(tx.gasLimit).toBe(72_000n);
  });

  it('provider ignores the switch on withdraw: refuses for the payment chain, signs nothing', async () => {
    const r = await fourChains();
    await r.home.getInterface().clickElement('scan');
    await withdrawTo(r.home, 1);
    Object.defineProperty(r.chain, 'current', { get: () => '0x1', set: () => undefined });
    await r.home.getInterface().clickElement('wd-confirm');
    expect(text(r.home.getInterface().content)).toContain('metamask is not on robinhood chain');
    expect(r.sent).toHaveLength(0);
  });
});

describe('security properties hold across chains', () => {
  it('no PIN, signature or private key in any RPC request on any chain; signed messages stay PIN-free', async () => {
    const { home, calls, w } = await fourChains();
    await home.getInterface().clickElement('scan');
    await withdrawTo(home, 3);
    await home.getInterface().clickElement('wd-confirm');
    await home.getInterface().clickElement('wd-back');
    await withdrawTo(home, 1);
    await home.getInterface().clickElement('wd-confirm');
    const k = keysFromSignatureAndPin(signPersonal(TEST_PRIV, keysMessage()), TEST_PIN);
    const k3 = keysV3FromSignatureAndPin(signPersonal(TEST_PRIV, keysMessage()), TEST_PIN);
    const sig = signPersonal(TEST_PRIV, keysMessage()).slice(2).toLowerCase();
    // provider traffic only (what MetaMask would forward to an RPC node). snap_manageState is MetaMask's encrypted snap storage, not the network.
    const wire = text(calls.filter((c) => !c.method.startsWith('snap_')));
    expect(wire).toContain('eth_sendrawtransaction');
    for (const secret of [TEST_PIN.toLowerCase(), bytesToHex(k.pSpend), bytesToHex(k.pView), bytesToHex(k3.keys.pSpend), bytesToHex(k3.keys.pView), bytesToHex(k3.pqMaster), sig.slice(0, 64), sig.slice(64, 128)]) expect(wire).not.toContain(secret);
    expect(w.signed.every((m) => !m.includes(TEST_PIN))).toBe(true);
    expect(text(home.getInterface().content)).not.toContain(TEST_PIN.toLowerCase());
    // only provider methods the snap needs; no wallet_addEthereumChain, no eth_sendTransaction, no signing via MetaMask during withdraw
    const methods = new Set(calls.map((c) => c.method));
    for (const m of ['wallet_addEthereumChain', 'eth_sendTransaction', 'eth_signTransaction', 'eth_sign']) expect(methods.has(m)).toBe(false);
  });

  it('home pay link with the default network is an Ethereum link (no c=) and holds no key', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    await setupAndUnlock(snap);
    const home = await snap.onHomePage();
    await home.getInterface().typeInField('amount', '0.05');
    await home.getInterface().clickElement('make-link');
    const t = JSON.stringify(home.getInterface().content);
    expect(t).toMatch(/https:\/\/eph\.money\/r#m=st%3Aeth%3A0x[0-9a-f]{132}&a=0\.05/u);
    expect(t).not.toContain('&c=');
  });

  it('home pay link form carries the chosen network', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    await setupAndUnlock(snap);
    const home = await snap.onHomePage();
    const ui = home.getInterface();
    await ui.selectInDropdown('chain', 'base');
    await ui.typeInField('amount', '0.02');
    await ui.clickElement('make-link');
    expect(text(home.getInterface().content)).toContain('a=0.02&c=base');
  });

  it('manifest permissions: 0.6.0 drops endowment:rpc and adds nothing (no network-access, no new endowments)', () => {
    const m = JSON.parse(readFileSync(resolve(__dirname, '..', 'snap.manifest.json'), 'utf8'));
    expect(Object.keys(m.initialPermissions).sort()).toEqual(['endowment:ethereum-provider', 'endowment:lifecycle-hooks', 'endowment:page-home', 'snap_dialog', 'snap_manageState']);
    expect(m.initialPermissions['endowment:lifecycle-hooks']).toEqual({ maxRequestTime: 180000 });
  });
});

describe('eth_getLogs 9,999-block inclusive cap', () => {
  it('chunks >20,000-block scans on Base to <= 9,999 blocks inclusive with zero gaps/overlaps and exact final toBlock', async () => {
    const { home, calls } = await fourChains({ '0x2105': { head: BASE_HEAD, maxRange: 9_999 } });
    const ui = home.getInterface();
    await ui.selectInDropdown('scanChain', 'base');
    await ui.clickElement('scan-one');
    let t = text(home.getInterface().content);
    for (let i = 0; i < 6 && t.includes('more blocks left'); i++) {
      await home.getInterface().clickElement('scan-one');
      t = text(home.getInterface().content);
    }
    const ranges = calls
      .filter((x) => x.method === 'eth_getLogs' && x.chain === '0x2105' && String(x.params[0].topics?.[1]).endsWith('1'))
      .map((x) => [parseInt(x.params[0].fromBlock, 16), parseInt(x.params[0].toBlock, 16)] as const);
    expect(ranges.length).toBeGreaterThan(2);
    expect(ranges[0]?.[0]).toBe(BASE_HEAD - 14 * 43_200);
    for (let i = 0; i < ranges.length; i++) {
      const [lo, hi] = ranges[i]!;
      expect(hi - lo + 1).toBeLessThanOrEqual(9_999);
      if (i > 0) expect(lo).toBe(ranges[i - 1]![1] + 1);
    }
    expect(ranges[ranges.length - 1]?.[1]).toBe(BASE_HEAD);
  });
});
