/**
 * 0.4.0 ERC-6538 registry inside the snap (snaps-jest runs the built bundle under SES). Synthetic JSON-RPC per network.
 * The snap only prepares registerKeys for the site to send; lookups are public reads.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { COMMITMENTS_SEPOLIA, COMMITTED_TOPIC } from '@ephmoney/stealth-receive/pq';

import { pqKeysFromMaster, pqMasterFromSignatureAndPin } from './pq';
import { keysFromSignatureAndPin, keysMessage } from './sigkeys';
import { keysV3FromSignatureAndPin } from './sigkeys';
import { TEST_PIN, TEST_PRIV, addressOf, answerPins, keysFromSeed, mockWallet, shareAndUnlock, signPersonal, trackChain } from './testkit';
import { namehash } from './registry';

const gi = async (p: any): Promise<any> => p.getInterface();
const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const SIG = signPersonal(TEST_PRIV, keysMessage());
// 0.5.0+: current keys are generation 3; OLD1 / OLD_PQ are the generation 2 keys (the old address, still scanned).
const V3 = keysV3FromSignatureAndPin(SIG, TEST_PIN);
const S1 = V3.keys;
const PQ = pqKeysFromMaster(bytesToHex(V3.pqMaster));
const OLD1 = keysFromSignatureAndPin(SIG, TEST_PIN);
const OLD_PQ = pqKeysFromMaster(bytesToHex(pqMasterFromSignatureAndPin(SIG, TEST_PIN)));
const ME = addressOf(TEST_PRIV).toLowerCase();
const BOB = keysFromSeed(`0x${'44'.repeat(32)}`);
const BOB_ADDR = '0x00000000000000000000000000000000000b0b0b';
const BOB_PQ = pqKeysFromMaster(`0x${'55'.repeat(32)}`);
const ENS_RESOLVER = '0x231b0ee14048e9dccd1d247744d114a4eb5e8e63';
const REG = '0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538';
const SEP = '0xaa36a7';
const SEP_HEAD = 12_400_000;
const secrets = () => [bytesToHex(S1.pSpend), bytesToHex(S1.pView), PQ.master.slice(2), PQ.masterKey.slice(2), PQ.trackingKey.slice(2), SIG.slice(2, 66), TEST_PIN].map((s) => s.toLowerCase());

const sel = (sig: string) => bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8);
const word = (h: string) => h.replace(/^0x/u, '').toLowerCase().padStart(64, '0');
const bytesRet = (hex: string) => {
  const h = hex.replace(/^0x/u, '');
  return `0x${word('20')}${(h.length / 2).toString(16).padStart(64, '0')}${h.padEnd(Math.ceil(h.length / 64) * 64, '0')}`;
};
type Reg = Record<string, Record<string, string>>; // chain -> `${registrant}:${scheme}` -> meta hex

/** A registry world: canonical registry entries per chain, Sepolia commitments + their logs, and ENS on Ethereum. */
function world(snap: any, reg: Reg, commits: Record<string, { meta: string; block: number }> = {}, opts: { noRegistryOn?: string[]; logBytes?: string } = {}) {
  const chain = trackChain(snap);
  const calls: { chain: string; method: string; params: any }[] = [];
  snap.mockJsonRpc((req: any) => {
    calls.push({ chain: chain.current, method: req.method, params: req.params });
    const c = chain.current;
    switch (req.method) {
      case 'eth_blockNumber': return `0x${SEP_HEAD.toString(16)}`;
      case 'eth_getCode': return String(req.params[0]).toLowerCase() === REG && !(opts.noRegistryOn ?? []).includes(c) ? '0x6080' : '0x';
      case 'eth_call': {
        const { to, data } = req.params[0];
        const t = String(to).toLowerCase();
        const d = String(data).toLowerCase();
        if (t === REG && d.startsWith(`0x${sel('stealthMetaAddressOf(address,uint256)')}`)) {
          const who = `0x${d.slice(10 + 24, 10 + 64)}`;
          const scheme = parseInt(d.slice(10 + 64, 10 + 128), 16);
          return bytesRet(reg[c]?.[`${who}:${scheme}`] ?? '');
        }
        if (t === COMMITMENTS_SEPOLIA.toLowerCase() && c === SEP && d.startsWith(`0x${sel('commitmentOf(address,uint256)')}`)) {
          const who = `0x${d.slice(10 + 24, 10 + 64)}`;
          const m = commits[who];
          return `0x${m ? bytesToHex(keccak_256(Buffer.from(m.meta.slice(2), 'hex'))) : '0'.repeat(64)}`;
        }
        if (c === '0x1' && t === '0x00000000000c2e074ec69a0dfb2997ba6c7d2e1e' && d === `0x${sel('resolver(bytes32)')}${word(namehash('bob.eth'))}`) return `0x${word(ENS_RESOLVER)}`;
        if (c === '0x1' && t === '0x00000000000c2e074ec69a0dfb2997ba6c7d2e1e') return `0x${'0'.repeat(64)}`;
        if (c === '0x1' && t === ENS_RESOLVER && d === `0x${sel('addr(bytes32)')}${word(namehash('bob.eth'))}`) return `0x${word(BOB_ADDR)}`;
        return '0x';
      }
      case 'eth_getLogs': {
        const f = req.params[0];
        if (c !== SEP || String(f.address).toLowerCase() !== COMMITMENTS_SEPOLIA.toLowerCase()) return [];
        const who = `0x${String(f.topics[1]).slice(26)}`;
        const m = commits[who];
        const from = parseInt(f.fromBlock, 16);
        const to = parseInt(f.toBlock, 16);
        if (!m || m.block < from || m.block > to) return [];
        const commitment = `0x${bytesToHex(keccak_256(Buffer.from(m.meta.slice(2), 'hex')))}`;
        const h = (opts.logBytes ?? m.meta).slice(2);
        return [{ address: COMMITMENTS_SEPOLIA, topics: [COMMITTED_TOPIC, `0x${word(who)}`, `0x${word('3')}`, commitment], data: bytesRet(h), blockNumber: `0x${m.block.toString(16)}`, transactionHash: `0x${'aa'.repeat(32)}`, logIndex: '0x0' }];
      }
      default: return undefined;
    }
  });
  return { chain, calls };
}

