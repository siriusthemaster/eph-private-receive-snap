/** Test-only helpers (never imported by the snap). A fake MetaMask account that answers eth_requestAccounts and personal_sign. */
import { expect } from '@jest/globals';
import type { Snap, SnapRequest } from '@metamask/snaps-jest';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import { keysFromSignatureAndPin, keysMessage, keysV3FromSignatureAndPin, personalHash } from './sigkeys';
import type { Keys } from './stealth';
import { ANNOUNCEMENT_TOPIC } from './stealth';
import { preparePqPayment } from '@ephmoney/stealth-receive/pq';
import { PQ_SCHEME_TOPIC } from './pq';

/** Minimal view of the snaps-jest objects these helpers use. */
type MockableSnap = Snap;
type DialogUi = { type?: string; ok: (v?: string) => Promise<void>; cancel: () => Promise<void> };
type PendingRequest = SnapRequest;

// Throwaway test key derived from a public label at runtime. Never holds funds.
export const TEST_PRIV = keccak_256(new TextEncoder().encode('eph-private-receive-snap test wallet 1'));
export const TEST_PIN = 'correct-horse-42';

export const addressOf = (priv: Uint8Array): string => `0x${bytesToHex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12))}`;

/** EIP-191 personal_sign like MetaMask (RFC 6979 unless nonDeterministic). */
export function signPersonal(priv: Uint8Array, message: string, nonDeterministic = false): string {
  const sig = secp256k1.sign(personalHash(message), priv, nonDeterministic ? { extraEntropy: true } : {});
  return `0x${sig.toCompactHex()}${(27 + sig.recovery).toString(16)}`;
}

export type WalletOpts = { priv?: Uint8Array; nonDeterministic?: boolean; reportAccount?: string; accounts?: string[]; sigOverride?: string };

/** Install a mock wallet on a snaps-jest snap. Returns the list of messages that were signed. */
export function mockWallet(snap: MockableSnap, opts: WalletOpts = {}): { signed: string[]; account: string } {
  const priv = opts.priv ?? TEST_PRIV;
  const signed: string[] = [];
  snap.mockJsonRpc((req: { method: string; params?: unknown }) => {
    if (req.method === 'eth_requestAccounts' || req.method === 'eth_accounts') return opts.accounts ?? [opts.reportAccount ?? addressOf(priv)];
    if (req.method === 'personal_sign') {
      const msg = Buffer.from(String((req.params as string[] | undefined)?.[0]).slice(2), 'hex').toString('utf8');
      signed.push(msg);
      return opts.sigOverride ?? signPersonal(priv, msg, opts.nonDeterministic);
    }
    return undefined;
  });
  return { signed, account: addressOf(priv) };
}

type PinUi = { type?: string; content: unknown; typeInField: (n: string, v: string) => Promise<void>; clickElement: (n: string) => Promise<void>; cancel?: () => Promise<void> };
/** The masked PIN dialog (0.5.0+): a custom dialog with password inputs, submitted with the Continue button. */
export async function pinDialog(pending: PendingRequest): Promise<PinUi> {
  const ui = (await pending.getInterface()) as unknown as PinUi;
  expect(ui.type).toBeUndefined();
  expect(JSON.stringify(ui.content)).toContain('"name":"pin-submit"');
  return ui;
}
export const hasRepeat = (ui: PinUi) => JSON.stringify(ui.content).includes('"name":"pin2"');

/** Type the PIN (and the repeat field when the dialog has one) and press Continue. */
export async function enterPin(ui: PinUi, pin = TEST_PIN, repeat = pin): Promise<void> {
  await ui.typeInField('pin', pin);
  if (hasRepeat(ui)) await ui.typeInField('pin2', repeat);
  await ui.clickElement('pin-submit');
}

/** Answer the unlock PIN dialog on a pending snap request. */
export async function answerPins(pending: PendingRequest, pin = TEST_PIN, repeat = pin): Promise<void> {
  await enterPin(await pinDialog(pending), pin, repeat);
}

/** Answer the one-time 0.5 migration dialog (Keep my PIN / Choose a new PIN). */
export async function answerMigration(pending: PendingRequest, choice: 'keep' | 'new'): Promise<string> {
  const ui = (await pending.getInterface()) as unknown as PinUi;
  const text = JSON.stringify(ui.content);
  expect(text).toContain('Stronger PIN protection');
  expect(text).toContain('Choose a new PIN (recommended)');
  expect(text).toContain('A new PIN is the recommended choice');
  expect(text).toContain('Keep my PIN');
  await ui.clickElement(choice === 'keep' ? 'mig-keep' : 'mig-new');
  return text;
}

/** Current (key generation 3) keys of an account and PIN, derived independently of the snap. */
export function currentKeys(pin = TEST_PIN, priv = TEST_PRIV) {
  return keysV3FromSignatureAndPin(signPersonal(priv, keysMessage()), pin);
}

