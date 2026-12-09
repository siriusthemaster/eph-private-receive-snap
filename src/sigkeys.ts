/**
 * Derive ERC-5564 keys from a wallet signature plus a PIN, both combined only inside the snap.
 * The signed message is a fixed domain-separated string and never contains the PIN (signatures
 * are visible in MetaMask, dapps and logs). Same idea as Umbra and Fluidkey for the signature
 * step, with low-s canonicalisation, signer recovery (rejects ERC-1271 / non-EOA), a
 * determinism check (sign twice, must match), and scrypt(PIN, domain || r || low-s) for keys.
 */
import { secp256k1 } from '@noble/curves/secp256k1';
import { hkdf } from '@noble/hashes/hkdf';
import { scrypt } from '@noble/hashes/scrypt';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

import { encodeMetaAddress, pointToAddress, toHex } from './stealth';
import type { Keys } from './stealth';

const N = secp256k1.CURVE.n;
const strip0x = (h: string) => String(h).replace(/^0x/iu, '');

/** Domain separator of the legacy (0.2.1 to 0.4.x) KDF. Keys of that generation are still derived to reach old payments. */
export const KEYS_DOMAIN = 'eph-private-receive-snap/keys/v2';
/** Chain id bound into the signed message. Fixed to Ethereum mainnet so switching networks does not change keys. */
export const KEYS_CHAIN_ID = 1;
/** Legacy scrypt parameters (0.2.1 to 0.4.x). Kept only to open keys created by those versions. */
export const KEYS_SCRYPT = { N: 2 ** 14, r: 8, p: 1, dkLen: 64 } as const;

/**
 * Key generation 3 (0.5.0+). One stronger scrypt over (PIN, KEYS_V3_DOMAIN || canonical r||s) gives a 32-byte root; HKDF-SHA256
 * with the same domain as salt splits it into the scheme 1 spend key, the scheme 1 view key and the ERC-8441 scheme 3 master.
 * N = 2^18 is 16 times the work and 16 times the memory (256 MiB) of the legacy N = 2^14 per PIN guess. The signed message is
 * unchanged, so one unlock opens both generations and no extra signature is needed for the migration.
 */
export const KEY_GEN = 3;
export const KEYS_V3_DOMAIN = 'eph-private-receive-snap/keys/v3';
export const KEYS_V3_SCRYPT = { N: 2 ** 18, r: 8, p: 1, dkLen: 32, maxmem: 2 ** 29 } as const;
export const KEYS_V3_INFO = { spend: 'scheme1/spend', view: 'scheme1/view', pq: 'erc8441-scheme3/master' } as const;

/**
 * The exact text the wallet shows. Deterministic, no user secret.
 * v2 dropped the PIN from this message: a signature is not enough to open the keys.
 */
export function keysMessage(): string {
  return (
    'Receive Privately by ephemeral: unlock my private receive keys (v2)\n\n' +
    'This creates the keys that find and spend your private payments. It sends no transaction and costs nothing.\n\n' +
    'Only sign this inside the MetaMask Snap "Receive Privately". This signature does not contain your PIN and is not enough to open your keys.\n\n' +
    'Domain: eph-private-receive-snap\n' +
    `Chain ID: ${KEYS_CHAIN_ID}`
  );
}

export const personalHash = (message: string) => {
  const m = utf8ToBytes(message);
  return keccak_256(concatBytes(utf8ToBytes(`\x19Ethereum Signed Message:\n${m.length}`), m));
};

/** Throws unless sig is a 65-byte ECDSA signature by `account` over the personal_sign hash of `message`. */
export function verifyEoaSignature(message: string, signature: string, account: string) {
  const s = strip0x(signature);
  if (!/^[0-9a-fA-F]{130}$/u.test(s)) throw new Error('Wallet returned a signature that is not a 65-byte EOA signature (smart accounts are not supported).');
  let v = parseInt(s.slice(128), 16);
  if (v >= 27) v -= 27;
  if (v !== 0 && v !== 1) throw new Error('Bad recovery id.');
  const sig = secp256k1.Signature.fromCompact(s.slice(0, 128)).addRecoveryBit(v);
  const pub = sig.recoverPublicKey(personalHash(message)).toRawBytes(false);
  const addr = bytesToHex(keccak_256(pub.slice(1)).slice(12));
  if (addr !== strip0x(account).toLowerCase()) throw new Error('Signature was not made by the selected account.');
}