describe('getRegisterKeysTx', () => {
  it('confirm + unlock, then registerKeys(1, own meta) for the canonical registry on the chosen network; the snap sends nothing', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const { chain, calls } = world(snap, {});
    const p = snap.request({ method: 'getRegisterKeysTx', origin: 'https://ephemeral.money', params: { chain: 'sepolia' } });
    const c = await gi(p);
    expect(c.type).toBe('confirmation');
    const dialog = text(c.content);
    expect(dialog).toContain('https://ephemeral.money');
    expect(dialog).toContain('sepolia');
    expect(dialog).toContain('public on-chain');
    expect(dialog).toContain('0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538');
    await c.ok();
    await answerPins(p);
    const res: any = await p;
    const r = res.response.result;
    expect(r.schemeId).toBe(1);
    expect(r.chainId).toBe(SEP);
    expect(r.registry).toBe('0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538');
    expect(r.metaAddress).toBe(`st:eth:${S1.meta}`);
    expect(r.tx).toEqual({ to: '0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538', value: '0x0', data: `0x${sel('registerKeys(uint256,bytes)')}${word('1')}${word('40')}${word('42')}${S1.meta.slice(2).padEnd(192, '0')}` });
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    expect(chain.switches).toHaveLength(0);
    expect(calls.some((x) => x.method === 'eth_sendTransaction' || x.method === 'eth_sendRawTransaction')).toBe(false);
    const body = text(res.response);
    for (const s of secrets()) expect(body).not.toContain(s);
  });

  it('defaults to Ethereum, and rejecting the dialog returns 4001 with no unlock', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    world(snap, {});
    const p = snap.request({ method: 'getRegisterKeysTx', origin: 'https://evil.example' });
    const c = await gi(p);
    expect(text(c.content)).toContain('on ethereum');
    await c.cancel();
    const res: any = await p;
    expect(res.response.error.code).toBe(4001);
    expect(w.signed).toHaveLength(0);
  });

  it('an unknown network is refused before any dialog', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const res: any = await snap.request({ method: 'getRegisterKeysTx', origin: 'https://ephemeral.money', params: { chain: 'goerli' } });
    expect(String(res.response.error.message)).toContain('Unknown network');
  });
});

