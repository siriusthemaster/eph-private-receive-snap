/** Test-only helpers (never imported by the snap). A fake MetaMask account that answers eth_requestAccounts and personal_sign. */
import { expect } from '@jest/globals';
import type { Snap, SnapRequest } from '@metamask/snaps-jest';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import { keysFromSignatureAndPin, keysMessage, personalHash } from './sigkeys';
import type { Keys } from './stealth';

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

/** Answer the unlock dialogs (PIN, repeat PIN) on a pending snap request. */
export async function answerPins(pending: PendingRequest, pin = TEST_PIN, repeat = pin): Promise<void> {
  const a = (await pending.getInterface()) as unknown as DialogUi;
  expect(a.type).toBe('prompt');
  await a.ok(pin);
  const b = (await pending.getInterface()) as unknown as DialogUi;
  expect(b.type).toBe('prompt');
  await b.ok(repeat);
}

/** getMetaAddress with confirm + unlock. Returns the bare 0x meta-address. */
export async function shareAndUnlock(snap: MockableSnap, pin = TEST_PIN): Promise<string> {
  const p = snap.request({ method: 'getMetaAddress', origin: 'https://eph.money' });
  const c = (await p.getInterface()) as unknown as DialogUi;
  expect(c.type).toBe('confirmation');
  await c.ok();
  await answerPins(p, pin);
  const res = (await p) as unknown as { response: { result: { metaAddress: string } } };
  return String(res.response.result.metaAddress).replace('st:eth:', '');
}

/** Deterministic test keys from a 32-byte seed (used as an independent "stranger"): the seed acts as a wallet key. */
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
