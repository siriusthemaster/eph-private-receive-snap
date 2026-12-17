/**
 * 0.8.2 regression tests in the snap (simulation, Sepolia, scheme 3 token payment):
 * - E1 permit detector paths in the withdrawal review: EIP-1967 proxy lookup through eth_getStorageAt, ecrecover-only vs
 *   ERC-1271 capable, failed reads and their fallbacks, an ETH withdrawal that must not read the token, and what the user sees
 * - the fixes for the reports of 15 Dec 2026 as wired in the snap: H1 against the destination (key wallet, registered
 *   receiver, unreadable registry), later announcements for the same one-time address, and H2 dust
 * Every RPC method the snap asks for is answered here; an unexpected one fails the test instead of going to a public node.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { bytesToHex } from '@noble/hashes/utils';

import { EIP1967_IMPL_SLOT, SEL_IS_VALID_SIGNATURE, SEL_PERMIT_2612 } from './permitcheck';
import { pqKeysFromMaster } from './pq';
import { keysMessage, keysV3FromSignatureAndPin } from './sigkeys';
import { TEST_PIN, TEST_PRIV, addressOf, mockWallet, pqLogFor, setupAndUnlock, signPersonal, trackChain } from './testkit';
import { H1_KEY_WALLET, H1_REGISTERED, H1_REGISTRY_UNREAD, TRANSFER_TOPIC } from './withdraw';

const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const SIG = signPersonal(TEST_PRIV, keysMessage());
const PQ = pqKeysFromMaster(bytesToHex(keysV3FromSignatureAndPin(SIG, TEST_PIN).pqMaster));
const KEY_WALLET = addressOf(TEST_PRIV).toLowerCase();
const TOKEN = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238'; // Sepolia USDC, 6 decimals
const IMPL = `0x${'1e'.repeat(20)}`;
const RELAYER = `0x${'ab'.repeat(20)}`;
const FRONT_RUNNER = `0x${'a7'.repeat(20)}`;
const LATER_CALLER = `0x${'c2'.repeat(20)}`;
const REGISTRANT = `0x${'5e'.repeat(20)}`;
const DEST = '0x3333333333333333333333333333333333333333';
const REGISTRY = '0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538';
const HEAD = 12_000_000;
const PAY_BLOCK = HEAD - 500;
const AMOUNT = 5_000_000n;
const topic = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;
const word = (n: bigint) => n.toString(16).padStart(64, '0');
const EMPTY_BYTES = `0x${word(32n)}${word(0n)}`;
const META_BYTES = `0x${word(32n)}${word(66n)}02${'11'.repeat(32)}03${'22'.repeat(32)}${'0'.repeat(60)}`;
const slotWord = (a: string) => `0x${'0'.repeat(24)}${a.slice(2)}`;

/** Runtime code with the given PUSH4 selectors, long enough not to count as a small proxy. */
const code = (...sels: string[]) => `0x6080604052${sels.map((s) => `63${s}`).join('14')}${'00'.repeat(220)}`;
const ECRECOVER_ONLY = code(SEL_PERMIT_2612);
const WITH_1271 = code(SEL_PERMIT_2612, SEL_IS_VALID_SIGNATURE);
const NO_PERMIT = code('a9059cbb');
/** An EIP-1967 style proxy: short code, no selectors of its own. */
const PROXY = `0x363d3d373d3d3d363d73${'22'.repeat(20)}5af43d82803e903d91602b57fd5bf3`;

/** The same one-time address announced twice: first ETH only (native metadata), then with the token. */
function announcements() {
  const mine = pqLogFor(PQ.metaAddress, AMOUNT, PAY_BLOCK, RELAYER);
  const tag = Number(mine.p.viewTag).toString(16).padStart(2, '0');
  const native = `${tag}eeeeeeee${'ee'.repeat(20)}${AMOUNT.toString(16).padStart(64, '0')}`;
  expect(mine.log.data.split(native)).toHaveLength(2);
  const ethOnly = { ...mine.log, topics: [...mine.log.topics] };
  const withToken = { ...mine.log, topics: [...mine.log.topics], data: mine.log.data.replace(native, `${tag}a9059cbb${TOKEN.slice(2)}${AMOUNT.toString(16).padStart(64, '0')}`) };
  return { stealth: mine.p.stealthAddress.toLowerCase(), ethOnly, withToken };
}

