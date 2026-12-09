/**
 * 0.5.0 key generation 3: strong scrypt root, HKDF split, versioned domain. Vectors come from an independent Python reference
 * (hashlib scrypt, hand written HKDF, own secp256k1 arithmetic, kyber-py ML-KEM-768): test-fixtures/kdf-v3-vectors.json.
 */
import { describe, expect, it } from '@jest/globals';
import { bytesToHex } from '@noble/hashes/utils';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import { pqKeysFromMaster, pqMasterFromSignatureAndPin } from './pq';
import {
  KEYS_DOMAIN,
  KEYS_SCRYPT,
  KEYS_V3_DOMAIN,
  KEYS_V3_INFO,
  KEYS_V3_SCRYPT,
  KEY_GEN,
  keysFromSignatureAndPin,
  keysV3FromRoot,
  keysV3FromSignatureAndPin,
  rootV3FromSignatureAndPin,
  weakPinReason,
} from './sigkeys';

type Gen = { pSpend: string; pView: string; meta: string; pqMaster: string; pqCommitment: string; root?: string };
const VECTORS = JSON.parse(readFileSync(resolve(__dirname, '../test-fixtures/kdf-v3-vectors.json'), 'utf8')) as { sig: string; pin: string; v3: Gen; v2: Gen }[];
const N = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141');
const highS = (sig: string) => {
  const s = sig.slice(2);
  const hs = (N - BigInt(`0x${s.slice(64, 128)}`)).toString(16).padStart(64, '0');
  return `0x${s.slice(0, 64)}${hs}${s.slice(128)}`;
};

describe('key generation 3 parameters', () => {
  it('is generation 3 with its own domain, scrypt N = 2^18, r = 8, p = 1 (16 times the legacy work per PIN guess)', () => {
    expect(KEY_GEN).toBe(3);
    expect(KEYS_V3_DOMAIN).toBe('eph-private-receive-snap/keys/v3');
    expect(KEYS_V3_DOMAIN).not.toBe(KEYS_DOMAIN);
    expect([KEYS_V3_SCRYPT.N, KEYS_V3_SCRYPT.r, KEYS_V3_SCRYPT.p, KEYS_V3_SCRYPT.dkLen]).toEqual([2 ** 18, 8, 1, 32]);
    expect(KEYS_V3_SCRYPT.N / KEYS_SCRYPT.N).toBe(16);
    expect(KEYS_V3_INFO).toEqual({ spend: 'scheme1/spend', view: 'scheme1/view', pq: 'erc8441-scheme3/master' });
  });
});

describe('key generation 3 vectors (independent Python reference)', () => {
  it.each(VECTORS.map((v, i) => [i, v] as const))('vector %i: root, scheme 1 keys, meta-address, scheme 3 master and commitment', (_i, v) => {
    const root = rootV3FromSignatureAndPin(v.sig, v.pin);
    expect(`0x${bytesToHex(root)}`).toBe(v.v3.root);
    const { keys, pqMaster } = keysV3FromRoot(root);
    expect(`0x${bytesToHex(keys.pSpend)}`).toBe(v.v3.pSpend);
    expect(`0x${bytesToHex(keys.pView)}`).toBe(v.v3.pView);
    expect(keys.meta).toBe(v.v3.meta);
    expect(`0x${bytesToHex(pqMaster)}`).toBe(v.v3.pqMaster);
    expect(pqKeysFromMaster(bytesToHex(pqMaster)).commitment.toLowerCase()).toBe(v.v3.pqCommitment);
    const direct = keysV3FromSignatureAndPin(v.sig, v.pin);
    expect(direct.keys.meta).toBe(v.v3.meta);
  });

  it.each(VECTORS.map((v, i) => [i, v] as const))('vector %i: generation 2 (old address) is unchanged from 0.4.x', (_i, v) => {
    const k = keysFromSignatureAndPin(v.sig, v.pin);
    expect(`0x${bytesToHex(k.pSpend)}`).toBe(v.v2.pSpend);
    expect(`0x${bytesToHex(k.pView)}`).toBe(v.v2.pView);
    expect(k.meta).toBe(v.v2.meta);
    const m = pqMasterFromSignatureAndPin(v.sig, v.pin);
    expect(`0x${bytesToHex(m)}`).toBe(v.v2.pqMaster);
    expect(pqKeysFromMaster(bytesToHex(m)).commitment.toLowerCase()).toBe(v.v2.pqCommitment);
  });

  it('generations do not share keys: v3 and v2 differ in every part for the same signature and PIN', () => {
    for (const v of VECTORS) {
      for (const f of ['pSpend', 'pView', 'meta', 'pqMaster', 'pqCommitment'] as const) expect(v.v3[f]).not.toBe(v.v2[f]);
    }
  });

  it('one character of PIN changes every generation 3 output', () => {
    const [a, , c] = VECTORS;
    expect(a!.sig).toBe(c!.sig);
    for (const f of ['pSpend', 'pView', 'meta', 'pqMaster'] as const) expect(a!.v3[f]).not.toBe(c!.v3[f]);
  });

  it('the high-s twin of a signature gives the same generation 3 keys (malleability safe)', () => {
    const v = VECTORS[0]!;
    expect(keysV3FromSignatureAndPin(highS(v.sig), v.pin).keys.meta).toBe(v.v3.meta);
  });

  it('rejects a PIN that pinProblem rejects and a root of the wrong size', () => {
    expect(() => rootV3FromSignatureAndPin(VECTORS[0]!.sig, 'short')).toThrow(/at least/u);
    expect(() => keysV3FromRoot(new Uint8Array(31))).toThrow(/32 bytes/u);
  });
});

describe('weak PIN warning (shown when new keys are created)', () => {
  it.each([
    ['1234567890', 'digits'],
    ['0000011111', 'digits'],
    ['aaaaabbbbb', 'different characters'],
    ['abcabcabcabc', 'different characters'],
    ['xyz1xyz1xyz1', 'pattern'],
    ['qwertyuiop1', 'sequence'],
    ['asdfghjkl;12', 'sequence'],
    ['abcdefghijk', 'sequence'],
    ['Password123!', 'common'],
    ['iloveyou2024', 'common'],
    ['metamask!!!', 'common'],
    ['sunflowers', 'lower case'],
  ])('flags %s (%s)', (pin, why) => {
    expect(weakPinReason(pin)?.toLowerCase()).toContain(why);
  });

  it.each(['correct-horse-42', 'Tr0ub4dor & 3 x9!', 'blue kettle 7 rivers', 'mK9!vQ2#pL', 'sunflowersoverthehills'])('accepts %s', (pin) => {
    expect(weakPinReason(pin)).toBeNull();
  });
});