describe('lookupMetaAddress', () => {
  it('address on Sepolia: scheme 1 entry, and the scheme 3 commitment with bytes verified from the log', async () => {
    const snap = await installSnap();
    const { chain } = world(snap, { [SEP]: { [`${BOB_ADDR}:1`]: BOB.meta } }, { [BOB_ADDR]: { meta: BOB_PQ.metaAddress, block: 12_300_000 } });
    const res: any = await snap.request({ method: 'lookupMetaAddress', origin: 'https://ephemeral.money', params: { query: BOB_ADDR, chain: 'sepolia' } });
    const r = res.response.result;
    expect(r.chainId).toBe(11155111);
    expect(r.address.toLowerCase()).toBe(BOB_ADDR);
    expect(r.scheme1).toEqual({ status: 'ok', meta: BOB.meta, uri: `st:eth:${BOB.meta}` });
    expect(r.scheme3).toEqual({ status: 'none' });
    expect(r.commitment.value).toBe(BOB_PQ.commitment);
    expect(r.commitment.verified).toBe(true);
    expect(r.commitment.uri).toBe(BOB_PQ.metaUri);
    expect(chain.switches).toEqual([SEP]);
  });

  it('a commitment whose log bytes do not match is reported as set but not verified, the wrong bytes are never returned', async () => {
    const snap = await installSnap();
    // commitmentOf answers for BOB_PQ, but the only log carries other (valid) scheme 3 bytes
    world(snap, {}, { [BOB_ADDR]: { meta: BOB_PQ.metaAddress, block: 12_300_000 } }, { logBytes: PQ.metaAddress });
    const res: any = await snap.request({ method: 'lookupMetaAddress', origin: 'https://ephemeral.money', params: { query: BOB_ADDR, chain: 'sepolia' } });
    const r = res.response.result;
    expect(r.commitment.value).toBe(BOB_PQ.commitment);
    expect(r.commitment.verified).toBe(false);
    expect(r.commitment.uri).toBeUndefined();
    expect(text(r)).not.toContain(PQ.metaAddress.slice(2, 200).toLowerCase());
  });

  it('ENS name: resolved on Ethereum, registry read on the chosen network; full scheme 3 bytes are validated', async () => {
    const snap = await installSnap();
    const { chain } = world(snap, { '0x2105': { [`${BOB_ADDR}:1`]: BOB.meta, [`${BOB_ADDR}:3`]: BOB_PQ.metaAddress } });
    const res: any = await snap.request({ method: 'lookupMetaAddress', origin: 'https://ephemeral.money', params: { query: 'Bob.eth', chain: 'base' } });
    const r = res.response.result;
    expect(r.ensName).toBe('bob.eth');
    expect(r.address.toLowerCase()).toBe(BOB_ADDR);
    expect(r.chain).toBe('Base');
    expect(r.scheme1.status).toBe('ok');
    expect(r.scheme3).toEqual({ status: 'ok', uri: BOB_PQ.metaUri });
    expect(r.commitment).toBeUndefined();
    expect(chain.switches).toEqual(['0x2105']); // starts on Ethereum for ENS, then switches to Base
  });

  it('unknown ENS name, invalid entries and a network without the registry give clear answers', async () => {
    const snap = await installSnap();
    world(snap, { '0x1': { [`${BOB_ADDR}:1`]: `0x${('02' + 'ff'.repeat(32)).repeat(2)}` } }, {}, { noRegistryOn: ['0x1237'] });
    const a: any = await snap.request({ method: 'lookupMetaAddress', origin: 'https://x.example', params: { query: 'nobody.eth' } });
    expect(String(a.response.error.message)).toContain('nobody.eth has no ENS resolver');
    const b: any = await snap.request({ method: 'lookupMetaAddress', origin: 'https://x.example', params: { query: BOB_ADDR } });
    expect(b.response.result.scheme1).toEqual({ status: 'invalid', bytes: 66 });
    const c: any = await snap.request({ method: 'lookupMetaAddress', origin: 'https://x.example', params: { query: BOB_ADDR, chain: 'rh' } });
    expect(String(c.response.error.message)).toContain('not deployed on Robinhood Chain');
    const d: any = await snap.request({ method: 'lookupMetaAddress', origin: 'https://x.example', params: { query: '0x12' } });
    expect(String(d.response.error.message)).toContain('not a valid address');
  });
});

