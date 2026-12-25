/**
 * 0.6.0: ERC-8441 scheme 3 end to end from the home page (snaps-jest runs the built bundle under SES). The 0.6.0-pq dapp RPC
 * (getRegisterKeysTx { schemeId: 3 }, scanPqPayments, withdrawPqPayment) was removed with endowment:rpc; these tests cover the
 * same flows through the home page: registerKeys(3, 1250 bytes) data to copy, Sepolia scan, H2 block on withdraw.
 * Payments are built by the SDK sender (pqLogFor), an independent code path from the snap scanner.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { encodeRegisterKeys } from '@ephmoney/stealth-receive/pq';

import { pqKeysFromMaster } from './pq';
import { keysMessage, keysV3FromSignatureAndPin } from './sigkeys';
import { REGISTRY } from './stealth';
import { TEST_PIN, TEST_PRIV, mockWallet, pqLogFor, setupAndUnlock, signPersonal, trackChain } from './testkit';
import { decodeSignedTx1559 } from './tx';

const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const SIG = signPersonal(TEST_PRIV, keysMessage());
const V3 = keysV3FromSignatureAndPin(SIG, TEST_PIN);
const PQ = pqKeysFromMaster(bytesToHex(V3.pqMaster));
const STRANGER = pqKeysFromMaster(`0x${'42'.repeat(32)}`);
const DEST = '0x3333333333333333333333333333333333333333';
const PAYER = `0x${'ab'.repeat(20)}`;
const SEP_HEAD = 9_800_000;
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
      case 'eth_call': return '0x' + '20'.padStart(64, '0') + '0'.repeat(64); // ERC-6538 registry: nothing registered (0.8.2 H1 destination check)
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
  await setupAndUnlock(snap);
  return { snap, w, ...mockSepolia(snap, logs, balances) };
}

function copyables(x: any, out: string[] = []): string[] {
  if (x && typeof x === 'object') {
    if (x.type === 'Copyable') out.push(x.props.value);
    for (const v of Object.values(x)) copyables(v, out);
  }
  return out;
}

describe('register scheme 3 from the home page', () => {
  it('registerKeys(3, 1250 bytes) data for the canonical registry, equal to the SDK encoder, no secret, nothing sent', async () => {
    const { snap, w, chain, sent } = await unlocked();
    const content = (await snap.onHomePage()).getInterface().content;
    const body = text(content);
    expect(body).toContain('register both schemes');
    expect(body).toContain(REGISTRY.toLowerCase());
    const data = encodeRegisterKeys(hexToBytes(PQ.metaAddress.slice(2)), 3);
    expect(data.slice(0, 10)).toBe('0x042c7aa3'); // registerKeys(uint256,bytes)
    expect((data.length - 2) / 2).toBe(4 + 32 * 3 + 1280); // selector, schemeId, offset, length, 1250 bytes padded to 1280
    expect(copyables(content)).toContain(data);
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    expect(chain.switches).toHaveLength(0);
    expect(sent).toHaveLength(0);
    noSecrets(content);
  });

  it('locked: no scheme 3 section and no register data', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const body = text((await snap.onHomePage()).getInterface().content);
    expect(body).not.toContain('register both schemes');
    expect(body).not.toContain('0x042c7aa3');
  });
});

describe('scheme 3 withdraw from the home page', () => {
  async function found() {
    const mine = pqLogFor(PQ.metaAddress, 10n ** 15n, SEP_HEAD - 500);
    const theirs = pqLogFor(STRANGER.metaAddress, 10n ** 15n, SEP_HEAD - 400);
    const env = await unlocked([mine.log, theirs.log], { [mine.p.stealthAddress.toLowerCase()]: 10n ** 15n });
    const home = await env.snap.onHomePage();
    await home.getInterface().clickElement('pq-scan');
    await home.getInterface().clickElement('pq-scan');
    return { ...env, home, mine, theirs };
  }

  it('back to the paying wallet is blocked (H2), nothing is sent', async () => {
    const { home, sent } = await found();
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', PAYER);
    await ui.clickElement('wd-review');
    const t = text(home.getInterface().content);
    expect(t).toContain('blocked (h2)');
    expect(t).not.toContain('wd-confirm');
    expect(sent).toHaveLength(0);
  });

  it('withdraw signs in the snap from the one-time address for chain 11155111; the result shows no key', async () => {
    const { home, sent, mine, theirs } = await found();
    expect(text(home.getInterface().content)).not.toContain(theirs.p.stealthAddress.slice(2).toLowerCase());
    await home.getInterface().clickElement('wd-0');
    const ui = home.getInterface();
    await ui.typeInField('to', DEST);
    await ui.clickElement('wd-review');
    const review = text(home.getInterface().content);
    expect(review).toContain('chain id 11155111');
    expect(review).toContain(DEST.slice(2));
    expect(sent).toHaveLength(0);
    await home.getInterface().clickElement('wd-confirm');
    expect(sent).toHaveLength(1);
    const { tx, from } = decodeSignedTx1559(sent[0]!);
    expect(tx.chainId).toBe(11155111n);
    expect(from.toLowerCase()).toBe(mine.p.stealthAddress.toLowerCase());
    expect(tx.value + tx.gasLimit * tx.maxFeePerGas).toBe(10n ** 15n); // exact sweep, no dust
    noSecrets(home.getInterface().content);
  });
});