type Sim = {
  tokenCode?: string;
  implCode?: string;
  /** eth_getStorageAt answer for the token's EIP-1967 slot; default an empty slot. */
  slot?: string;
  failTokenCode?: boolean;
  failSlot?: boolean;
  failImplCode?: boolean;
  /** Front-run: an ETH-only announcement of the same address by another caller comes first. */
  frontRun?: boolean;
  /** A later announcement of the same address, with the token, by another caller. */
  laterCaller?: string;
  /** Token transfers into the one-time address (from, value). Default: the relayer paid the full amount. */
  tokenIn?: { from: string; value: bigint }[];
  failRegistry?: boolean;
};

async function snapWith(sim: Sim) {
  const snap = await installSnap();
  mockWallet(snap);
  await setupAndUnlock(snap);
  const a = announcements();
  const stealth = a.stealth;
  const chain = trackChain(snap);
  const sent: string[] = [];
  const calls: { method: string; params: any[] }[] = [];
  const unexpected: string[] = [];
  const logs: any[] = [];
  if (sim.frontRun) {
    logs.push({ ...a.ethOnly, topics: [...a.ethOnly.topics.slice(0, 3), topic(FRONT_RUNNER)], blockNumber: `0x${(PAY_BLOCK - 1).toString(16)}`, transactionHash: `0x${'f0'.repeat(32)}` });
    logs.push(a.withToken);
  } else {
    logs.push(a.withToken);
  }
  if (sim.laterCaller) {
    logs.push({ ...a.withToken, topics: [...a.withToken.topics.slice(0, 3), topic(sim.laterCaller)], blockNumber: `0x${(PAY_BLOCK + 1).toString(16)}`, transactionHash: `0x${'c2'.repeat(32)}` });
  }
  for (const [i, t] of (sim.tokenIn ?? [{ from: RELAYER, value: AMOUNT }]).entries()) {
    logs.push({ address: TOKEN, topics: [TRANSFER_TOPIC, topic(t.from), topic(stealth)], data: `0x${word(t.value)}`, blockNumber: `0x${PAY_BLOCK.toString(16)}`, transactionHash: `0x${(0xa0 + i).toString(16).repeat(32)}` });
  }
  const txFrom: Record<string, string> = {};
  for (const [i, t] of (sim.tokenIn ?? [{ from: RELAYER, value: AMOUNT }]).entries()) txFrom[`0x${(0xa0 + i).toString(16).repeat(32)}`] = t.from;
  snap.mockJsonRpc((req: any) => {
    const sep = chain.current === '0xaa36a7';
    const params = (req.params ?? []) as any[];
    calls.push({ method: req.method, params });
    switch (req.method) {
      case 'eth_requestAccounts':
      case 'eth_accounts':
        return [KEY_WALLET];
      case 'eth_blockNumber':
        return sep ? `0x${HEAD.toString(16)}` : '0x1408e80';
      case 'eth_getLogs': {
        if (!sep) return [];
        const f = params[0];
        const from = parseInt(f.fromBlock, 16);
        const to = parseInt(f.toBlock, 16);
        return logs.filter((l) => {
          const b = parseInt(l.blockNumber, 16);
          const addrOk = !f.address || String(l.address).toLowerCase() === String(f.address).toLowerCase();
          return addrOk && b >= from && b <= to && f.topics.every((t: string | null, i: number) => t === null || String(l.topics[i]).toLowerCase() === String(t).toLowerCase());
        });
      }
      case 'eth_getBalance':
        return String(params[0]).toLowerCase() === stealth ? `0x${(10n ** 15n).toString(16)}` : '0x0';
      case 'eth_call': {
        const c = params[0];
        const to = String(c.to).toLowerCase();
        if (to === TOKEN && String(c.data).startsWith('0x70a08231')) return `0x${word(AMOUNT)}`;
        if (to === TOKEN && String(c.data).startsWith('0x313ce567')) return `0x${word(6n)}`;
        if (to === REGISTRY) {
          if (sim.failRegistry) throw new Error('registry read failed');
          return String(c.data).toLowerCase().includes(REGISTRANT.slice(2)) ? META_BYTES : EMPTY_BYTES;
        }
        return '0x';
      }
      case 'eth_getCode': {
        const at = String(params[0]).toLowerCase();
        if (at === TOKEN) {
          if (sim.failTokenCode) throw new Error('getCode failed');
          return sim.tokenCode ?? '0x';
        }
        if (at === IMPL) {
          if (sim.failImplCode) throw new Error('getCode failed');
          return sim.implCode ?? '0x';
        }
        return '0x';
      }
      case 'eth_getStorageAt': {
        if (sim.failSlot) throw new Error('getStorageAt failed');
        return sim.slot ?? `0x${'0'.repeat(64)}`;
      }
      case 'eth_getBlockByNumber':
        return params[0] === 'latest' ? { baseFeePerGas: '0x3b9aca00', timestamp: '0x6740000' } : { timestamp: '0x6700000' };
      case 'eth_maxPriorityFeePerGas':
        return '0x3b9aca00';
      case 'eth_getTransactionByHash': {
        const h = String(params[0]).toLowerCase();
        return { from: txFrom[h] ?? RELAYER, to: '0x55649E01B5Df198D18D95b5cc5051630cfD45564', value: '0x0' };
      }
      case 'eth_getTransactionCount':
        return '0x0';
      case 'eth_estimateGas':
        return '0x186a0';
      case 'eth_sendRawTransaction':
        sent.push(params[0]);
        return `0x${'ef'.repeat(32)}`;
      case 'eth_chainId':
      case 'wallet_switchEthereumChain':
      case 'personal_sign':
        return undefined; // answered by trackChain and mockWallet
      default:
        if (!String(req.method).startsWith('eth_')) return undefined; // snap_* and wallet_* are not network reads
        unexpected.push(req.method);
        throw new Error(`unmocked ${req.method}`);
    }
  });
  const home = await snap.onHomePage();
  await home.getInterface().clickElement('pq-scan');
  return { home, sent, calls, unexpected, stealth };
}

