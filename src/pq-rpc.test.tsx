/**
 * 0.6.0-pq: ERC-8441 scheme 3 end to end over dapp RPC (snaps-jest runs the built bundle under SES).
 * getRegisterKeysTx { schemeId: 3 } (full 1250 bytes in the canonical ERC-6538 registry), scanPqPayments, withdrawPqPayment.
 * Payments are built by the SDK sender (pqLogFor), an independent code path from the snap scanner.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { encodeRegisterKeys } from '@ephmoney/stealth-receive/pq';

import { pqKeysFromMaster } from './pq';
import { keysMessage, keysV3FromSignatureAndPin } from './sigkeys';
import { REGISTRY } from './stealth';
import { TEST_PIN, TEST_PRIV, answerPins, mockWallet, pqLogFor, shareAndUnlock, signPersonal, trackChain } from './testkit';
import { decodeSignedTx1559 } from './tx';

const gi = async (p: any): Promise<any> => p.getInterface();
const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const SIG = signPersonal(TEST_PRIV, keysMessage());
const V3 = keysV3FromSignatureAndPin(SIG, TEST_PIN);
const PQ = pqKeysFromMaster(bytesToHex(V3.pqMaster));
const STRANGER = pqKeysFromMaster(`0x${'42'.repeat(32)}`);
const DEST = '0x3333333333333333333333333333333333333333';
const PAYER = `0x${'ab'.repeat(20)}`;
const SEP_HEAD = 9_800_000;
const ORIGIN = 'http://localhost:8099';
const secrets = [PQ.master, PQ.masterKey, PQ.trackingKey]
  .map((h) => h.slice(2).toLowerCase())
  .concat([bytesToHex(V3.keys.pSpend), bytesToHex(V3.keys.pView), SIG.slice(2, 66).toLowerCase(), TEST_PIN.toLowerCase()]);
const noSecrets = (x: unknown) => {
  const b = text(x);
  for (const s of secrets) expect(b).not.toContain(s);
};

function mockSepolia(snap: any, logs: any[], balances: Record<string, bigint>) {
  const chain = trackChain(snap);
  const calls: { chain: string; method: string; params: any }[] = [];
  const sent: string[] = [];
  snap.mockJsonRpc((req: any) => {
    calls.push({ chain: chain.current, method: req.method, params: req.params });
    const sep = chain.current === '0xaa36a7';
    switch (req.method) {
      case 'eth_blockNumber': return sep ? `0x${SEP_HEAD.toString(16)}` : '0x1408e80';
      case 'eth_getLogs': {
        if (!sep) return [];
        const f = req.params[0];
        const from = parseInt(f.fromBlock, 16);
        const to = parseInt(f.toBlock, 16);
        return logs.filter((l) => {
          const b = parseInt(l.blockNumber, 16);
          return b >= from && b <= to && f.topics.every((t: string | null, i: number) => t === null || l.topics[i] === t);
        });
      }
      case 'eth_getBalance': return `0x${(balances[String(req.params[0]).toLowerCase()] ?? 0n).toString(16)}`;
      case 'eth_getBlockByNumber': return req.params[0] === 'latest' ? { baseFeePerGas: '0x3b9aca00', timestamp: '0x6740000' } : { timestamp: '0x6700000' };
      case 'eth_maxPriorityFeePerGas': return '0x3b9aca00';
      case 'eth_getTransactionByHash': return { from: PAYER };
      case 'eth_getCode': return '0x';
      case 'eth_getTransactionCount': return '0x0';
      case 'eth_estimateGas': return `0x${(207_391n).toString(16)}`;
      case 'eth_sendRawTransaction': sent.push(req.params[0]); return `0x${'ef'.repeat(32)}`;
      default: return undefined;
    }
  });
  return { chain, calls, sent };
}

async function unlocked(logs: any[] = [], balances: Record<string, bigint> = {}) {
  const snap = await installSnap();
  const w = mockWallet(snap);
  await shareAndUnlock(snap);
  return { snap, w, ...mockSepolia(snap, logs, balances) };
}

async function scanRpc(snap: any) {
  const p = snap.request({ method: 'scanPqPayments', origin: ORIGIN });
  const c = await gi(p);
  expect(c.type).toBe('confirmation');
  expect(text(c.content)).toContain(ORIGIN);
  await c.ok();
  return ((await p) as any).response;
}

describe('getRegisterKeysTx { schemeId: 3 }', () => {
  it('confirm + unlock: registerKeys(3, 1250 bytes) for the canonical registry on Sepolia, equal to the SDK encoder, no secret', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const chain = trackChain(snap);
    const p = snap.request({ method: 'getRegisterKeysTx', origin: ORIGIN, params: { schemeId: 3 } });
    const c = await gi(p);
    expect(c.type).toBe('confirmation');
    const body = text(c.content);
    expect(body).toContain('scheme 3');
    expect(body).toContain('sepolia');
    expect(body).toContain(REGISTRY.toLowerCase());
    await c.ok();
    await answerPins(p);
    const r: any = ((await p) as any).response.result;
    expect(r.schemeId).toBe(3);
    expect(r.chainId).toBe('0xaa36a7');
    expect(r.registry).toBe(REGISTRY);
    expect(r.bytes).toBe(1250);
    expect(r.metaAddress).toBe(PQ.metaUri);
    expect(r.commitment).toBe(PQ.commitment);
    expect(r.tx.to).toBe(REGISTRY);
    expect(r.tx.value).toBe('0x0');
    expect(r.tx.data).toBe(encodeRegisterKeys(hexToBytes(PQ.metaAddress.slice(2)), 3));
    expect(r.tx.data.slice(0, 10)).toBe('0x042c7aa3'); // registerKeys(uint256,bytes)
    expect((r.tx.data.length - 2) / 2).toBe(4 + 32 * 3 + 1280); // selector, schemeId, offset, length, 1250 bytes padded to 1280
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    expect(chain.switches).toHaveLength(0);
    noSecrets(r);
  });

  it('schemeId 3 on a mainnet network is refused before any dialog or unlock', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const res: any = await snap.request({ method: 'getRegisterKeysTx', origin: ORIGIN, params: { schemeId: 3, chain: 'eth' } });
    expect(res.response.error.message).toContain('Sepolia only');
    expect(w.signed).toHaveLength(0);
  });

  it('an unknown schemeId is refused; rejecting the dialog returns 4001 and unlocks nothing', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const bad: any = await snap.request({ method: 'getRegisterKeysTx', origin: ORIGIN, params: { schemeId: 2 } });
    expect(bad.response.error.message).toContain('Unknown schemeId');
    const p = snap.request({ method: 'getRegisterKeysTx', origin: ORIGIN, params: { schemeId: 3 } });
    await (await gi(p)).cancel();
    expect(((await p) as any).response.error.code).toBe(4001);
    expect(w.signed).toHaveLength(0);
  });

  it('scheme 1 registration is unchanged when schemeId is missing or 1', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    trackChain(snap);
    snap.mockJsonRpc((req: any) => (req.method === 'eth_getCode' ? '0x60' : undefined));
    const p = snap.request({ method: 'getRegisterKeysTx', origin: ORIGIN, params: { schemeId: 1, chain: 'sepolia' } });
    await (await gi(p)).ok();
    await answerPins(p);
    const r: any = ((await p) as any).response.result;
    expect(r.schemeId).toBe(1);
    expect(r.tx.data.slice(0, 10)).toBe('0x042c7aa3');
    expect((r.tx.data.length - 2) / 2).toBe(4 + 32 * 3 + 96); // 66 bytes padded to 96
  });
});

describe('scanPqPayments', () => {
  it('after a confirmation, finds our scheme 3 payment only, with public fields only', async () => {
    const mine = pqLogFor(PQ.metaAddress, 10n ** 15n, SEP_HEAD - 500);
    const theirs = pqLogFor(STRANGER.metaAddress, 10n ** 15n, SEP_HEAD - 400, PAYER);
    const { snap, calls } = await unlocked([mine.log, theirs.log], { [mine.p.stealthAddress.toLowerCase()]: 10n ** 15n });
    const r = (await scanRpc(snap)).result;
    expect(r.results[0].chain).toBe('Sepolia (scheme 3)');
    expect(r.results[0].checked).toBe(2);
    expect(r.results[0].done).toBe(true);
    expect(r.payments).toHaveLength(1);
    expect(r.payments[0].stealthAddress.toLowerCase()).toBe(mine.p.stealthAddress.toLowerCase());
    expect(r.payments[0].balanceWei).toBe((10n ** 15n).toString());
    expect(r.payments[0].chainId).toBe(11155111);
    expect(r.payments[0].oldAddress).toBe(false);
    expect(Object.keys(r.payments[0]).sort()).toEqual(['announceTx', 'balanceWei', 'blockNumber', 'chainId', 'oldAddress', 'schemeId', 'stealthAddress', 'token', 'withdrawn']);
    expect(text(r)).not.toContain(theirs.p.stealthAddress.slice(2).toLowerCase());
    expect(calls.filter((c) => c.method === 'eth_getLogs').every((c) => c.chain === '0xaa36a7')).toBe(true);
    noSecrets(r);
  });

  it('cancel returns 4001 and reads no logs', async () => {
    const { snap, calls } = await unlocked();
    const p = snap.request({ method: 'scanPqPayments', origin: ORIGIN });
    await (await gi(p)).cancel();
    expect(((await p) as any).response.error.code).toBe(4001);
    expect(calls.filter((c) => c.method === 'eth_getLogs')).toHaveLength(0);
  });
});

describe('withdrawPqPayment', () => {
  async function found() {
    const mine = pqLogFor(PQ.metaAddress, 10n ** 15n, SEP_HEAD - 500);
    const env = await unlocked([mine.log], { [mine.p.stealthAddress.toLowerCase()]: 10n ** 15n });
    await scanRpc(env.snap);
    return { ...env, mine };
  }

  it('shows every detail, then signs in the snap from the one-time address for chain 11155111 and sends; no key returned', async () => {
    const { snap, sent, mine } = await found();
    const p = snap.request({ method: 'withdrawPqPayment', origin: ORIGIN, params: { stealthAddress: mine.p.stealthAddress, to: DEST } });
    const c = await gi(p);
    expect(c.type).toBe('confirmation');
    const body = text(c.content);
    expect(body).toContain(ORIGIN);
    expect(body).toContain('chain id 11155111');
    expect(body).toContain(DEST.slice(2));
    expect(body).toContain(mine.p.stealthAddress.slice(2).toLowerCase());
    expect(sent).toHaveLength(0);
    await c.ok();
    const r: any = ((await p) as any).response.result;
    expect(sent).toHaveLength(1);
    const { tx, from } = decodeSignedTx1559(sent[0]!);
    expect(tx.chainId).toBe(11155111n);
    expect(from.toLowerCase()).toBe(mine.p.stealthAddress.toLowerCase());
    expect(tx.to.toLowerCase()).toBe(DEST);
    expect(tx.gasLimit).toBe(207_391n);
    expect(tx.value + tx.gasLimit * tx.maxFeePerGas).toBe(10n ** 15n); // exact sweep, no dust
    expect(r.sent).toBe(true);
    expect(r.raw).toBeNull();
    expect(r.hash).toBe(`0x${'ef'.repeat(32)}`);
    expect(r.explorer).toContain('sepolia.etherscan.io/tx/');
    expect(r.valueWei).toBe(tx.value.toString());
    noSecrets(r);
    const again = (await scanRpc(snap)).result;
    expect(again.payments[0].withdrawn).toEqual([r.hash]);
  });

  it('cancel returns 4001 and sends nothing', async () => {
    const { snap, sent, mine } = await found();
    const p = snap.request({ method: 'withdrawPqPayment', origin: ORIGIN, params: { stealthAddress: mine.p.stealthAddress, to: DEST } });
    await (await gi(p)).cancel();
    expect(((await p) as any).response.error.code).toBe(4001);
    expect(sent).toHaveLength(0);
  });

  it('back to the paying wallet is blocked (H2) before any dialog, nothing is sent', async () => {
    const { snap, sent, mine } = await found();
    const res: any = await snap.request({ method: 'withdrawPqPayment', origin: ORIGIN, params: { stealthAddress: mine.p.stealthAddress, to: PAYER } });
    expect(res.response.error.message).toContain('H2');
    expect(res.response.error.message).toContain('Nothing was sent');
    expect(sent).toHaveLength(0);
  });

  it('an address that is not a found payment, or a bad destination, is refused', async () => {
    const { snap, sent } = await found();
    const a: any = await snap.request({ method: 'withdrawPqPayment', origin: ORIGIN, params: { stealthAddress: DEST, to: DEST } });
    expect(a.response.error.message).toContain('scanPqPayments first');
    const b: any = await snap.request({ method: 'withdrawPqPayment', origin: ORIGIN, params: { stealthAddress: DEST, to: 'nope' } });
    expect(b.response.error.message).toContain('valid 0x address');
    expect(sent).toHaveLength(0);
  });
});
