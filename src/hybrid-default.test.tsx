/**
 * 0.8.0 hybrid by default, through the home page (snaps-jest runs the built bundle under SES):
 * - register scheme 3 next to scheme 1 on the chosen network (data only, the snap never sends),
 * - "Check my registration" reads both schemes and lists exactly what is missing (the migration for existing users),
 * - lookup tells a payer to use scheme 3 and why it fell back to scheme 1,
 * - one Scan press finds scheme 3 and scheme 1 payments.
 * Payments are built by the SDK sender and by the scheme 1 helper, independent of the snap's scanner.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { encodeRegisterKeys as encodeRegisterKeys3 } from '@ephmoney/stealth-receive/pq';
import { encodeRegisterKeys as encodeRegisterKeys1 } from '@ephmoney/stealth-receive';
import { hexToBytes } from '@noble/hashes/utils';

import { pqKeysFromMaster } from './pq';
import { keysMessage, keysV3FromSignatureAndPin } from './sigkeys';
import { ANNOUNCEMENT_TOPIC, encodeAnnouncementData, generateStealthAddress } from './stealth';
import { TEST_PIN, TEST_PRIV, addressOf, keysFromSeed, mockWallet, pqLogFor, setupAndUnlock, signPersonal, trackChain } from './testkit';

const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const SIG = signPersonal(TEST_PRIV, keysMessage());
const V3 = keysV3FromSignatureAndPin(SIG, TEST_PIN);
const S1 = V3.keys;
const PQ = pqKeysFromMaster(bytesToHex(V3.pqMaster));
const ME = addressOf(TEST_PRIV).toLowerCase();
const BOB_ADDR = '0x00000000000000000000000000000000000b0b0b';
const BOB1 = keysFromSeed(`0x${'44'.repeat(32)}`);
const BOB3 = pqKeysFromMaster(`0x${'55'.repeat(32)}`);
const OTHER3 = pqKeysFromMaster(`0x${'66'.repeat(32)}`);
const REG = '0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538';
const HEAD = 21_008_000;
const secrets = [bytesToHex(S1.pSpend), bytesToHex(S1.pView), PQ.master.slice(2), PQ.masterKey.slice(2), PQ.trackingKey.slice(2), SIG.slice(2, 66), TEST_PIN].map((s) => s.toLowerCase());

const sel = (sig: string) => bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8);
const bytesRet = (hex: string) => {
  const h = hex.replace(/^0x/u, '');
  return `0x${'20'.padStart(64, '0')}${(h.length / 2).toString(16).padStart(64, '0')}${h.padEnd(Math.ceil(h.length / 64) * 64, '0')}`;
};
const copyables = (x: any, out: string[] = []): string[] => {
  if (x && typeof x === 'object') {
    if (x.type === 'Copyable') out.push(String(x.props.value).toLowerCase());
    for (const v of Object.values(x)) copyables(v, out);
  }
  return out;
};

type Entries = Record<string, string>; // `${registrant}:${scheme}` -> meta hex, on Ethereum

function scheme1Log(meta: string, block: number) {
  const s = generateStealthAddress(meta);
  const md = `0x${s.viewTag.toString(16).padStart(2, '0')}eeeeeeee${'ee'.repeat(20)}${'0'.repeat(48)}38d7ea4c68000`;

  return {
    s,
    log: {
      address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
      topics: [ANNOUNCEMENT_TOPIC, `0x${'0'.repeat(63)}1`, `0x${'0'.repeat(24)}${s.stealthAddress.slice(2).toLowerCase()}`, `0x${'0'.repeat(24)}${'ab'.repeat(20)}`],
      data: encodeAnnouncementData(s.ephemeralPublicKey, md),
      blockNumber: `0x${block.toString(16)}`,
      transactionHash: `0x${'cd'.repeat(32)}`,
      logIndex: '0x0',
    },
  };
}

/** Ethereum only: the registry (stealthMetaAddressOf) and announcement logs. Other chains answer empty. */
function world(snap: any, entries: Entries, logs: any[] = [], balances: Record<string, bigint> = {}) {
  const chain = trackChain(snap);
  const calls: { chain: string; method: string; params: any }[] = [];

  snap.mockJsonRpc((req: any) => {
    calls.push({ chain: chain.current, method: req.method, params: req.params });
    const eth = chain.current === '0x1';

    switch (req.method) {
      case 'eth_blockNumber': return `0x${HEAD.toString(16)}`;
      case 'eth_getCode': return String(req.params[0]).toLowerCase() === REG ? '0x6080' : '0x';
      case 'eth_call': {
        const { to, data } = req.params[0];
        const d = String(data).toLowerCase();

        if (String(to).toLowerCase() === REG && d.startsWith(`0x${sel('stealthMetaAddressOf(address,uint256)')}`)) {
          const who = `0x${d.slice(10 + 24, 10 + 64)}`;
          const scheme = parseInt(d.slice(10 + 64, 10 + 128), 16);

          return bytesRet(eth ? (entries[`${who}:${scheme}`] ?? '') : '');
        }

        return '0x';
      }
      case 'eth_getLogs': {
        if (!eth) return [];
        const f = req.params[0];
        const from = parseInt(f.fromBlock, 16);
        const to = parseInt(f.toBlock, 16);

        return logs.filter((l) => {
          const b = parseInt(l.blockNumber, 16);

          return b >= from && b <= to && f.topics.every((t: string | string[] | null, i: number) => t === null || (Array.isArray(t) ? t : [t]).includes(l.topics[i]));
        });
      }
      case 'eth_getBalance': return `0x${(balances[String(req.params[0]).toLowerCase()] ?? 0n).toString(16)}`;
      case 'eth_getBlockByNumber': return { baseFeePerGas: '0x3b9aca00', timestamp: '0x6740000' };
      default: return undefined;
    }
  });

  return { chain, calls };
}

