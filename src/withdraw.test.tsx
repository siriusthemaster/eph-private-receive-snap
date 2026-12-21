import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';

import { ANNOUNCEMENT_TOPIC, encodeAnnouncementData, generateStealthAddress } from './stealth';
import { decodeSignedTx1559 } from './tx';
import { mockWallet, setupAndUnlock, trackChain } from './testkit';
import { CHAINS } from './chains';
import { encodeTransfer, pickGasPrice, planEth, planToken, safetyChecks, ETH_STATE_GAS_FALLBACK, TOKEN_TRANSFER_GAS_FALLBACK, GLAMSTERDAM_FEE_NOTE } from './withdraw';

const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const PAYER = `0x${'ab'.repeat(20)}`;
const DEST = '0x3333333333333333333333333333333333333333';
const text = (x: unknown) => JSON.stringify(x).toLowerCase();

describe('withdraw planning (pure)', () => {
  it('ETH sweep leaves no dust: value + gas*price == balance', () => {
    const gp = pickGasPrice(10n ** 10n, 10n ** 9n);
    const p = planEth(10n ** 15n, gp);
    expect(p.ok).toBe(true);
    if (p.ok && p.kind === 'eth') expect(p.value + 21000n * gp).toBe(10n ** 15n);
  });
  it('refuses when ETH cannot cover the fee', () => {
    const p = planEth(1000n, 10n ** 9n);
    expect(p.ok).toBe(false);
  });
  it('token withdrawal needs ETH for gas and never suggests a linked top up', () => {
    const p = planToken(USDC, DEST, 25_000_000n, 0n, 10n ** 9n);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toContain('H5');
    const q = planToken(USDC, DEST, 25_000_000n, 10n ** 15n, 10n ** 9n);
    expect(q.ok && q.kind === 'token' && q.data).toBe(encodeTransfer(DEST, 25_000_000n));
  });
  it('safety checks: payer and own addresses are blocked, reuse and fresh funds warn', () => {
    const c = safetyChecks({ to: PAYER, payer: PAYER, ownStealthAddresses: [], pastDestinations: [], receivedSecondsAgo: 60 });
    expect(c.find((x) => x.code === 'H2')?.level).toBe('block');
    expect(c.find((x) => x.code === 'T1')?.level).toBe('warn');
    const d = safetyChecks({ to: DEST, payer: PAYER, ownStealthAddresses: [DEST], pastDestinations: [DEST], receivedSecondsAgo: 99999 });
    expect(d.filter((x) => x.code === 'H3').map((x) => x.level).sort()).toEqual(['block', 'warn']);
  });
  it('Ethereum uses stateGas; fallbacks sit above post-Glamsterdam measurements', () => {
    expect(CHAINS[0].id).toBe(1);
    expect(CHAINS[0].stateGas).toBe(true);
    expect(ETH_STATE_GAS_FALLBACK).toBe(210_000n);
    expect(ETH_STATE_GAS_FALLBACK > 204_600n).toBe(true);
    expect(TOKEN_TRANSFER_GAS_FALLBACK).toBe(160_000n);
    expect(TOKEN_TRANSFER_GAS_FALLBACK > 151_868n).toBe(true);
    expect(GLAMSTERDAM_FEE_NOTE).toContain('network change, not a product fee');
  });
});

