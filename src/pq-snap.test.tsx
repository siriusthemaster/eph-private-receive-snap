/**
 * 0.3.0 ERC-8441 scheme 3 receive inside the snap (snaps-jest runs the built bundle under SES).
 * Synthetic Sepolia JSON-RPC; the payments are built by the SDK sender, an independent code path from the snap scanner.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { bytesToHex } from '@noble/hashes/utils';
import { COMMITMENTS_SEPOLIA, SEL_COMMIT_KEYS } from '@ephmoney/stealth-receive/pq';

import { pqKeysFromMaster, pqMasterFromSignatureAndPin } from './pq';
import { keysFromSignatureAndPin, keysMessage, storedKeyMaterial } from './sigkeys';
import { keysV3FromSignatureAndPin } from './sigkeys';
import { TEST_PIN, TEST_PRIV, addressOf, answerMigration, answerPins, mockWallet, pqLogFor, shareAndUnlock, signPersonal, trackChain } from './testkit';
import { decodeSignedTx1559 } from './tx';

const gi = async (p: any): Promise<any> => p.getInterface();
const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const SIG = signPersonal(TEST_PRIV, keysMessage());
// 0.5.0+: current keys are generation 3; OLD1 / OLD_PQ are the generation 2 keys (the old address, still scanned).
const V3 = keysV3FromSignatureAndPin(SIG, TEST_PIN);
const S1 = V3.keys;
const PQ = pqKeysFromMaster(bytesToHex(V3.pqMaster));
const OLD1 = keysFromSignatureAndPin(SIG, TEST_PIN);
const OLD_PQ = pqKeysFromMaster(bytesToHex(pqMasterFromSignatureAndPin(SIG, TEST_PIN)));
const STRANGER = pqKeysFromMaster(`0x${'42'.repeat(32)}`);
const DEST = '0x3333333333333333333333333333333333333333';
const PAYER = `0x${'ab'.repeat(20)}`;
const SEP_HEAD = 9_800_000;
const secretsOf = (k = PQ) =>
  [k.master, k.masterKey, k.trackingKey, OLD_PQ.master, OLD_PQ.masterKey, OLD_PQ.trackingKey]
    .map((h) => h.slice(2).toLowerCase())
    .concat([bytesToHex(S1.pSpend), bytesToHex(S1.pView), bytesToHex(OLD1.pSpend), bytesToHex(OLD1.pView), SIG.slice(2, 66).toLowerCase(), TEST_PIN.toLowerCase()]);

function mockSepolia(snap: any, logs: any[], balances: Record<string, bigint>, estimate: bigint | 'fail' = 207_391n) {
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
      case 'eth_estimateGas':
        if (estimate === 'fail') throw new Error('execution reverted');
        return `0x${estimate.toString(16)}`;
      case 'eth_sendRawTransaction': sent.push(req.params[0]); return `0x${'ef'.repeat(32)}`;
      default: return undefined;
    }
  });
  return { chain, calls, sent };
}

async function pqShare(snap: any, method = 'getPqMetaAddress', unlock = true) {
  const p = snap.request({ method, origin: 'https://bench.ephemeral.money' });
  const c = await gi(p);
  expect(c.type).toBe('confirmation');
  await c.ok();
  if (unlock) await answerPins(p);
  const res: any = await p;
  return res.response;
}

describe('scheme 3 over RPC', () => {
  it('getPqMetaAddress: confirm + the usual unlock, 1250 bytes matching an independent derivation, PIN-free signatures, no secret', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const r = await pqShare(snap);
    expect(r.result.schemeId).toBe(3);
    expect(r.result.bytes).toBe(1250);
    expect(r.result.metaAddress).toBe(PQ.metaAddress);
    expect(r.result.metaUri).toBe(PQ.metaUri);
    expect(r.result.commitment).toBe(PQ.commitment);
    expect(w.signed).toEqual([keysMessage(), keysMessage()]); // one unlock, same PIN-free message twice
    for (const m of w.signed) expect(m).not.toContain(TEST_PIN);
    const body = text(r);
    for (const s of secretsOf()) expect(body).not.toContain(s);
  });

  it('scheme 1 and scheme 3 come from the same unlock: no second PIN or signature, scheme 1 address unchanged', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const meta1 = await shareAndUnlock(snap);
    expect(meta1).toBe(S1.meta);
    const r = await pqShare(snap, 'getPqMetaAddress', false);
    expect(r.result.metaAddress).toBe(PQ.metaAddress);
    expect(w.signed).toHaveLength(2);
  });

  it('rejecting the dialog returns 4001 and unlocks nothing', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getPqMetaAddress', origin: 'https://evil.example' });
    const c = await gi(p);
    expect(text(c.content)).toContain('https://evil.example');
    await c.cancel();
    const res: any = await p;
    expect(res.response.error.code).toBe(4001);
    expect(w.signed).toHaveLength(0);
  });

  it('getCommitKeysTx: commitKeys(3, meta) for the Sepolia registry, for the dapp to send; the snap sends nothing', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const chain = trackChain(snap);
    const r = await pqShare(snap, 'getCommitKeysTx');
    expect(r.result.chainId).toBe('0xaa36a7');
    expect(r.result.registry).toBe(COMMITMENTS_SEPOLIA);
    expect(r.result.commitment).toBe(PQ.commitment);
    expect(r.result.tx.to).toBe(COMMITMENTS_SEPOLIA);
    expect(r.result.tx.value).toBe('0x0');
    expect(r.result.tx.data.startsWith(SEL_COMMIT_KEYS)).toBe(true);
    expect(r.result.tx.data).toContain(PQ.metaAddress.slice(2));
    expect(chain.switches).toHaveLength(0);
    const body = text(r);
    for (const s of secretsOf()) expect(body).not.toContain(s);
  });
});

describe('scheme 3 on the home page', () => {
  async function unlocked(logs: any[] = [], balances: Record<string, bigint> = {}, estimate?: bigint | 'fail') {
    const snap = await installSnap();
    const w = mockWallet(snap);
    await shareAndUnlock(snap);
    const m = mockSepolia(snap, logs, balances, estimate);
    const home = await snap.onHomePage();
    return { snap, w, home, ...m };
  }

  it('shows the scheme 3 address and its commitment, never a key', async () => {
    const { home } = await unlocked();
    const body = text(home.getInterface().content);
    expect(body).toContain('erc-8441 scheme 3');
    expect(body).toContain(PQ.metaUri.toLowerCase());
    expect(body).toContain(PQ.commitment.toLowerCase());
    for (const s of secretsOf()) expect(body).not.toContain(s);
  });

  it('Scan Sepolia finds our scheme 3 payment only, on the Sepolia network, with the schemeId 3 filter', async () => {
    const mine = pqLogFor(PQ.metaAddress, 10n ** 14n, SEP_HEAD - 500);
    const theirs = pqLogFor(STRANGER.metaAddress, 10n ** 14n, SEP_HEAD - 400);
    const { home, calls, chain } = await unlocked([mine.log, theirs.log], { [mine.p.stealthAddress.toLowerCase()]: 10n ** 14n });
    await home.getInterface().clickElement('pq-scan');
    const ui = home.getInterface();
    const body = text(ui.content);
    expect(body).toContain('sepolia (scheme 3): checked 2 announcements');
    expect(body).toContain('sepolia (scheme 3): 0.0001 eth');
    expect(body).toContain(mine.p.stealthAddress.slice(2).toLowerCase());
    expect(body).not.toContain(theirs.p.stealthAddress.slice(2).toLowerCase());
    expect(chain.switches).toEqual(['0xaa36a7']);
    const gl = calls.filter((c) => c.method === 'eth_getLogs');
    expect(gl.every((c) => c.chain === '0xaa36a7' && c.params[0].topics[1] === `0x${'0'.repeat(63)}3`)).toBe(true);
    expect(parseInt(gl[0]!.params[0].fromBlock, 16)).toBe(SEP_HEAD - 30 * 7_200);
    for (const s of secretsOf()) expect(body).not.toContain(s);
  });

  it('second scan resumes from the cursor and does not duplicate the payment', async () => {
    const mine = pqLogFor(PQ.metaAddress, 10n ** 14n, SEP_HEAD - 500);
    const { home, calls } = await unlocked([mine.log], { [mine.p.stealthAddress.toLowerCase()]: 10n ** 14n });
    await home.getInterface().clickElement('pq-scan');
    const n = calls.filter((c) => c.method === 'eth_getLogs').length;
    await home.getInterface().clickElement('pq-scan');
    const after = calls.filter((c) => c.method === 'eth_getLogs').slice(n);
    expect(after.every((c) => parseInt(c.params[0].fromBlock, 16) > SEP_HEAD - 1)).toBe(true);
    expect((text(home.getInterface().content).match(/sepolia \(scheme 3\): 0\.0001 eth/gu) ?? []).length).toBe(1);
  });

  it('withdraws a scheme 3 payment: key derived in the snap, signed for Sepolia (11155111) by the one-time address', async () => {
    const mine = pqLogFor(PQ.metaAddress, 10n ** 15n, SEP_HEAD - 500);
    const { home, sent } = await unlocked([mine.log], { [mine.p.stealthAddress.toLowerCase()]: 10n ** 15n });
    await home.getInterface().clickElement('pq-scan');
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    expect(text(ui.content)).toContain('sepolia (scheme 3)');
    await ui.typeInField('to', DEST);
    await ui.clickElement('wd-review');
    expect(text(home.getInterface().content)).toContain('chain id 11155111');
    await home.getInterface().clickElement('wd-confirm');
    expect(sent).toHaveLength(1);
    const { tx, from } = decodeSignedTx1559(sent[0]!);
    expect(tx.chainId).toBe(11155111n);
    expect(from.toLowerCase()).toBe(mine.p.stealthAddress.toLowerCase());
    expect(tx.to.toLowerCase()).toBe(DEST);
    // Sepolia charges new-account state gas (about 207k to a never-used address): the estimate as is (no +20%, which would
    // be refunded to the one-time address as dust), not a flat 21000
    expect(tx.gasLimit).toBe(207_391n);
    expect(tx.value + tx.gasLimit * tx.maxFeePerGas).toBe(10n ** 15n);
    const body = text(home.getInterface().content);
    expect(body).toContain('sepolia.etherscan.io/tx/');
    for (const s of secretsOf()) expect(body).not.toContain(s);
  });

  it('Sepolia withdrawal without a gas estimate is refused, nothing is sent', async () => {
    const mine = pqLogFor(PQ.metaAddress, 10n ** 15n, SEP_HEAD - 500);
    const { home, sent } = await unlocked([mine.log], { [mine.p.stealthAddress.toLowerCase()]: 10n ** 15n }, 'fail');
    await home.getInterface().clickElement('pq-scan');
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.clickElement('wd-review');
    expect(text(home.getInterface().content)).toContain('could not estimate the sepolia network fee');
    expect(sent).toHaveLength(0);
  });

  it('the scheme 1 scan is unchanged: four mainnet networks, no Sepolia', async () => {
    const { home, chain } = await unlocked();
    await home.getInterface().clickElement('scan');
    expect(chain.switches.length).toBeGreaterThan(0);
    expect(chain.switches).not.toContain('0xaa36a7');
  });
});

describe('upgrade from an older session', () => {
  it('a 0.2.x or 0.4.x session is locked on update; one unlock migrates it, scheme 3 included, and old payments stay', async () => {
    const state = {
      sigKeys: { version: 2, account: addressOf(TEST_PRIV), meta: OLD1.meta, ...storedKeyMaterial(OLD1) },
      lastMeta: OLD1.meta,
      lastBlock: null,
      found: [],
    };
    const snap = await installSnap({ options: { state } as any });
    const w = mockWallet(snap);
    const home = await snap.onHomePage();
    expect(text(home.getInterface().content)).toContain('version 0.5 needs one new unlock');
    const p = snap.request({ method: 'getPqMetaAddress', origin: 'https://bench.ephemeral.money' });
    await (await gi(p)).ok();
    await answerPins(p);
    await answerMigration(p, 'keep');
    const r: any = (await p).response;
    expect(r.result.metaAddress).toBe(PQ.metaAddress);
    expect(r.result.metaAddress).not.toBe(OLD_PQ.metaAddress);
    const body = text((await snap.onHomePage()).getInterface().content);
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    expect(body).toContain(PQ.metaUri.toLowerCase());
    expect(body).toContain(`st:eth:${S1.meta}`);
    expect(body).toContain('old address (keys from before 0.5)');
  });
});