async function unlockedHome(entries: Entries = {}, logs: any[] = [], balances: Record<string, bigint> = {}) {
  const snap = await installSnap();
  const w = mockWallet(snap);

  await setupAndUnlock(snap);
  const m = world(snap, entries, logs, balances);
  const home = await snap.onHomePage();

  return { snap, home, w, ...m };
}

describe('register both schemes from the home page', () => {
  it('shows scheme 1 and scheme 3 data for the chosen network (Ethereum by default), equal to the SDK encoders, no secret, nothing sent', async () => {
    const { home, w, calls } = await unlockedHome();
    const content = home.getInterface().content;
    const body = text(content);

    expect(body).toContain('to register on ethereum');
    expect(body).toContain('register both schemes');
    expect(body).toContain('erc-8441 is a draft');
    const c = copyables(content);

    expect(c).toContain(encodeRegisterKeys1(S1.meta, 1).toLowerCase());
    expect(c).toContain(encodeRegisterKeys3(hexToBytes(PQ.metaAddress.slice(2)), 3).toLowerCase());
    expect(c).toContain(PQ.metaUri.toLowerCase());
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    expect(calls.some((x) => x.method === 'eth_sendTransaction' || x.method === 'eth_sendRawTransaction')).toBe(false);
    for (const s of secrets) expect(body).not.toContain(s);
  });

  it('the scheme 3 data follows the network dropdown (Sepolia)', async () => {
    const { home } = await unlockedHome();

    await home.getInterface().selectInDropdown('regChain', 'sepolia');
    await home.getInterface().clickElement('reg-check');
    expect(text(home.getInterface().content)).toContain('to register on sepolia');
    expect(copyables(home.getInterface().content)).toContain(encodeRegisterKeys3(hexToBytes(PQ.metaAddress.slice(2)), 3).toLowerCase());
  });
});