/**
 * 0.6.0 has no dapp API (open permissions only), so tests unlock through the setup dialog the snap shows after install. It runs the
 * same unlock() as the home page Unlock button (a dialog opened from a home page click cannot be answered inside snaps-jest).
 * Resolves the final alert and returns its content as text.
 */
export async function finishSetup(pending: PendingRequest): Promise<string> {
  const ui = (await pending.getInterface()) as unknown as DialogUi & { content: unknown };
  const t = JSON.stringify(ui.content);
  expect(ui.type).toBe('alert');
  await ui.ok();
  await pending;
  return t;
}

/** The bare 0x meta-address from the setup alert. */
export function metaOf(setupText: string): string {
  const m = /st:eth:(0x[0-9a-f]{132})/u.exec(setupText);
  if (!m) throw new Error(`no receive address in: ${setupText.slice(0, 300)}`);
  return m[1]!;
}

/** Setup dialog: confirm, PIN (and, for state from 0.4.x, the migration choice). Returns the bare 0x meta-address. */
export async function setupAndUnlock(snap: MockableSnap, pin = TEST_PIN, migrate?: 'keep' | { newPin: string }): Promise<string> {
  const p = snap.onInstall();
  const c = (await p.getInterface()) as unknown as DialogUi;
  expect(c.type).toBe('confirmation');
  await c.ok();
  await answerPins(p, pin);
  if (migrate === 'keep') await answerMigration(p, 'keep');
  else if (migrate) {
    await answerMigration(p, 'new');
    await answerPins(p, migrate.newPin);
  }
  return metaOf(await finishSetup(p));
}

/** Deterministic test keys from a 32-byte seed (used as an independent "stranger"): the seed acts as a wallet key. Legacy KDF (fast). */
export function keysFromSeed(seedHex: string): Keys {
  return keysFromSignatureAndPin(signPersonal(hexToBytes(seedHex.replace(/^0x/u, '')), keysMessage()), TEST_PIN);
}

/**
 * Track the snap's network like MetaMask does for snaps: wallet_switchEthereumChain changes it (or fails with 4902 for a network
 * the user has not added), eth_chainId reports it. Register before the chain mocks so it answers first.
 */
export function trackChain(snap: MockableSnap, opts: { start?: string; known?: string[]; ignoreSwitch?: boolean } = {}) {
  const t = { current: opts.start ?? '0x1', switches: [] as string[] };
  snap.mockJsonRpc((req: { method: string; params?: unknown }) => {
    if (req.method === 'eth_chainId') return t.current;
    if (req.method === 'wallet_switchEthereumChain') {
      const id = String((req.params as { chainId: string }[] | undefined)?.[0]?.chainId);
      t.switches.push(id);
      if (opts.known && !opts.known.includes(id)) throw Object.assign(new Error('Unrecognized chain ID. Try adding the chain using wallet_addEthereumChain first.'), { code: 4902 });
      if (!opts.ignoreSwitch) t.current = id;
      return null;
    }
    return undefined;
  });
  return t;
}

/** An Announcement log for a scheme 3 payment built by the SDK sender (an independent code path from the snap's scanner). */
export function pqLogFor(metaAddress: string, amountWei = 10n ** 14n, block = 100, caller = `0x${'ab'.repeat(20)}`) {
  const p = preparePqPayment({ metaAddress, amountWei });
  // announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata): log data = abi(bytes, bytes)
  const args = p.announceTx.data.slice(10);
  const word = (i: number) => args.slice(i * 64, i * 64 + 64);
  const readBytes = (off: number) => {
    const at = off * 2;
    const len = parseInt(args.slice(at, at + 64), 16);
    return args.slice(at + 64, at + 64 + len * 2);
  };
  const e = readBytes(parseInt(word(2), 16));
  const m = readBytes(parseInt(word(3), 16));
  const enc = (h: string) => (h.length / 2).toString(16).padStart(64, '0') + h.padEnd(Math.ceil(h.length / 64) * 64, '0');
  const ea = enc(e);
  const data = `0x${(64).toString(16).padStart(64, '0')}${(64 + ea.length / 2).toString(16).padStart(64, '0')}${ea}${enc(m)}`;
  return {
    p,
    log: {
      address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
      topics: [ANNOUNCEMENT_TOPIC, PQ_SCHEME_TOPIC, `0x${'0'.repeat(24)}${p.stealthAddress.slice(2).toLowerCase()}`, `0x${'0'.repeat(24)}${caller.slice(2).toLowerCase()}`],
      data,
      blockNumber: `0x${block.toString(16)}`,
      transactionHash: `0x${'cd'.repeat(32)}`,
      logIndex: '0x0',
    },
  };
}

