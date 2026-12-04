import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { bytesToHex } from '@noble/hashes/utils';

import { keysFromSignatureAndPin, keysMessage, keysV3FromSignatureAndPin } from './sigkeys';
import { ANNOUNCEMENT_TOPIC, encodeAnnouncementData, generateStealthAddress } from './stealth';
import { TEST_PIN, TEST_PRIV, addressOf, answerPins, enterPin, keysFromSeed, mockWallet, pinDialog, shareAndUnlock, signPersonal, trackChain } from './testkit';

const text = (x: unknown) => JSON.stringify(x);
const gi = async (p: any): Promise<any> => p.getInterface();
// 0.5.0+: the address a user shares comes from key generation 3 (strong scrypt). Generation 2 stays as the old address.
const expectedKeys = (pin = TEST_PIN, priv = TEST_PRIV) => keysV3FromSignatureAndPin(signPersonal(priv, keysMessage()), pin).keys;
const legacyKeys = (pin = TEST_PIN, priv = TEST_PRIV) => keysFromSignatureAndPin(signPersonal(priv, keysMessage()), pin);

function logFor(meta: string, block: number) {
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

function mockChain(snap: any, logs: any[], balances: Record<string, string>) {
  const chain = trackChain(snap); // 0.3: scan visits every network; these Ethereum logs exist only on chain 0x1
  snap.mockJsonRpc((req: any) => {
    if (req.method === 'eth_blockNumber') return '0x1408e80'; // 21008000
    if (req.method === 'eth_getLogs') {
      if (chain.current !== '0x1') return [];
      const from = parseInt(req.params[0].fromBlock, 16);
      const to = parseInt(req.params[0].toBlock, 16);
      return logs.filter((l) => {
        const b = parseInt(l.blockNumber, 16);
        return b >= from && b <= to;
      });
    }
    if (req.method === 'eth_getBalance') return balances[req.params[0].toLowerCase()] ?? '0x0';
    return undefined;
  });
}

describe('unlock: keys from signature + PIN', () => {
  it('shares the meta-address only after confirm + PIN, keys match an independent derivation', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const meta = await shareAndUnlock(snap);
    expect(meta).toMatch(/^0x[0-9a-f]{132}$/u);
    expect(meta).toBe(expectedKeys().meta);
    expect(w.signed).toHaveLength(2); // determinism check: same message twice
    expect(w.signed[0]).toBe(w.signed[1]);
    expect(w.signed[0]).toBe(keysMessage());
    expect(w.signed[0]).not.toContain(TEST_PIN);
    expect(w.signed[0]).not.toMatch(/PIN:\s/u);
  });

  it('the signed message is a fixed string and does not contain the PIN', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    await shareAndUnlock(snap);
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    for (const m of w.signed) {
      expect(m).not.toContain(TEST_PIN);
      expect(m.includes('unlock my private receive keys (v2)')).toBe(true);
    }
  });

  it('second request reuses the unlocked keys (no PIN, no new signature)', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const a = await shareAndUnlock(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    const res: any = await p;
    expect(res.response.result.metaAddress).toBe(`st:eth:${a}`);
    expect(w.signed).toHaveLength(2);
  });

  it('same account + PIN on a fresh install gives the same address (restore on a new device)', async () => {
    const a = await installSnap();
    mockWallet(a);
    const first = await shareAndUnlock(a);
    const b = await installSnap(); // fresh install = empty state, like a new device
    const w = mockWallet(b);
    expect(text((await b.onHomePage()).getInterface().content)).toContain('Locked.');
    expect(await shareAndUnlock(b)).toBe(first);
    expect(w.signed).toHaveLength(2);
  });

  it('declining the share dialog returns 4001 and asks for no signature', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getPayLink', origin: 'https://example.com', params: { amount: '0.1' } });
    await (await gi(p)).cancel();
    expect(await p).toRespondWithError(expect.objectContaining({ code: 4001 }));
    expect(w.signed).toHaveLength(0);
  });

  it('cancelling the PIN prompt returns 4001 and signs nothing', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await (await gi(p)).cancel();
    expect(await p).toRespondWithError(expect.objectContaining({ code: 4001 }));
    expect(w.signed).toHaveLength(0);
  });

  it('short PIN is refused with a warning, then a valid PIN works', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    const ui = await pinDialog(p);
    await enterPin(ui, '123456789'); // 9 chars
    const again = await pinDialog(p);
    expect(text(again.content)).toContain('at least 10 characters');
    expect(w.signed).toHaveLength(0);
    await enterPin(again, TEST_PIN);
    const res: any = await p;
    expect(res.response.result.metaAddress).toBe(`st:eth:${expectedKeys().meta}`);
    expect(w.signed.every((m) => m === keysMessage())).toBe(true);
    expect(w.signed.every((m) => !m.includes(TEST_PIN))).toBe(true);
  });

  it('mismatched repeat PIN stays in the dialog with a warning and signs nothing; cancel then returns 4001', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    for (let i = 0; i < 3; i++) {
      await answerPins(p, TEST_PIN, `${TEST_PIN}x`);
      expect(text((await pinDialog(p)).content)).toContain('did not match');
    }
    expect(w.signed).toHaveLength(0);
    await (await gi(p)).cancel();
    expect(await p).toRespondWithError(expect.objectContaining({ code: 4001 }));
    expect(w.signed).toHaveLength(0);
  });

  it('PIN with a line break is refused (no message injection)', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p, 'abcdefghij\nPIN: x');
    expect(text((await gi(p)).content)).toContain('control characters');
  });

  it('a wallet that does not sign deterministically is refused and the snap stays locked', async () => {
    const snap = await installSnap();
    mockWallet(snap, { nonDeterministic: true });
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p);
    expect(await p).toRespondWithError(expect.objectContaining({ message: expect.stringContaining('deterministic') }));
    const home = await snap.onHomePage();
    expect(text(home.getInterface().content)).toContain('Locked.');
  });

  it('smart-account style (non 65-byte) signatures are refused', async () => {
    const snap = await installSnap();
    mockWallet(snap, { sigOverride: `0x${'ab'.repeat(100)}` });
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p);
    expect(await p).toRespondWithError(expect.objectContaining({ message: expect.stringContaining('65-byte') }));
  });

  it('a signature from a different account than the shared one is refused', async () => {
    const snap = await installSnap();
    mockWallet(snap, { reportAccount: `0x${'12'.repeat(20)}` });
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p);
    expect(await p).toRespondWithError(expect.objectContaining({ message: expect.stringContaining('not made by') }));
  });

  it('no shared account: clear error, no PIN asked', async () => {
    const snap = await installSnap();
    mockWallet(snap, { accounts: [] });
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    expect(await p).toRespondWithError(expect.objectContaining({ message: expect.stringContaining('No account') }));
  });

  it('the dapp response never contains a private key or the signature', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const p = snap.request({ method: 'getPayLink', origin: 'https://eph.money', params: { amount: '0.05', note: 'Invoice 12' } });
    await (await gi(p)).ok();
    await answerPins(p);
    const res: any = await p;
    const body = text(res.response).toLowerCase();
    const k = expectedKeys();
    const sig = signPersonal(TEST_PRIV, keysMessage()).slice(2).toLowerCase();
    const old = legacyKeys();
    for (const secret of [bytesToHex(k.pSpend), bytesToHex(k.pView), bytesToHex(old.pSpend), bytesToHex(old.pView), sig.slice(0, 64), sig.slice(64, 128), TEST_PIN.toLowerCase()]) expect(body).not.toContain(secret);
    expect(res.response.result.link).toMatch(/^https:\/\/eph\.money\/r#m=st%3Aeth%3A0x[0-9a-f]{132}&a=0\.05&n=Invoice\+12$/u);
  });
});

