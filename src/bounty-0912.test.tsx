/**
 * Bug bounty 9 Dec 2026 (Snap 0.8.0):
 * - H5 had no gas-source check: a token withdrawal went through when the ETH for gas came from the key wallet.
 * - H2 knew only the announcer: a funder that is not the announcer (relayer announces, sender pays) was not blocked.
 * - Unspendable destinations (zero, dead, precompiles, system contracts, the token contract itself) were accepted.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';

import { TEST_PRIV, addressOf, mockWallet, pqLogFor, setupAndUnlock, trackChain } from './testkit';
import { keysMessage } from './sigkeys';
import { keysV3FromSignatureAndPin } from './sigkeys';
import { signPersonal, TEST_PIN } from './testkit';
import { pqKeysFromMaster } from './pq';
import { bytesToHex } from '@noble/hashes/utils';
import { decodeSignedTx1559 } from './tx';
import {
  SYSTEM_ADDRESS,
  TRANSFER_TOPIC,
  destinationBlock,
  fundingChecks,
  l1Of,
  linkedAddr,
  parseEthTransferLog,
  parseTokenTransferLog,
  unspendableName,
  type FundingEvidence,
} from './withdraw';

const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const SIG = signPersonal(TEST_PRIV, keysMessage());
const PQ = pqKeysFromMaster(bytesToHex(keysV3FromSignatureAndPin(SIG, TEST_PIN).pqMaster));
const KEY_WALLET = addressOf(TEST_PRIV).toLowerCase();
const TOKEN = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238'; // Sepolia USDC, 6 decimals
const ANNOUNCER_CALLER = `0x${'ab'.repeat(20)}`; // a relayer
const FUNDER = `0x${'f1'.repeat(20)}`; // the sender's own wallet that paid the token in
const FRESH = `0x${'fe'.repeat(20)}`; // a fresh wallet nobody knows
const REGISTRANT = `0x${'5e'.repeat(20)}`; // has a meta-address in the ERC-6538 registry
const DEST = '0x3333333333333333333333333333333333333333';
const HEAD = 12_000_000; // after Glamsterdam on Sepolia (11,856,337): EIP-7708 ETH logs exist
const PAY_BLOCK = HEAD - 500;
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;
const word = (n: bigint) => n.toString(16).padStart(64, '0');
const EMPTY_BYTES = `0x${word(32n)}${word(0n)}`;
const META_BYTES = `0x${word(32n)}${word(66n)}02${'11'.repeat(32)}03${'22'.repeat(32)}${'0'.repeat(60)}`;

/** A scheme 3 token payment: the SDK's native metadata with the token selector and address swapped in. */
function tokenPayment(amount: bigint) {
  const mine = pqLogFor(PQ.metaAddress, amount, PAY_BLOCK, ANNOUNCER_CALLER);
  // metadata = view tag, then 0xeeeeeeee and 0xee..ee for native ETH: anchor on the view tag and the amount so a random byte
  // of the ephemeral key that happens to be 0xe.. cannot shift the match
  const tag = Number(mine.p.viewTag).toString(16).padStart(2, '0');
  const native = `${tag}eeeeeeee${'ee'.repeat(20)}${amount.toString(16).padStart(64, '0')}`;
  expect(mine.log.data.split(native)).toHaveLength(2);
  mine.log.data = mine.log.data.replace(native, `${tag}a9059cbb${TOKEN.slice(2)}${amount.toString(16).padStart(64, '0')}`);
  return mine;
}

type Sim = { ethLogs?: { from: string; value: bigint; block: number; tx: string }[]; tokenFrom?: string; failEthLogs?: boolean; txFrom?: Record<string, string> };

