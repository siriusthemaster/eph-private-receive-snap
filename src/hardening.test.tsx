/**
 * 0.5.0 hardening inside the snap (snaps-jest runs the built bundle under SES): masked PIN dialog, weak PIN warning,
 * key generation 3 migration from 0.4.x state (old address stays scannable and withdrawable), idle auto-lock,
 * decoy balance reads and manual broadcast (RPC privacy options).
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import { pqMasterFromSignatureAndPin } from './pq';
import { keysFromSignatureAndPin, keysMessage, keysV3FromSignatureAndPin, storedKeyMaterial } from './sigkeys';
import { ANNOUNCEMENT_TOPIC, encodeAnnouncementData, generateStealthAddress } from './stealth';
import { TEST_PIN, TEST_PRIV, addressOf, answerMigration, answerPins, enterPin, keysFromSeed, mockWallet, pinDialog, shareAndUnlock, signPersonal, trackChain } from './testkit';
import { decodeSignedTx1559 } from './tx';

const text = (x: unknown) => JSON.stringify(x).toLowerCase();
const gi = async (p: any): Promise<any> => p.getInterface();
const SIG = signPersonal(TEST_PRIV, keysMessage());
const OLD = keysFromSignatureAndPin(SIG, TEST_PIN); // generation 2 (0.2.1 to 0.4.x)
const OLD_PQ = `0x${bytesToHex(pqMasterFromSignatureAndPin(SIG, TEST_PIN))}`;
const NEW = keysV3FromSignatureAndPin(SIG, TEST_PIN); // generation 3 (0.5.0)
const NEW_PIN = 'violet-anchor-88';
const NEW2 = keysV3FromSignatureAndPin(SIG, NEW_PIN);
const ME = addressOf(TEST_PRIV);
const PAYER = `0x${'ab'.repeat(20)}`;
const DEST = '0x3333333333333333333333333333333333333333';
const HEAD = 21_008_000;

function announce(meta: string, block: number, tx = `0x${'cd'.repeat(32)}`) {
  const s = generateStealthAddress(meta);
  const md = `0x${s.viewTag.toString(16).padStart(2, '0')}eeeeeeee${'ee'.repeat(20)}${'0'.repeat(64)}`;
  return {
    s,
    log: {
      address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
      topics: [ANNOUNCEMENT_TOPIC, `0x${'0'.repeat(63)}1`, `0x${'0'.repeat(24)}${s.stealthAddress.slice(2).toLowerCase()}`, `0x${'0'.repeat(24)}${PAYER.slice(2)}`],
      data: encodeAnnouncementData(s.ephemeralPublicKey, md),
      blockNumber: `0x${block.toString(16)}`,
      transactionHash: tx,
      logIndex: '0x0',
    },
  };
}

/** Ethereum with announcements and balances; the other networks are empty. Records every provider call. */
function ethWorld(snap: any, logs: any[], balances: Record<string, bigint>) {
  const chain = trackChain(snap);
  const calls: { chain: string; method: string; params: any }[] = [];
  const sent: string[] = [];
  snap.mockJsonRpc((req: any) => {
    calls.push({ chain: chain.current, method: req.method, params: req.params });
    const eth = chain.current === '0x1';
    switch (req.method) {
      case 'eth_blockNumber': return `0x${HEAD.toString(16)}`;
      case 'eth_getLogs': {
        if (!eth) return [];
        const from = parseInt(req.params[0].fromBlock, 16);
        const to = parseInt(req.params[0].toBlock, 16);
        return logs.filter((l) => parseInt(l.blockNumber, 16) >= from && parseInt(l.blockNumber, 16) <= to);
      }
      case 'eth_getBalance': return `0x${((eth ? balances[String(req.params[0]).toLowerCase()] : 0n) ?? 0n).toString(16)}`;
      case 'eth_getBlockByNumber': return req.params[0] === 'latest' ? { baseFeePerGas: '0x2540be400', timestamp: '0x6740000' } : { timestamp: '0x6700000' };
      case 'eth_maxPriorityFeePerGas': return '0x3b9aca00';
      case 'eth_getTransactionByHash': return { from: PAYER };
      case 'eth_getCode': return '0x';
      case 'eth_getTransactionCount': return '0x0';
      case 'eth_estimateGas': return '0x5208';
      case 'eth_sendRawTransaction': sent.push(req.params[0]); return `0x${bytesToHex(keccak_256(hexToBytes(String(req.params[0]).slice(2))))}`;
      default: return undefined;
    }
  });
  return { chain, calls, sent };
}