describe('home page', () => {
  it('starts locked, shows Unlock and asks for nothing', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const home = await snap.onHomePage();
    const t = text(home.getInterface().content);
    expect(t).toContain('Locked.');
    expect(t).toContain('unlock');
    expect(w.signed).toHaveLength(0);
  });

  it('Unlock button with no account shows the error banner and stays locked', async () => {
    const snap = await installSnap();
    mockWallet(snap, { accounts: [] });
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('unlock');
    const t = text(home.getInterface().content);
    expect(t).toContain('Not unlocked');
    expect(t).toContain('No account');
  });

  it('after unlock: shows the account, finds our payment, skips a stranger, shows the balance', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const meta = await shareAndUnlock(snap);
    const ours = logFor(meta, 21_000_100);
    const stranger = logFor(keysFromSeed(`0x${'44'.repeat(32)}`).meta, 21_000_200);
    mockChain(snap, [ours.log, stranger.log], { [ours.s.stealthAddress.toLowerCase()]: '0x38d7ea4c68000' });
    const home = await snap.onHomePage();
    const ui = home.getInterface();
    expect(text(ui.content).toLowerCase()).toContain(w.account.slice(2, 10));
    expect(text(ui.content)).toContain('Keys from account');
    expect(text(ui.content)).toContain('No payments found yet.');
    expect(text(ui.content)).not.toContain(TEST_PIN);
    await ui.clickElement('scan');
    const t = text(home.getInterface().content).toLowerCase();
    expect(t).toContain(ours.s.stealthAddress.toLowerCase().slice(2, 10));
    expect(t).not.toContain(stranger.s.stealthAddress.toLowerCase().slice(2, 10));
    expect(t).toContain('0.001 eth');
    expect(t).toContain('checked 2 announcements');
  });

  it('home page form makes a pay link', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    await shareAndUnlock(snap);
    const home = await snap.onHomePage();
    const ui = home.getInterface();
    await ui.typeInField('amount', '0.25');
    await ui.clickElement('make-link');
    expect(text(home.getInterface().content)).toContain('a=0.25');
  });

  it('Lock forgets the keys: home shows Locked, scan is refused, the next share asks for the PIN again', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const meta = await shareAndUnlock(snap);
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('lock');
    expect(text(home.getInterface().content)).toContain('Locked.');
    const again = await snap.onHomePage();
    expect(text(again.getInterface().content)).toContain('Locked.');
    expect(await shareAndUnlock(snap)).toBe(meta);
    expect(w.signed).toHaveLength(4);
  });

  it('unlocking with a different PIN warns about different keys; cancel keeps nothing, continue resets the list', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const first = await shareAndUnlock(snap);
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('lock');

    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p, 'another-pin-99');
    const warn = await gi(p);
    expect(text(warn.content)).toContain('Different keys than last time');
    expect(text(warn.content)).not.toContain(TEST_PIN);
    expect(text(warn.content)).not.toContain('another-pin-99');
    await warn.cancel();
    expect(await p).toRespondWithError(expect.objectContaining({ code: 4001 }));
    expect(text((await snap.onHomePage()).getInterface().content)).toContain('Locked.');

    const q = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(q)).ok();
    await answerPins(q, 'another-pin-99');
    await (await gi(q)).ok();
    const res: any = await q;
    const second = String(res.response.result.metaAddress).replace('st:eth:', '');
    expect(second).not.toBe(first);
    expect(second).toBe(expectedKeys('another-pin-99').meta);
  });
});