async function setup(opts: { token?: boolean; ethWei: bigint; tokenUnits?: bigint; chainId?: string; code?: (addr: string) => string; ethEstimate?: bigint }) {
  const snap = await installSnap();
  mockWallet(snap);
  const meta = await setupAndUnlock(snap);
  const s = generateStealthAddress(meta);
  const tag = s.viewTag.toString(16).padStart(2, '0');
  const md = opts.token ? `0x${tag}a9059cbb${USDC.slice(2)}${(opts.tokenUnits ?? 0n).toString(16).padStart(64, '0')}` : `0x${tag}eeeeeeee${'ee'.repeat(20)}${'0'.repeat(64)}`;
  const log = {
    address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
    topics: [ANNOUNCEMENT_TOPIC, `0x${'0'.repeat(63)}1`, `0x${'0'.repeat(24)}${s.stealthAddress.slice(2).toLowerCase()}`, `0x${'0'.repeat(24)}${PAYER.slice(2)}`],
    data: encodeAnnouncementData(s.ephemeralPublicKey, md),
    blockNumber: '0x1406f9c', // 21000092
    transactionHash: `0x${'cd'.repeat(32)}`,
  };
  const sent: string[] = [];
  const chain = trackChain(snap, { start: opts.chainId ?? '0x1' });
  snap.mockJsonRpc((req: any) => {
    switch (req.method) {
      case 'eth_blockNumber': return '0x1408e80';
      case 'eth_getLogs': {
        if (chain.current !== '0x1') return []; // the payment exists only on Ethereum
        const b = 21000092;
        return parseInt(req.params[0].fromBlock, 16) <= b && b <= parseInt(req.params[0].toBlock, 16) ? [log] : [];
      }
      case 'eth_getBalance': return req.params[0].toLowerCase() === s.stealthAddress.toLowerCase() ? `0x${opts.ethWei.toString(16)}` : '0x0';
      case 'eth_call': return `0x${(opts.tokenUnits ?? 0n).toString(16).padStart(64, '0')}`;
      case 'eth_getBlockByNumber': return req.params[0] === 'latest' ? { baseFeePerGas: '0x2540be400', timestamp: '0x6740000' } : { timestamp: '0x6700000' }; // base fee 10 gwei, received long ago
      case 'eth_maxPriorityFeePerGas': return '0x3b9aca00'; // 1 gwei
      case 'eth_getTransactionByHash': return { from: PAYER };
      case 'eth_getCode': return opts.code ? opts.code(String(req.params[0])) : '0x';
      case 'eth_getStorageAt': return `0x${'0'.repeat(64)}`; // empty slot (not a proxy); unmocked methods go to a public RPC
      case 'eth_estimateGas': {
        const call = req.params?.[0] || {};
        // Token transfers keep the 65000 mock; a plain ETH transfer uses 21000 unless the test overrides ethEstimate (e.g. 204600 after Glamsterdam).
        if (call.data && call.data !== '0x') return '0xfde8';
        const ethEst = opts.ethEstimate ?? 21_000n;
        return `0x${ethEst.toString(16)}`;
      }
      case 'eth_getTransactionCount': return '0x0';
      case 'eth_sendRawTransaction': sent.push(req.params[0]); return `0x${'ef'.repeat(32)}`;
      default: return undefined;
    }
  });
  const home = await snap.onHomePage();
  await home.getInterface().clickElement('scan');
  return { snap, home, s, sent, chain };
}