describe('registry on the home page', () => {
  async function unlocked(reg: Reg, commits: Record<string, { meta: string; block: number }> = {}) {
    const snap = await installSnap();
    mockWallet(snap);
    await shareAndUnlock(snap);
    const m = world(snap, reg, commits);
    const home = await snap.onHomePage();
    return { snap, home, ...m };
  }

  it('shows the registry section with check and lookup, and no key', async () => {
    const { home } = await unlocked({});
    const body = text(home.getInterface().content);
    expect(body).toContain('registry (erc-6538)');
    expect(body).toContain('check my registration');
    expect(body).toContain('look up');
    expect(body).toContain('shows publicly that this account receives stealth payments');
    for (const s of secrets()) expect(body).not.toContain(s);
  });

  it('Check my registration: not registered, then registered with the scheme 3 commitment on Sepolia', async () => {
    const reg: Reg = { [SEP]: {} };
    const commits: Record<string, { meta: string; block: number }> = {};
    const { home } = await unlocked(reg, commits);
    let ui = home.getInterface();
    await ui.selectInDropdown('regChain', 'sepolia');
    await ui.clickElement('reg-check');
    let body = text(home.getInterface().content);
    expect(body).toContain('sepolia: not registered yet');
    expect(body).toContain('scheme 3 commitment: not set');
    reg[SEP]![`${ME}:1`] = S1.meta;
    commits[ME] = { meta: PQ.metaAddress, block: 12_300_000 };
    ui = home.getInterface();
    await ui.clickElement('reg-check');
    body = text(home.getInterface().content);
    expect(body).toContain('sepolia: registered.');
    expect(body).toContain('scheme 3 commitment: registered, matches');
  });

  it('Check my registration (0.5): the old address from before 0.5 is recognised and the user is asked to register again', async () => {
    const reg: Reg = { '0x1': { [`${ME}:1`]: OLD1.meta }, [SEP]: { [`${ME}:1`]: OLD1.meta } };
    const { home } = await unlocked(reg, { [ME]: { meta: OLD_PQ.metaAddress, block: 12_300_000 } });
    await home.getInterface().clickElement('reg-check');
    expect(text(home.getInterface().content)).toContain('ethereum: your old address (keys from before 0.5) is registered. register again');
    await home.getInterface().selectInDropdown('regChain', 'sepolia');
    await home.getInterface().clickElement('reg-check');
    expect(text(home.getInterface().content)).toContain('scheme 3 commitment: set for your old scheme 3 address');
  });

  it('Check my registration: another meta-address for this account is flagged', async () => {
    const { home } = await unlocked({ '0x1': { [`${ME}:1`]: BOB.meta } });
    await home.getInterface().clickElement('reg-check');
    expect(text(home.getInterface().content)).toContain('ethereum: this account has a different scheme 1 address registered');
  });

  it('Look up shows the receiver, its pay link and the scheme 3 commitment; a bad input shows an error and no stale result', async () => {
    const { home } = await unlocked({ [SEP]: { [`${BOB_ADDR}:1`]: BOB.meta } }, { [BOB_ADDR]: { meta: BOB_PQ.metaAddress, block: 12_300_000 } });
    let ui = home.getInterface();
    await ui.typeInField('q', BOB_ADDR);
    await ui.selectInDropdown('lookupChain', 'sepolia');
    await ui.clickElement('lookup');
    let body = text(home.getInterface().content);
    expect(body).toContain('result on sepolia');
    expect(body).toContain('scheme 1 (secp256k1, erc-5564): registered');
    expect(body).toContain(`st:eth:${BOB.meta}`);
    expect(body).toContain('sepolia is a testnet: no pay link');
    expect(body).not.toContain('https://eph.money/r#m=');
    expect(body).toContain('address found and verified');
    expect(body).toContain(BOB_PQ.commitment.toLowerCase());
    ui = home.getInterface();
    await ui.typeInField('q', 'not an address');
    await ui.clickElement('lookup');
    body = text(home.getInterface().content);
    expect(body).toContain('lookup failed');
    expect(body).not.toContain('result on sepolia');
  });

  it('Look up on Base gives a Base pay link (c=base) for the registered receiver', async () => {
    const { home } = await unlocked({ '0x2105': { [`${BOB_ADDR}:1`]: BOB.meta } });
    const ui = home.getInterface();
    await ui.typeInField('q', BOB_ADDR);
    await ui.selectInDropdown('lookupChain', 'base');
    await ui.clickElement('lookup');
    const body = text(home.getInterface().content);
    expect(body).toContain('pay link for this receiver on base');
    expect(body).toContain(`https://eph.money/r#m=st%3aeth%3a${BOB.meta.toLowerCase()}&c=base`);
  });

  it('receive, scan and the scheme 3 section are still there', async () => {
    const { home } = await unlocked({});
    const body = text(home.getInterface().content);
    expect(body).toContain(`st:eth:${S1.meta}`);
    expect(body).toContain('scan all networks');
    expect(body).toContain('create pay link');
    expect(body).toContain('erc-8441 scheme 3');
    expect(body).toContain(PQ.commitment.toLowerCase());
  });
});