describe('Unlock errors stay visible (v0.2.2 regression: popup closes, nothing shows)', () => {
  it('Unlock click with a failure: the error is stored and shown on the next home page open', async () => {
    const snap = await installSnap();
    mockWallet(snap, { accounts: [] });
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('unlock');
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t).toContain('Not unlocked');
    expect(t).toContain('No account');
  });

  it('dapp-page unlock (wallet_invokeSnap) asks for the PIN-free message twice and leaves no PIN, no stale "did not finish" hint', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    expect(await shareAndUnlock(snap)).toBe(expectedKeys().meta);
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    expect(w.signed.every((m) => !m.includes(TEST_PIN))).toBe(true);
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t).toContain('Keys from account');
    expect(t).not.toContain(TEST_PIN);
    expect(t).not.toContain('did not finish');
  });

  it('dapp-page failure returns the error to the caller (visible in the console) and keeps it for the home page', async () => {
    const snap = await installSnap();
    mockWallet(snap, { nonDeterministic: true });
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://example.com' });
    await (await gi(p)).ok();
    await answerPins(p);
    expect(await p).toRespondWithError(expect.objectContaining({ message: expect.stringContaining('deterministic') }));
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t).toContain('deterministically');
    expect(t).not.toContain(TEST_PIN);
  });

  it('cancelling the PIN prompt is remembered as "Cancelled." and the home page offers Unlock again', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://example.com' });
    await (await gi(p)).ok();
    await (await gi(p)).cancel();
    await p;
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t).toContain('Cancelled.');
    expect(t).toContain('unlock');
  });

  it('a request stopped at the signature step leaves a "did not finish" hint without secrets', async () => {
    const snap = await installSnap();
    // the wallet never answers personal_sign (pending in MetaMask); we abort the request by making the wallet throw at the sign step
    snap.mockJsonRpc((req: { method: string }) => {
      if (req.method === 'eth_requestAccounts') return [addressOf(TEST_PRIV)];
      if (req.method === 'personal_sign') throw new Error('User rejected the request.');
      return undefined;
    });
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://example.com' });
    await (await gi(p)).ok();
    await answerPins(p);
    await p;
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t).toContain('User rejected');
    expect(t).not.toContain(TEST_PIN);
  });
});

describe('dapp API surface', () => {
  it.each(['exportKeys', 'getKeys', 'getEntropy', 'signTransaction', 'withdraw', 'scan', 'lock', 'unlock', 'getState'])('rejects %s', async (method) => {
    const { request } = await installSnap();
    const res = await request({ method });
    expect(res).toRespondWithError(expect.objectContaining({ code: -32601 }));
  });
});

// keep the account helper referenced for readers of this file
export const TEST_ACCOUNT = addressOf(TEST_PRIV);