/** State as 0.4.0 left it: an unlocked generation 2 session, one Ethereum payment to the old address, a cursor. */
function state04(oldPayment?: ReturnType<typeof announce>) {
  return {
    sigKeys: { version: 2, account: ME, meta: OLD.meta, ...storedKeyMaterial(OLD), pqMaster: OLD_PQ },
    lastMeta: OLD.meta,
    lastBlock: HEAD - 1000,
    scans: { '1': { lastBlock: HEAD - 1000 } },
    found: oldPayment ? [{ chainId: 1, stealthAddress: oldPayment.s.stealthAddress, ephemeralPublicKey: oldPayment.s.ephemeralPublicKey, token: null, blockNumber: HEAD - 30_000, txHash: `0x${'cd'.repeat(32)}`, caller: PAYER }] : [],
    destinations: [],
  };
}

/** A generation 3 session injected directly (for auto-lock tests). */
function state05(lastUsed: number, settings?: Record<string, unknown>) {
  return {
    keyGen: 3,
    sigKeys: { version: 3, account: ME, meta: NEW.keys.meta, ...storedKeyMaterial(NEW.keys), pqMaster: `0x${bytesToHex(NEW.pqMaster)}`, legacy: { meta: OLD.meta, ...storedKeyMaterial(OLD), pqMaster: OLD_PQ }, lastUsed },
    lastMeta: NEW.keys.meta,
    legacyMeta: OLD.meta,
    lastBlock: null,
    found: [],
    settings: settings ?? {},
  };
}

async function withdraw(home: any, index: number, to = DEST) {
  await home.getInterface().clickElement(`wd-${index}`);
  await home.getInterface().typeInField('to', to);
  await home.getInterface().clickElement('wd-review');
  await home.getInterface().clickElement('wd-confirm');
}

describe('masked PIN dialog', () => {
  it('first setup: two password inputs, no plain prompt, PIN never in the dialog content or in a signed message', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    const ui = await pinDialog(p);
    const c = JSON.stringify(ui.content);
    expect(c).toContain('"name":"pin","type":"password"');
    expect(c).toContain('"name":"pin2","type":"password"');
    expect(c).not.toContain('"type":"text"');
    await enterPin(ui);
    const res: any = await p;
    expect(res.response.result.metaAddress).toBe(`st:eth:${NEW.keys.meta}`);
    expect(w.signed).toEqual([keysMessage(), keysMessage()]);
    expect(text((await snap.onHomePage()).getInterface().content)).not.toContain(TEST_PIN);
  });

  it('a later unlock asks for the PIN once (masked), and shows no weak PIN warning', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    await shareAndUnlock(snap);
    await (await snap.onHomePage()).getInterface().clickElement('lock');
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    const ui = await pinDialog(p);
    expect(JSON.stringify(ui.content)).toContain('"name":"pin","type":"password"');
    expect(JSON.stringify(ui.content)).not.toContain('"name":"pin2"');
    await enterPin(ui);
    expect(((await p) as any).response.result.metaAddress).toBe(`st:eth:${NEW.keys.meta}`);
  });

  it('weak PIN at setup: warning plus a checkbox, nothing signed until the user ticks it', async () => {
    const snap = await installSnap();
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p, '1234567890');
    const ui = await pinDialog(p);
    expect(text(ui.content)).toContain('this pin is easy to guess');
    expect(text(ui.content)).toContain('digits only');
    expect(w.signed).toHaveLength(0);
    await ui.clickElement('weakOk');
    await (await pinDialog(p)).clickElement('pin-submit');
    const res: any = await p;
    expect(res.response.result.metaAddress).toBe(`st:eth:${keysV3FromSignatureAndPin(SIG, '1234567890').keys.meta}`);
    expect(w.signed).toHaveLength(2);
  });
});