async function sepoliaTokenSnap(sim: Sim) {
  const snap = await installSnap();
  mockWallet(snap);
  await setupAndUnlock(snap);
  const pay = tokenPayment(5_000_000n);
  const stealth = pay.p.stealthAddress.toLowerCase();
  const chain = trackChain(snap);
  const sent: string[] = [];
  const logs: any[] = [pay.log];
  if (sim.tokenFrom) {
    logs.push({ address: TOKEN, topics: [TRANSFER_TOPIC, topic(sim.tokenFrom), topic(stealth)], data: `0x${word(5_000_000n)}`, blockNumber: `0x${PAY_BLOCK.toString(16)}`, transactionHash: `0x${'aa'.repeat(32)}` });
  }
  for (const e of sim.ethLogs ?? []) {
    logs.push({ address: SYSTEM_ADDRESS, topics: [TRANSFER_TOPIC, topic(e.from), topic(stealth)], data: `0x${word(e.value)}`, blockNumber: `0x${e.block.toString(16)}`, transactionHash: e.tx });
  }
  const txFrom: Record<string, string> = { [`0x${'aa'.repeat(32)}`]: sim.tokenFrom ?? ANNOUNCER_CALLER, ...(sim.txFrom ?? {}) };
  snap.mockJsonRpc((req: any) => {
    const sep = chain.current === '0xaa36a7';
    switch (req.method) {
      case 'eth_requestAccounts':
      case 'eth_accounts':
        return [KEY_WALLET];
      case 'eth_blockNumber': return sep ? `0x${HEAD.toString(16)}` : '0x1408e80';
      case 'eth_getLogs': {
        if (!sep) return [];
        const f = req.params[0];
        if (sim.failEthLogs && String(f.address).toLowerCase() === SYSTEM_ADDRESS) throw new Error('internal error');
        const from = parseInt(f.fromBlock, 16);
        const to = parseInt(f.toBlock, 16);
        return logs.filter((l) => {
          const b = parseInt(l.blockNumber, 16);
          const addrOk = !f.address || String(l.address).toLowerCase() === String(f.address).toLowerCase();
          return addrOk && b >= from && b <= to && f.topics.every((t: string | null, i: number) => t === null || String(l.topics[i]).toLowerCase() === String(t).toLowerCase());
        });
      }
      case 'eth_getBalance': return String(req.params[0]).toLowerCase() === stealth ? `0x${(10n ** 15n).toString(16)}` : '0x0';
      case 'eth_call': {
        const c = req.params[0];
        const to = String(c.to).toLowerCase();
        if (to === TOKEN && String(c.data).startsWith('0x70a08231')) return `0x${word(5_000_000n)}`;
        if (to === TOKEN && String(c.data).startsWith('0x313ce567')) return `0x${word(6n)}`;
        if (to === '0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538') return String(c.data).toLowerCase().includes(REGISTRANT.slice(2)) ? META_BYTES : EMPTY_BYTES;
        return '0x';
      }
      case 'eth_getBlockByNumber': return req.params[0] === 'latest' ? { baseFeePerGas: '0x3b9aca00', timestamp: '0x6740000' } : { timestamp: '0x6700000' };
      case 'eth_maxPriorityFeePerGas': return '0x3b9aca00';
      case 'eth_getTransactionByHash': {
        const h = String(req.params[0]).toLowerCase();
        return { from: txFrom[h] ?? ANNOUNCER_CALLER, to: '0x55649E01B5Df198D18D95b5cc5051630cfD45564', value: '0x0' };
      }
      case 'eth_getCode': return '0x';
      case 'eth_getStorageAt': return `0x${'0'.repeat(64)}`; // empty slot (not a proxy); unmocked methods go to a public RPC
      case 'eth_getTransactionCount': return '0x0';
      case 'eth_estimateGas': return '0x186a0';
      case 'eth_sendRawTransaction': sent.push(req.params[0]); return `0x${'ef'.repeat(32)}`;
      default: return undefined;
    }
  });
  const home = await snap.onHomePage();
  await home.getInterface().clickElement('pq-scan');
  return { home, sent, stealth };
}

async function review(home: any, to: string, asset: 'token' | 'eth') {
  await home.getInterface().clickElement('wd-0');
  const ui = home.getInterface();
  await ui.typeInField('to', to);
  await ui.selectInDropdown('asset', asset);
  await ui.clickElement('wd-review');
  return text(home.getInterface().content);
}