describe('Check my registration lists what is missing (migration for existing users)', () => {
  it('scheme 1 registered, scheme 3 missing: one step, scheme 3 only; then complete', async () => {
    const entries: Entries = { [`${ME}:1`]: S1.meta };
    const { home } = await unlockedHome(entries);

    await home.getInterface().clickElement('reg-check');
    let content = home.getInterface().content;
    let body = text(content);

    expect(body).toContain('ethereum: registered.');
    expect(body).toContain('scheme 3 address: not registered yet');
    expect(body).toContain('payers who look you up fall back to scheme 1');
    expect(body).toContain('send this transaction');
    expect(body).toContain('scheme 3: scheme 3 is not registered');
    expect(body).not.toContain('scheme 1: scheme 1');
    const needed = encodeRegisterKeys3(hexToBytes(PQ.metaAddress.slice(2)), 3).toLowerCase();

    expect(copyables(content).filter((x) => x === needed)).toHaveLength(2); // the data in the register block, and in the plan
    entries[`${ME}:3`] = PQ.metaAddress;
    await home.getInterface().clickElement('reg-check');
    content = home.getInterface().content;
    body = text(content);
    expect(body).toContain('scheme 3 address: registered, matches your scheme 3 address');
    expect(body).toContain('hybrid is complete on ethereum');
    expect(body).not.toContain('to finish the hybrid registration');
  });

  it('nothing registered: two steps in order, scheme 1 then scheme 3', async () => {
    const { home } = await unlockedHome();

    await home.getInterface().clickElement('reg-check');
    const body = text(home.getInterface().content);

    expect(body).toContain('send these transactions in order');
    expect(body.indexOf('scheme 1: scheme 1 is not registered')).toBeGreaterThan(-1);
    expect(body.indexOf('scheme 1: scheme 1 is not registered')).toBeLessThan(body.indexOf('scheme 3: scheme 3 is not registered'));
  });

  it('another scheme 3 key is flagged and replaced by a step; the snap sends nothing', async () => {
    const { home, calls } = await unlockedHome({ [`${ME}:1`]: S1.meta, [`${ME}:3`]: OTHER3.metaAddress });

    await home.getInterface().clickElement('reg-check');
    const body = text(home.getInterface().content);

    expect(body).toContain('another scheme 3 address');
    expect(body).toContain('scheme 3: scheme 3 holds another address');
    expect(calls.some((x) => x.method === 'eth_sendTransaction' || x.method === 'eth_sendRawTransaction')).toBe(false);
    for (const s of secrets) expect(body).not.toContain(s);
  });
});

describe('lookup: payers use scheme 3 and fall back to scheme 1 with the reason', () => {
  async function lookUp(entries: Entries) {
    const { home } = await unlockedHome(entries);
    const ui = home.getInterface();

    await ui.typeInField('q', BOB_ADDR);
    await ui.clickElement('lookup');

    return text(home.getInterface().content);
  }

  it('scheme 3 registered: pay to scheme 3', async () => {
    const body = await lookUp({ [`${BOB_ADDR}:1`]: BOB1.meta, [`${BOB_ADDR}:3`]: BOB3.metaAddress });

    expect(body).toContain('pay to: the scheme 3 address (default, hybrid discovery)');
  });

  it('only scheme 1: fall back with the classical-only note and the reason', async () => {
    const body = await lookUp({ [`${BOB_ADDR}:1`]: BOB1.meta });

    expect(body).toContain('pay to: the scheme 1 address, classical-only discovery privacy (no scheme 3 address is registered)');
  });

  it('invalid scheme 3 bytes never block scheme 1', async () => {
    const body = await lookUp({ [`${BOB_ADDR}:1`]: BOB1.meta, [`${BOB_ADDR}:3`]: `0x${'05'.repeat(1250)}` });

    expect(body).toContain('(the scheme 3 entry in the registry is invalid)');
  });

  it('nothing usable: do not pay', async () => {
    const body = await lookUp({});

    expect(body).toContain('do not pay yet: nothing usable is registered under scheme 3 or scheme 1');
  });
});

describe('one Scan covers both schemes', () => {
  it('finds a scheme 3 and a scheme 1 payment with one press, and not a stranger\'s', async () => {
    const mine3 = pqLogFor(PQ.metaAddress, 10n ** 15n, HEAD - 500);
    const mine1 = scheme1Log(S1.meta, HEAD - 400);
    const stranger3 = pqLogFor(BOB3.metaAddress, 10n ** 15n, HEAD - 300);
    const stranger1 = scheme1Log(BOB1.meta, HEAD - 200);
    const { home, calls } = await unlockedHome(
      {},
      [mine3.log, mine1.log, stranger3.log, stranger1.log],
      { [mine3.p.stealthAddress.toLowerCase()]: 10n ** 15n, [mine1.s.stealthAddress.toLowerCase()]: 10n ** 15n },
    );

    expect(text(home.getInterface().content)).toContain('scans scheme 3 and scheme 1 on each network');
    await home.getInterface().clickElement('scan');
    const body = text(home.getInterface().content);

    expect(body).toContain(mine3.p.stealthAddress.slice(2).toLowerCase());
    expect(body).toContain(mine1.s.stealthAddress.slice(2).toLowerCase());
    expect(body).not.toContain(stranger3.p.stealthAddress.slice(2).toLowerCase());
    expect(body).not.toContain(stranger1.s.stealthAddress.slice(2).toLowerCase());
    expect(body).toContain('(scheme 3)');
    // scheme 3 is read on the same networks, Sepolia included
    expect(calls.some((x) => x.method === 'eth_getLogs' && x.chain === '0xaa36a7')).toBe(true);
    for (const s of secrets) expect(body).not.toContain(s);
  });
});