describe('migration from 0.4.x state', () => {
  it('update locks the old session but keeps payments and cursors; the home page says one unlock is needed', async () => {
    const old = announce(OLD.meta, HEAD - 30_000);
    const snap = await installSnap({ options: { state: state04(old) } as any });
    mockWallet(snap);
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t).toContain('locked.');
    expect(t).toContain('version 0.5 needs one new unlock');
  });

  it('the update dialog recommends Choose a new PIN as the default and still offers Keep my PIN', async () => {
    const old = announce(OLD.meta, HEAD - 30_000);
    const snap = await installSnap({ options: { state: state04(old) } as any });
    mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p);
    const body = (await answerMigration(p, 'new')).toLowerCase();
    expect(body).toContain('choose a new pin (recommended)');
    expect(body).toContain('keep my pin');
    expect(body.indexOf('mig-keep')).toBeLessThan(body.indexOf('mig-new'));
    await (await pinDialog(p)).cancel?.();
    expect(await p).toRespondWithError(expect.objectContaining({ code: 4001 }));
  });

  it('Keep my PIN: new generation 3 address, old payment and new payments to both addresses are found and withdrawn with the right keys', async () => {
    const old = announce(OLD.meta, HEAD - 30_000);
    const snap = await installSnap({ options: { state: state04(old) } as any });
    mockWallet(snap);
    const meta = await shareAndUnlock(snap, TEST_PIN, 'keep');
    expect(meta).toBe(NEW.keys.meta);
    expect(meta).not.toBe(OLD.meta);
    const toNew = announce(NEW.keys.meta, HEAD - 500, `0x${'01'.repeat(32)}`);
    const toOld = announce(OLD.meta, HEAD - 400, `0x${'02'.repeat(32)}`);
    const stranger = announce(keysFromSeed(`0x${'44'.repeat(32)}`).meta, HEAD - 300, `0x${'03'.repeat(32)}`);
    const bal = (a: { s: { stealthAddress: string } }, v: bigint) => [a.s.stealthAddress.toLowerCase(), v] as const;
    const { calls, sent } = ethWorld(snap, [toNew.log, toOld.log, stranger.log], Object.fromEntries([bal(old, 10n ** 15n), bal(toNew, 2n * 10n ** 15n), bal(toOld, 3n * 10n ** 15n), bal(stranger, 9n * 10n ** 15n)]));
    const home = await snap.onHomePage();
    let body = text(home.getInterface().content);
    expect(body).toContain(`st:eth:${NEW.keys.meta}`);
    expect(body).not.toContain(`st:eth:${OLD.meta}`);
    expect(body).toContain('old address (keys from before 0.5)');
    await home.getInterface().clickElement('scan');
    const froms = calls.filter((x) => x.method === 'eth_getLogs' && x.chain === '0x1').map((x) => parseInt(x.params[0].fromBlock, 16));
    expect(froms[0]).toBe(HEAD - 999); // cursor from 0.4 kept
    body = text(home.getInterface().content);
    expect(body).toContain('ethereum, old address: 0.001 eth');
    expect(body).toContain('ethereum: 0.002 eth');
    expect(body).toContain('ethereum, old address: 0.003 eth');
    expect(body).not.toContain(stranger.s.stealthAddress.toLowerCase().slice(2, 12));
    // order: old payment (0), new-key payment (1), old-key payment found after the update (2)
    for (const i of [0, 1, 2]) {
      await withdraw(home, i, `0x${String(i + 4).repeat(40)}`);
      expect(text(home.getInterface().content)).toContain('withdrawal submitted');
      await home.getInterface().clickElement('wd-back');
    }
    expect(sent.map((r) => decodeSignedTx1559(r).from.toLowerCase())).toEqual([old, toNew, toOld].map((a) => a.s.stealthAddress.toLowerCase()));
  });

  it('Choose a new PIN: new keys from the new PIN; after Lock the old address needs the old PIN and is not opened by the new one', async () => {
    const old = announce(OLD.meta, HEAD - 30_000);
    const snap = await installSnap({ options: { state: state04(old) } as any });
    mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p);
    const mig = await answerMigration(p, 'new');
    expect(mig.toLowerCase()).toContain('choose a new pin');
    const ui = await pinDialog(p);
    expect(text(ui.content)).toContain('choose a new pin for your new keys');
    await enterPin(ui, NEW_PIN);
    expect(((await p) as any).response.result.metaAddress).toBe(`st:eth:${NEW2.keys.meta}`);
    const { sent } = ethWorld(snap, [], { [old.s.stealthAddress.toLowerCase()]: 10n ** 15n });
    // same session: the old address is open (it was opened with the old PIN a moment ago)
    let home = await snap.onHomePage();
    await withdraw(home, 0);
    expect(sent).toHaveLength(1);
    await home.getInterface().clickElement('wd-back');
    await home.getInterface().clickElement('lock');
    // new PIN: current keys only, old address closed
    expect(await shareAndUnlock(snap, NEW_PIN)).toBe(NEW2.keys.meta);
    home = await snap.onHomePage();
    const body = text(home.getInterface().content);
    expect(body).toContain('it opens with your old pin');
    expect(body).toContain('"name":"legacy-open"');
    await withdraw(home, 0);
    expect(text(home.getInterface().content)).toContain('press open old address');
    expect(sent).toHaveLength(1);
    await home.getInterface().clickElement('wd-back');
    await home.getInterface().clickElement('lock');
    // the old PIN does not unlock the current keys and says why
    const q = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(q)).ok();
    await answerPins(q, TEST_PIN);
    expect(await q).toRespondWithError(expect.objectContaining({ message: expect.stringContaining('This is your old PIN') }));
  });

  it('cancelling during the migration changes nothing: still 0.4 state, payments kept, asked again next time', async () => {
    const old = announce(OLD.meta, HEAD - 30_000);
    const snap = await installSnap({ options: { state: state04(old) } as any });
    const w = mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p);
    await answerMigration(p, 'new');
    await (await pinDialog(p)).cancel?.();
    expect(await p).toRespondWithError(expect.objectContaining({ code: 4001 }));
    expect(w.signed).toHaveLength(2);
    expect(text((await snap.onHomePage()).getInterface().content)).toContain('locked.');
    expect(await shareAndUnlock(snap, TEST_PIN, 'keep')).toBe(NEW.keys.meta);
    ethWorld(snap, [], { [old.s.stealthAddress.toLowerCase()]: 10n ** 15n });
    expect(text((await snap.onHomePage()).getInterface().content)).toContain('ethereum, old address');
  });

  it('0.4 state with a different PIN: the usual "Different keys" warning, continue starts fresh', async () => {
    const old = announce(OLD.meta, HEAD - 30_000);
    const snap = await installSnap({ options: { state: state04(old) } as any });
    mockWallet(snap);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    await answerPins(p, NEW_PIN);
    const warn = await gi(p);
    expect(text(warn.content)).toContain('different keys than last time');
    await warn.ok();
    expect(((await p) as any).response.result.metaAddress).toBe(`st:eth:${NEW2.keys.meta}`);
    expect(text((await snap.onHomePage()).getInterface().content)).toContain('no payments found yet');
  });

  it('fresh install (restore on a new device): payments to the old address are still found and withdrawable', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    await shareAndUnlock(snap);
    const toOld = announce(OLD.meta, HEAD - 400);
    const { sent } = ethWorld(snap, [toOld.log], { [toOld.s.stealthAddress.toLowerCase()]: 10n ** 15n });
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('scan');
    expect(text(home.getInterface().content)).toContain('ethereum, old address: 0.001 eth');
    await withdraw(home, 0);
    expect(decodeSignedTx1559(sent[0] as string).from.toLowerCase()).toBe(toOld.s.stealthAddress.toLowerCase());
  });
});