async function review(home: any, to: string, asset: 'token' | 'eth') {
  await home.getInterface().clickElement('wd-0');
  const ui = home.getInterface();
  await ui.typeInField('to', to);
  await ui.selectInDropdown('asset', asset);
  await ui.clickElement('wd-review');
  return text(home.getInterface().content);
}

const storageReads = (calls: { method: string; params: any[] }[]) => calls.filter((c) => c.method === 'eth_getStorageAt');
const codeReads = (calls: { method: string; params: any[] }[], at: string) => calls.filter((c) => c.method === 'eth_getCode' && String(c.params[0]).toLowerCase() === at);

describe('E1 permit detector paths in the withdrawal review', () => {
  it('reads the EIP-1967 slot of the token and judges a proxy by its implementation: ecrecover-only warns, confirm stays', async () => {
    const { home, sent, calls, unexpected } = await snapWith({ tokenCode: PROXY, slot: slotWord(IMPL), implCode: ECRECOVER_ONLY });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('review withdrawal');
    expect(t).toContain('check (e1)');
    expect(t).toContain('ecrecover only');
    expect(t).not.toContain('blocked (e1)');
    expect(t).toContain('wd-confirm');
    const reads = storageReads(calls);
    expect(reads).toHaveLength(1);
    expect(String(reads[0]!.params[0]).toLowerCase()).toBe(TOKEN);
    expect(reads[0]!.params[1]).toBe(EIP1967_IMPL_SLOT);
    expect(codeReads(calls, IMPL)).toHaveLength(1);
    expect(sent).toHaveLength(0);
    expect(unexpected).toEqual([]);
  });

  it('a proxy whose implementation has an ERC-1271 path does not warn', async () => {
    const { home, unexpected } = await snapWith({ tokenCode: PROXY, slot: slotWord(IMPL), implCode: WITH_1271 });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('review withdrawal');
    expect(t).not.toContain('check (e1)');
    expect(unexpected).toEqual([]);
  });

  it('a proxy whose implementation has no permit does not warn', async () => {
    const { home, unexpected } = await snapWith({ tokenCode: PROXY, slot: slotWord(IMPL), implCode: NO_PERMIT });
    const t = await review(home, DEST, 'token');
    expect(t).not.toContain('check (e1)');
    expect(unexpected).toEqual([]);
  });

  it('an empty EIP-1967 slot reads no implementation code and judges the token by its own code', async () => {
    const { home, calls, unexpected } = await snapWith({ tokenCode: ECRECOVER_ONLY });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('check (e1)');
    expect(storageReads(calls)).toHaveLength(1);
    expect(codeReads(calls, IMPL)).toHaveLength(0);
    expect(unexpected).toEqual([]);
  });

  it('a slot word with dirty high bytes is not taken as an implementation', async () => {
    const { home, calls } = await snapWith({ tokenCode: PROXY, slot: `0x${'ff'.repeat(12)}${IMPL.slice(2)}`, implCode: ECRECOVER_ONLY });
    const t = await review(home, DEST, 'token');
    expect(t).not.toContain('check (e1)');
    expect(codeReads(calls, IMPL)).toHaveLength(0);
  });

  it('a failed eth_getStorageAt falls back to the token code: an ecrecover-only token still warns', async () => {
    const { home, sent, calls } = await snapWith({ tokenCode: ECRECOVER_ONLY, failSlot: true });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('review withdrawal');
    expect(t).toContain('check (e1)');
    expect(codeReads(calls, IMPL)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('a failed token eth_getCode shows nothing for E1 and the review still opens', async () => {
    const { home, sent } = await snapWith({ tokenCode: ECRECOVER_ONLY, failTokenCode: true });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('review withdrawal');
    expect(t).not.toContain('check (e1)');
    expect(t).toContain('wd-confirm');
    expect(sent).toHaveLength(0);
  });

  it('a failed implementation eth_getCode judges the short proxy alone and does not warn', async () => {
    const { home, calls } = await snapWith({ tokenCode: PROXY, slot: slotWord(IMPL), failImplCode: true });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('review withdrawal');
    expect(t).not.toContain('check (e1)');
    expect(codeReads(calls, IMPL)).toHaveLength(1);
  });

  it('an ETH withdrawal from a token output does not read the token for E1 and shows no E1', async () => {
    const { home, calls, unexpected } = await snapWith({ tokenCode: ECRECOVER_ONLY });
    const t = await review(home, DEST, 'eth');
    expect(t).toContain('review withdrawal');
    expect(t).not.toContain('check (e1)');
    expect(storageReads(calls)).toHaveLength(0);
    expect(codeReads(calls, TOKEN)).toHaveLength(0);
    expect(unexpected).toEqual([]);
  });
});

describe('reports of 15 Dec 2026 as wired in the snap', () => {
  it('H1: withdrawing to the key wallet is blocked, not only warned about', async () => {
    const { home, sent } = await snapWith({});
    const t = await review(home, KEY_WALLET, 'token');
    expect(t).toContain('blocked (h1)');
    expect(t).toContain(H1_KEY_WALLET.toLowerCase().slice(0, 60));
    expect(t).not.toContain('wd-confirm');
    expect(sent).toHaveLength(0);
  });

  it('H1: withdrawing to an address with registered stealth keys is blocked', async () => {
    const { home, sent } = await snapWith({});
    const t = await review(home, REGISTRANT, 'eth');
    expect(t).toContain('blocked (h1)');
    expect(t).toContain(H1_REGISTERED.toLowerCase().slice(0, 60));
    expect(t).not.toContain('wd-confirm');
    expect(sent).toHaveLength(0);
  });

  it('H1: an unreadable registry warns and does not block', async () => {
    const { home } = await snapWith({ failRegistry: true });
    const t = await review(home, DEST, 'eth');
    expect(t).toContain('check (h1)');
    expect(t).toContain(H1_REGISTRY_UNREAD.toLowerCase().slice(0, 60));
    expect(t).not.toContain('blocked (h1)');
    expect(t).toContain('wd-confirm');
  });

  it('H1: a fresh, unregistered destination gets only the general H1 reminder, no 0.8.2 H1 check', async () => {
    const { home } = await snapWith({});
    const t = await review(home, DEST, 'eth');
    expect(t).not.toContain('blocked (h1)');
    for (const s of [H1_KEY_WALLET, H1_REGISTERED, H1_REGISTRY_UNREAD]) expect(t).not.toContain(s.toLowerCase().slice(0, 60));
    expect(t).toContain('wd-confirm');
  });

  it('a front-run ETH-only announcement no longer hides the token of the real one', async () => {
    const { home } = await snapWith({ frontRun: true });
    const r = await review(home, DEST, 'token');
    expect(r).toContain('review withdrawal');
    expect(r).toContain('5 tokens');
  });

  it('H2: the caller of a later announcement of the same address counts as a payer and is blocked', async () => {
    const { home, sent } = await snapWith({ laterCaller: LATER_CALLER });
    const t = await review(home, LATER_CALLER, 'eth');
    expect(t).toContain('blocked (h2)');
    expect(t).toContain('also announced this payment');
    expect(sent).toHaveLength(0);
  });

  it('H2: a dust transfer is not the funding transfer, so the review warns that the funder was not found', async () => {
    const dusty = `0x${'d0'.repeat(20)}`;
    const { home } = await snapWith({ tokenIn: [{ from: dusty, value: 1n }] });
    const t = await review(home, DEST, 'token');
    expect(t).toContain('check (h2)');
    expect(t).not.toContain('blocked (h2)');
  });

  it('H2: the sender of a dust transfer is still a funder, so sending back to it stays blocked', async () => {
    const dusty = `0x${'d0'.repeat(20)}`;
    const { home, sent } = await snapWith({ tokenIn: [{ from: dusty, value: 1n }] });
    const t = await review(home, dusty, 'token');
    expect(t).toContain('blocked (h2)');
    expect(sent).toHaveLength(0);
  });
});