/** 64-byte canonical (r || low-s) material. High-s twins collapse to the same bytes. */
export function canonicalRs(signature: string): Uint8Array {
  const s = strip0x(signature);
  if (!/^[0-9a-fA-F]{130}$/u.test(s)) throw new Error('need a 65-byte signature');
  const r = hexToBytes(s.slice(0, 64));
  let sv = BigInt(`0x${s.slice(64, 128)}`);
  if (sv > N / 2n) sv = N - sv;
  return concatBytes(r, hexToBytes(sv.toString(16).padStart(64, '0')));
}

function fitKey(raw: Uint8Array, label: string): Uint8Array {
  let x = raw;
  for (let i = 0; i < 8; i++) {
    if (secp256k1.utils.isValidPrivateKey(x)) return x;
    x = keccak_256(concatBytes(utf8ToBytes(label), x));
  }
  throw new Error('derived key out of range');
}

export function keysFromPrivateParts(pSpend: Uint8Array, pView: Uint8Array): Keys {
  for (const k of [pSpend, pView]) {
    if (!secp256k1.utils.isValidPrivateKey(k)) throw new Error('derived key out of range');
  }
  const PSpend = toHex(secp256k1.getPublicKey(pSpend, true));
  const PView = toHex(secp256k1.getPublicKey(pView, true));
  return { pSpend, pView, PSpend, PView, meta: encodeMetaAddress(PSpend, PView) };
}

/** Rebuild keys from hex spend/view material stored in encrypted snap state (never a PIN or signature). */
export function keysFromStored(pSpendHex: string, pViewHex: string): Keys {
  return keysFromPrivateParts(hexToBytes(strip0x(pSpendHex)), hexToBytes(strip0x(pViewHex)));
}

export function storedKeyMaterial(keys: Keys): { pSpend: string; pView: string } {
  return { pSpend: `0x${bytesToHex(keys.pSpend)}`, pView: `0x${bytesToHex(keys.pView)}` };
}

/** Spend and view keys = scrypt(PIN, domain || canonical r||s). The PIN never enters the signed message. */
export function keysFromSignatureAndPin(signature: string, pin: string): Keys {
  const problem = pinProblem(pin);
  if (problem) throw new Error(problem);
  const out = scrypt(utf8ToBytes(pin), concatBytes(utf8ToBytes(KEYS_DOMAIN), canonicalRs(signature)), KEYS_SCRYPT);
  const pSpend = fitKey(out.slice(0, 32), `${KEYS_DOMAIN}/spend`);
  const pView = fitKey(out.slice(32, 64), `${KEYS_DOMAIN}/view`);
  return keysFromPrivateParts(pSpend, pView);
}

/** The 32-byte generation 3 root: scrypt(PIN, KEYS_V3_DOMAIN || canonical r||s), N = 2^18, r = 8, p = 1. */
export function rootV3FromSignatureAndPin(signature: string, pin: string): Uint8Array {
  const problem = pinProblem(pin);
  if (problem) throw new Error(problem);
  return scrypt(utf8ToBytes(pin), concatBytes(utf8ToBytes(KEYS_V3_DOMAIN), canonicalRs(signature)), KEYS_V3_SCRYPT);
}

const v3Expand = (root: Uint8Array, info: string) => hkdf(sha256, root, utf8ToBytes(KEYS_V3_DOMAIN), utf8ToBytes(info), 32);

/** Generation 3 key set from its root: scheme 1 keys plus the 32-byte ERC-8441 scheme 3 keygen master. */
export function keysV3FromRoot(root: Uint8Array): { keys: Keys; pqMaster: Uint8Array } {
  if (root.length !== 32) throw new Error('key root must be 32 bytes');
  const pSpend = fitKey(v3Expand(root, KEYS_V3_INFO.spend), `${KEYS_V3_DOMAIN}/spend`);
  const pView = fitKey(v3Expand(root, KEYS_V3_INFO.view), `${KEYS_V3_DOMAIN}/view`);
  return { keys: keysFromPrivateParts(pSpend, pView), pqMaster: v3Expand(root, KEYS_V3_INFO.pq) };
}