describe('idle auto-lock', () => {
  it('locks after 15 minutes without use by default and says so; the keys are gone from state', async () => {
    const snap = await installSnap({ options: { state: state05(Date.now() - 16 * 60_000) } as any });
    const w = mockWallet(snap);
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t).toContain('locked after 15 minutes without use');
    // a dapp request now needs the PIN again
    expect(await shareAndUnlock(snap)).toBe(NEW.keys.meta);
    expect(w.signed).toHaveLength(2);
  });

  it('stays unlocked inside the window, and every use moves the window', async () => {
    const snap = await installSnap({ options: { state: state05(Date.now() - 14 * 60_000) } as any });
    const w = mockWallet(snap);
    expect(text((await snap.onHomePage()).getInterface().content)).toContain(`st:eth:${NEW.keys.meta}`);
    const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
    await (await gi(p)).ok();
    expect(((await p) as any).response.result.metaAddress).toBe(`st:eth:${NEW.keys.meta}`);
    expect(w.signed).toHaveLength(0);
  });

  it.each([
    [{ autoLockMin: 5 }, 6, true],
    [{ autoLockMin: 5 }, 4, false],
    [{ autoLockMin: 60 }, 30, false],
    [{ autoLockMin: 240 }, 241, true],
    [{ autoLockMin: 0 }, 16, true], // not a choice: falls back to 15
    [{ autoLockMin: 100000 }, 16, true],
  ])('setting %j, idle %i minutes: locked %s', async (settings, idle, locked) => {
    const snap = await installSnap({ options: { state: state05(Date.now() - idle * 60_000, settings) } as any });
    mockWallet(snap);
    const t = text((await snap.onHomePage()).getInterface().content);
    expect(t.includes('locked after')).toBe(locked);
  });

  it('a lastUsed in the future (clock moved) locks instead of extending', async () => {
    const snap = await installSnap({ options: { state: state05(Date.now() + 10 * 60_000) } as any });
    mockWallet(snap);
    expect(text((await snap.onHomePage()).getInterface().content)).toContain('locked after');
  });

  it('the home page setting changes the window', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    await shareAndUnlock(snap);
    const home = await snap.onHomePage();
    await home.getInterface().selectInDropdown('autoLockMin', '60');
    await home.getInterface().clickElement('settings-save');
    const t = text(home.getInterface().content);
    expect(t).toContain('settings saved');
    expect(t).toContain('locks by itself after 60 minutes');
  });
});