describe('bounty 9 Dec: H5 gas source in the snap (simulation, Sepolia with EIP-7708 logs)', () => {
  it('blocks a token withdrawal when the ETH for gas came from the key wallet (reported case)', async () => {
    const { home, sent } = await sepoliaTokenSnap({ tokenFrom: ANNOUNCER_CALLER, ethLogs: [{ from: KEY_WALLET, value: 10n ** 15n, block: PAY_BLOCK + 10, tx: `0x${'b1'.repeat(32)}` }], txFrom: { [`0x${'b1'.repeat(32)}`]: KEY_WALLET } });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('blocked (h5)');
    expect(t).toContain('your key wallet');
    expect(t).not.toContain('wd-confirm');
    expect(sent).toHaveLength(0);
  });

  it('blocks when the gas came from a wallet with a stealth meta-address in the registry', async () => {
    const { home, sent } = await sepoliaTokenSnap({ tokenFrom: ANNOUNCER_CALLER, ethLogs: [{ from: REGISTRANT, value: 10n ** 15n, block: PAY_BLOCK + 10, tx: `0x${'b2'.repeat(32)}` }], txFrom: { [`0x${'b2'.repeat(32)}`]: REGISTRANT } });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('blocked (h5)');
    expect(t).toContain('erc-6538 registry');
    expect(sent).toHaveLength(0);
  });

  it('blocks when the gas came from the destination itself', async () => {
    const { home, sent } = await sepoliaTokenSnap({ tokenFrom: ANNOUNCER_CALLER, ethLogs: [{ from: DEST, value: 10n ** 15n, block: PAY_BLOCK + 10, tx: `0x${'b3'.repeat(32)}` }], txFrom: { [`0x${'b3'.repeat(32)}`]: DEST } });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('blocked (h5)');
    expect(t).toContain('the destination itself');
    expect(sent).toHaveLength(0);
  });

  it('blocks (fails closed) when the ETH transfer logs cannot be read', async () => {
    const { home, sent } = await sepoliaTokenSnap({ tokenFrom: ANNOUNCER_CALLER, failEthLogs: true });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('blocked (h5)');
    expect(t).toContain('h5 cannot be checked');
    expect(sent).toHaveLength(0);
  });

  it('control: gas from a fresh unregistered wallet passes, the token is sent', async () => {
    const { home, sent, stealth } = await sepoliaTokenSnap({ tokenFrom: ANNOUNCER_CALLER, ethLogs: [{ from: FRESH, value: 10n ** 15n, block: PAY_BLOCK + 10, tx: `0x${'b4'.repeat(32)}` }], txFrom: { [`0x${'b4'.repeat(32)}`]: FRESH } });
    const t = await review(home, DEST, 'token');
    expect(t).not.toContain('blocked (h5)');
    expect(t).not.toContain('blocked (h2)');
    await home.getInterface().clickElement('wd-confirm');
    expect(sent).toHaveLength(1);
    const { tx, from } = decodeSignedTx1559(sent[0] as string);
    expect(from.toLowerCase()).toBe(stealth);
    expect(tx.to.toLowerCase()).toBe(TOKEN);
  });
});

describe('bounty 9 Dec: H2 against the funder, not only the announcer (simulation)', () => {
  it('blocks a withdrawal back to the wallet that paid the token in while a relayer announced it (reported case)', async () => {
    const { home, sent } = await sepoliaTokenSnap({ tokenFrom: FUNDER, ethLogs: [{ from: FRESH, value: 10n ** 15n, block: PAY_BLOCK + 10, tx: `0x${'b4'.repeat(32)}` }], txFrom: { [`0x${'b4'.repeat(32)}`]: FRESH } });
    const t = await review(home, FUNDER, 'token');
    expect(t).toContain('blocked (h2)');
    expect(t).toContain('paid this payment in');
    expect(t).not.toContain('wd-confirm');
    expect(sent).toHaveLength(0);
  });

  it('control: the announcer is still blocked', async () => {
    const { home, sent } = await sepoliaTokenSnap({ tokenFrom: FUNDER });
    const t = await review(home, ANNOUNCER_CALLER, 'token');
    expect(t).toContain('blocked (h2)');
    expect(sent).toHaveLength(0);
  });
});

describe('bounty 9 Dec: unspendable destinations (simulation)', () => {
  for (const [to, asset, words] of [
    ['0x0000000000000000000000000000000000000000', 'token', 'zero address'],
    ['0x000000000000000000000000000000000000dEaD', 'token', 'burn address'],
    ['0x0000000000000000000000000000000000000001', 'eth', 'precompile'],
    [TOKEN, 'token', 'token contract itself'],
  ] as const) {
    it(`refuses ${to} (${asset}) before any review and sends nothing`, async () => {
      const { home, sent } = await sepoliaTokenSnap({ tokenFrom: ANNOUNCER_CALLER });
      const t = await review(home, to, asset);
      expect(t).toContain(words);
      expect(t).toContain('nothing was sent');
      expect(t).not.toContain('wd-confirm');
      expect(sent).toHaveLength(0);
    });
  }
});

const ev = (x: Partial<FundingEvidence>): FundingEvidence => ({ funders: [], fundersRead: true, funderFound: true, gasFrom: [], gasRead: 'ok', registeredGasFrom: [], ...x });