/** Generation 3 keys straight from a signature and PIN (one slow scrypt). */
export function keysV3FromSignatureAndPin(signature: string, pin: string): { keys: Keys; pqMaster: Uint8Array } {
  const root = rootV3FromSignatureAndPin(signature, pin);
  try {
    return keysV3FromRoot(root);
  } finally {
    root.fill(0);
  }
}

export const MIN_PIN = 10;
export const MAX_PIN = 64;

/** Returns an error text, or null when the PIN is acceptable. */
export function pinProblem(pin: unknown): string | null {
  if (typeof pin !== 'string') return 'Enter a PIN.';
  if (pin !== pin.trim()) return 'The PIN cannot start or end with a space.';
  if (pin.length < MIN_PIN) return `The PIN must be at least ${MIN_PIN} characters.`;
  if (pin.length > MAX_PIN) return `The PIN can be at most ${MAX_PIN} characters.`;
  if ([...pin].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return 'The PIN cannot contain control characters or line breaks.';
  if (!/^[\x20-\x7e]+$/u.test(pin)) return 'Use only plain letters, digits, spaces and symbols on a standard keyboard (no accents or emoji), so the PIN types the same on every device.';
  if (/^(.)\1+$/u.test(pin)) return 'The PIN cannot be one repeated character.';
  return null;
}

const SEQUENCES = ['0123456789', '9876543210', 'abcdefghijklmnopqrstuvwxyz', 'zyxwvutsrqponmlkjihgfedcba', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'poiuytrewq', 'lkjhgfdsa', 'mnbvcxz', '1qaz2wsx3edc', 'qazwsxedc'];
const COMMON = ['password', 'passw0rd', 'iloveyou', 'letmein', 'welcome', 'monkey', 'dragon', 'football', 'baseball', 'master', 'shadow', 'sunshine', 'princess', 'trustno1', 'superman', 'batman', 'starwars', 'whatever', 'qwerty', 'admin', 'secret', 'ethereum', 'bitcoin', 'metamask', 'crypto', 'wallet', 'changeme'];

/**
 * A PIN that passes pinProblem but is easy to guess from a copied signature. Returns a reason, or null. Used for a warning the
 * user can override (it is their PIN), shown only when new keys are created.
 */
export function weakPinReason(pin: string): string | null {
  const p = pin.toLowerCase();
  if (/^[0-9]+$/u.test(p)) return 'It is digits only. Every 10 digit PIN can be tried in days on rented hardware.';
  if (new Set(p).size < 4) return 'It uses fewer than 4 different characters.';
  if (/^(.{1,5})\1+.{0,2}$/u.test(p)) return 'It is a short pattern repeated.';
  const plain = p.replace(/[^a-z0-9]/gu, '');
  let longest = 0;
  for (const q of SEQUENCES) {
    for (let i = 0; i < q.length; i++) {
      for (let j = q.length; j - i >= 5 && j - i > longest; j--) {
        if (plain.includes(q.slice(i, j))) {
          longest = j - i;
          break;
        }
      }
    }
  }
  if (longest >= 5 && plain.length - longest < 6) return 'It is mostly a keyboard or alphabet sequence.';
  const letters = p.replace(/[^a-z]/gu, '');
  for (const w of COMMON) if (letters.includes(w.replace(/[^a-z]/gu, '')) && plain.length - w.length < 6) return 'It is built on a very common password.';
  if (/^[a-z]+$/u.test(p) && p.length < 16) return 'It is lower case letters only. A single word or name is in every guessing list.';
  return null;
}

export async function deriveWithChecks(
  sign: (message: string) => Promise<string>,
  account: string,
  pin: string,
): Promise<{ keys: Keys; signature: string }> {
  // Returns the legacy generation keys plus the verified signature; the caller derives generation 3 from the same signature.
  const problem = pinProblem(pin);
  if (problem) throw new Error(problem);
  const message = keysMessage();
  const a = await sign(message);
  verifyEoaSignature(message, a, account);
  const b = await sign(message);
  if (a.toLowerCase() !== b.toLowerCase()) {
    throw new Error('This wallet does not sign deterministically. Your keys could not be recovered later, so setup is stopped.');
  }
  return { keys: keysFromSignatureAndPin(a, pin), signature: a };
}

export { pointToAddress };