describe('RPC privacy options', () => {
  it('decoy reads: balances of other one-time addresses are read too, in random order, and never shown or stored as ours', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const meta = await shareAndUnlock(snap);
    const ours = announce(meta, HEAD - 500);
    const others = Array.from({ length: 8 }, (_, i) => announce(keysFromSeed(`0x${(i + 16).toString(16).padStart(2, '0').repeat(32)}`).meta, HEAD - 400 + i, `0x${(i + 16).toString(16).repeat(64)}`));
    const { calls } = ethWorld(snap, [ours.log, ...others.map((o) => o.log)], { [ours.s.stealthAddress.toLowerCase()]: 10n ** 15n });
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('decoys');
    await home.getInterface().clickElement('settings-save');
    await home.getInterface().clickElement('scan');
    const reads = calls.filter((c) => c.method === 'eth_getBalance' && c.chain === '0x1').map((c) => String(c.params[0]).toLowerCase());
    const otherAddrs = new Set(others.map((o) => o.s.stealthAddress.toLowerCase()));
    expect(reads).toContain(ours.s.stealthAddress.toLowerCase());
    expect(reads.filter((a) => otherAddrs.has(a))).toHaveLength(3);
    const body = text(home.getInterface().content);
    expect(body).toContain('ethereum: 0.001 eth');
    for (const a of otherAddrs) expect(body).not.toContain(a.slice(2, 12));
  });

  it('decoys off (default): only our own balance is read', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const meta = await shareAndUnlock(snap);
    const ours = announce(meta, HEAD - 500);
    const other = announce(keysFromSeed(`0x${'21'.repeat(32)}`).meta, HEAD - 400);
    const { calls } = ethWorld(snap, [ours.log, other.log], {});
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('scan');
    const reads = calls.filter((c) => c.method === 'eth_getBalance').map((c) => String(c.params[0]).toLowerCase());
    expect(reads).not.toContain(other.s.stealthAddress.toLowerCase());
  });

  it('manual broadcast: the withdrawal is signed in the snap and shown, never sent through the RPC', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const meta = await shareAndUnlock(snap);
    const ours = announce(meta, HEAD - 500);
    const { calls, sent } = ethWorld(snap, [ours.log], { [ours.s.stealthAddress.toLowerCase()]: 10n ** 15n });
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('manualBroadcast');
    await home.getInterface().clickElement('settings-save');
    await home.getInterface().clickElement('scan');
    await withdraw(home, 0);
    expect(sent).toHaveLength(0);
    expect(calls.some((c) => c.method === 'eth_sendRawTransaction')).toBe(false);
    const body = JSON.stringify(home.getInterface().content);
    expect(body).toContain('Signed, not sent');
    const raw = (body.match(/0x02[0-9a-f]{100,}/u) ?? [])[0] as string;
    const d = decodeSignedTx1559(raw);
    expect(d.from.toLowerCase()).toBe(ours.s.stealthAddress.toLowerCase());
    expect(d.tx.to.toLowerCase()).toBe(DEST);
    expect(body).toContain(`0x${bytesToHex(keccak_256(hexToBytes(raw.slice(2))))}`);
  });
});