describe('withdraw in the snap (simulation)', () => {
  it('home: scheme 3 address first as the default, scheme 1 with the classical-only note, no PQ spending claim', async () => {
    const { home } = await setup({ ethWei: 10n ** 15n });
    const t = text(home.getInterface().content);
    expect(t).toContain('default receive address (erc-8441 scheme 3)');
    expect(t).toContain('scheme 1: classical-only discovery privacy.');
    expect(t.indexOf('default receive address')).toBeLessThan(t.indexOf('scheme 1 receive address'));
    expect(t).toContain('not post-quantum spending');
    expect(t).toContain('scan scheme 3 only (advanced)');
  });
  it('EIP-7702 poisoning: a destination delegated to a known poisoning delegate gets the P1 warning; a plain one does not', async () => {
    const POISONED = '0x4444444444444444444444444444444444444444';
    const { home } = await setup({ ethWei: 10n ** 16n, code: (a) => (a.toLowerCase() === POISONED.toLowerCase() ? '0xef01007bafbc8c81159fddf5e1b825d7ba88de0007e40a' : '0x') });
    await home.getInterface().clickElement('wd-0');
    let ui = home.getInterface();
    await ui.typeInField('to', POISONED);
    await ui.selectInDropdown('asset', 'eth');
    await ui.clickElement('wd-review');
    let t = text(home.getInterface().content);
    expect(t).toContain('check (p1)');
    expect(t).toContain('address poisoning');
    await home.getInterface().clickElement('wd-edit');
    ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.clickElement('wd-review');
    t = text(home.getInterface().content);
    expect(t).toContain('review withdrawal');
    expect(t).not.toContain('check (p1)');
  });

  it('ETH: review, confirm, signs inside the snap from the one-time address, full sweep', async () => {
    const { home, s, sent } = await setup({ ethWei: 10n ** 15n });
    expect(text(home.getInterface().content)).toContain('withdraw');
    await home.getInterface().clickElement('wd-0');
    let ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.selectInDropdown('asset', 'eth');
    await ui.clickElement('wd-review');
    ui = home.getInterface();
    expect(text(ui.content)).toContain('review withdrawal');
    expect(text(ui.content)).not.toContain('blocked');
    await ui.clickElement('wd-confirm');
    expect(text(home.getInterface().content)).toContain('etherscan.io/tx/0xefef');
    expect(sent).toHaveLength(1);
    const { tx, from } = decodeSignedTx1559(sent[0] as string);
    const gp = pickGasPrice(10n ** 10n, 10n ** 9n);
    expect(from).toBe(s.stealthAddress.toLowerCase());
    expect(tx.to).toBe(DEST);
    expect(tx.value + 21000n * gp).toBe(10n ** 15n);
    expect(tx.maxFeePerGas).toBe(gp);
    expect(tx.chainId).toBe(1n);
    expect(tx.gasLimit).toBe(21_000n);
    // the dapp-facing API still cannot reach any key or withdrawal
  });

  it('home and withdraw show the Glamsterdam network-fee warning on Ethereum', async () => {
    const { home } = await setup({ ethWei: 10n ** 15n });
    const homeText = text(home.getInterface().content);
    expect(homeText).toContain('network fee after glamsterdam');
    expect(homeText).toContain('network change, not a product fee');
    await home.getInterface().clickElement('wd-0');
    expect(text(home.getInterface().content)).toContain('network fee after glamsterdam');
    const ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.selectInDropdown('asset', 'eth');
    await ui.clickElement('wd-review');
    expect(text(home.getInterface().content)).toContain('network fee after glamsterdam');
  });

  it('ETH to a never-used address uses the estimate (about 204600 after Glamsterdam), not a flat 21000', async () => {
    const { home, s, sent } = await setup({ ethWei: 10n ** 16n, ethEstimate: 204_600n });
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.selectInDropdown('asset', 'eth');
    await ui.clickElement('wd-review');
    await home.getInterface().clickElement('wd-confirm');
    expect(sent).toHaveLength(1);
    const { tx, from } = decodeSignedTx1559(sent[0] as string);
    const gp = pickGasPrice(10n ** 10n, 10n ** 9n);
    expect(from).toBe(s.stealthAddress.toLowerCase());
    expect(tx.gasLimit).toBe(204_600n);
    expect(tx.value + 204_600n * gp).toBe(10n ** 16n);
  });

  it('blocks sending back to the payer (H2) and sends nothing', async () => {
    const { home, sent } = await setup({ ethWei: 10n ** 15n });
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', PAYER);
    await ui.clickElement('wd-review');
    const t = text(home.getInterface().content);
    expect(t).toContain('blocked (h2)');
    expect(t).not.toContain('wd-confirm');
    expect(sent).toHaveLength(0);
  });

  it('USDC without ETH for gas: explains H5 and sends nothing; with gas: ERC-20 transfer of the full balance', async () => {
    const noGas = await setup({ token: true, ethWei: 0n, tokenUnits: 25_000_000n });
    expect(text(noGas.home.getInterface().content)).toContain('25 usdc');
    await noGas.home.getInterface().clickElement('wd-0');
    let ui = noGas.home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.selectInDropdown('asset', 'token');
    await ui.clickElement('wd-review');
    expect(text(noGas.home.getInterface().content)).toContain('h5');
    expect(noGas.sent).toHaveLength(0);

    const withGas = await setup({ token: true, ethWei: 10n ** 16n, tokenUnits: 25_000_000n });
    await withGas.home.getInterface().clickElement('wd-0');
    ui = withGas.home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.selectInDropdown('asset', 'token');
    await ui.clickElement('wd-review');
    await withGas.home.getInterface().clickElement('wd-confirm');
    expect(withGas.sent).toHaveLength(1);
    const { tx, from } = decodeSignedTx1559(withGas.sent[0] as string);
    expect(from).toBe(withGas.s.stealthAddress.toLowerCase());
    expect(tx.to).toBe(USDC);
    expect(tx.value).toBe(0n);
    expect(tx.data).toBe(encodeTransfer(DEST, 25_000_000n));
    expect(tx.gasLimit).toBe(78_000n); // 65000 estimate + 20%
  });

  it('E1: a token whose permit is checked with ecrecover only gets the E1 warning; a 1271-capable one does not', async () => {
    const permitOnly = `0x6080604052${'63d505accf'}${'00'.repeat(220)}`;
    const with1271 = `0x6080604052${'63d505accf'}14${'631626ba7e'}${'00'.repeat(220)}`;
    for (const [code, warn] of [[permitOnly, true], [with1271, false]] as const) {
      const { home, sent } = await setup({ token: true, ethWei: 10n ** 16n, tokenUnits: 25_000_000n, code: (a) => (a.toLowerCase() === USDC.toLowerCase() ? code : '0x') });
      await home.getInterface().clickElement('wd-0');
      const ui = home.getInterface();
      await ui.typeInField('to', DEST);
      await ui.selectInDropdown('asset', 'token');
      await ui.clickElement('wd-review');
      const t = text(home.getInterface().content);
      expect(t).toContain('review withdrawal');
      if (warn) {
        expect(t).toContain('check (e1)');
        expect(t).toContain('ecrecover only');
      } else {
        expect(t).not.toContain('check (e1)');
      }
      expect(sent).toHaveLength(0);
    }
  });

  it('rejects an invalid destination', async () => {
    const { home, sent } = await setup({ ethWei: 10n ** 15n });
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', '0x1234');
    await ui.clickElement('wd-review');
    expect(text(home.getInterface().content)).toContain('valid 0x address');
    expect(sent).toHaveLength(0);
  });

  it('after Lock the review screen cannot sign: confirm shows Locked and nothing is sent', async () => {
    const { snap, home, sent } = await setup({ ethWei: 10n ** 15n });
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.clickElement('wd-review');
    expect(text(home.getInterface().content)).toContain('review withdrawal');
    const other = await snap.onHomePage();
    await other.getInterface().clickElement('lock');
    await home.getInterface().clickElement('wd-confirm');
    expect(text(home.getInterface().content)).toContain('locked.');
    expect(sent).toHaveLength(0);
  });

  it('refuses to sign when MetaMask is not on the payment\'s chain (Ethereum payment, provider stuck on Sepolia)', async () => {
    const { home, sent, chain } = await setup({ ethWei: 10n ** 15n, chainId: '0xaa36a7' });
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.clickElement('wd-review');
    // from now on the provider stays on Sepolia and ignores the switch request
    Object.defineProperty(chain, 'current', { get: () => '0xaa36a7', set: () => undefined });
    await home.getInterface().clickElement('wd-confirm');
    expect(text(home.getInterface().content)).toContain('metamask is not on ethereum');
    expect(sent).toHaveLength(0);
  });
});