describe('bounty 9 Dec: pure checks', () => {
  it('unspendable list matches the web client, also the L2 alias form and any letter case', () => {
    expect(unspendableName('0x0000000000000000000000000000000000000000')).toBe('the zero address');
    expect(unspendableName('0x000000000000000000000000000000000000DEAD')).toContain('burn');
    for (let i = 1; i <= 0x11; i++) expect(unspendableName(`0x${'0'.repeat(38)}${i.toString(16).padStart(2, '0')}`)).toContain('precompile');
    expect(unspendableName('0x0000000000000000000000000000000000000100')).toContain('P256VERIFY');
    expect(unspendableName('0x1111000000000000000000000000000000001111')).toBe('the L2 alias of the zero address');
    expect(unspendableName(DEST)).toBeUndefined();
    expect(l1Of('0x1111000000000000000000000000000000001111')).toBe('0x0000000000000000000000000000000000000000');
  });

  it('destinationBlock: token contract only blocks a token withdrawal', () => {
    expect(destinationBlock(TOKEN, TOKEN)).toContain('token contract itself');
    expect(destinationBlock(TOKEN, null)).toBeNull();
    expect(destinationBlock(DEST, TOKEN)).toBeNull();
  });

  it('H2: funder blocks (also as L2 alias), unread blocks, unknown funder warns', () => {
    const alias = `0x${((BigInt(FUNDER) + 0x1111000000000000000000000000000000001111n) % (1n << 160n)).toString(16).padStart(40, '0')}`;
    expect(linkedAddr(alias, FUNDER)).toBe(true);
    expect(fundingChecks({ to: FUNDER, tokenWithdrawal: false, ev: ev({ funders: [FUNDER] }), linked: [] })[0]).toMatchObject({ level: 'block', code: 'H2' });
    expect(fundingChecks({ to: alias, tokenWithdrawal: false, ev: ev({ funders: [FUNDER] }), linked: [] })[0]).toMatchObject({ level: 'block', code: 'H2' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: false, ev: ev({ fundersRead: false }), linked: [] })[0]).toMatchObject({ level: 'block', code: 'H2' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: false, ev: ev({ funderFound: false }), linked: [] })[0]).toMatchObject({ level: 'warn', code: 'H2' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: false, ev: ev({ funders: [FUNDER] }), linked: [] })).toEqual([]);
  });

  it('H5: linked, registrant, unread and registry-unread block; unavailable with unexplained ETH warns; ETH withdrawals skip H5', () => {
    const linked = [{ address: KEY_WALLET, why: 'your key wallet' }];
    expect(fundingChecks({ to: DEST, tokenWithdrawal: true, ev: ev({ gasFrom: [KEY_WALLET] }), linked })[0]).toMatchObject({ level: 'block', code: 'H5' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: true, ev: ev({ gasFrom: [REGISTRANT], registeredGasFrom: [REGISTRANT] }), linked })[0]).toMatchObject({ level: 'block', code: 'H5' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: true, ev: ev({ gasRead: 'failed' }), linked })[0]).toMatchObject({ level: 'block', code: 'H5' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: true, ev: ev({ gasFrom: [FRESH], registeredGasFrom: null }), linked })[0]).toMatchObject({ level: 'block', code: 'H5' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: true, ev: ev({ gasRead: 'unavailable', unexplainedEth: 1n }), linked })[0]).toMatchObject({ level: 'warn', code: 'H5' });
    expect(fundingChecks({ to: DEST, tokenWithdrawal: true, ev: ev({ gasRead: 'unavailable', unexplainedEth: 0n }), linked })).toEqual([]);
    expect(fundingChecks({ to: DEST, tokenWithdrawal: true, ev: ev({ gasFrom: [FRESH] }), linked })).toEqual([]);
    expect(fundingChecks({ to: DEST, tokenWithdrawal: false, ev: ev({ gasFrom: [KEY_WALLET] }), linked })).toEqual([]);
  });

  it('log parsers: only SYSTEM_ADDRESS makes an ETH transfer; only the token itself makes a token transfer', () => {
    const l = { address: SYSTEM_ADDRESS, topics: [TRANSFER_TOPIC, topic(FRESH), topic(DEST)], data: `0x${word(5n)}`, blockNumber: '0x10', transactionHash: '0xAB' };
    expect(parseEthTransferLog(l)).toEqual({ from: FRESH, value: 5n, block: 16, tx: '0xab' });
    expect(parseEthTransferLog({ ...l, address: TOKEN })).toBeNull();
    expect(parseTokenTransferLog({ ...l, address: TOKEN }, TOKEN, DEST)).toMatchObject({ from: FRESH, tx: '0xab' });
    expect(parseTokenTransferLog({ ...l, address: FRESH }, TOKEN, DEST)).toBeNull();
  });
});
