import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import fc from 'fast-check';

import { MAX_PIN, MIN_PIN, canonicalRs, deriveWithChecks, keysFromSignatureAndPin, keysMessage, pinProblem, verifyEoaSignature } from './sigkeys';
import { checkAnnouncement, generateStealthAddress, pointToAddress, stealthPrivateKey } from './stealth';
import { TEST_PIN, TEST_PRIV, addressOf, signPersonal } from './testkit';

const RUNS = Number(process.env.FC_RUNS ?? 60);
const privArb = fc.uint8Array({ minLength: 32, maxLength: 32 }).filter((b) => secp256k1.utils.isValidPrivateKey(b));
const pinArb = fc
  .string({ unit: 'grapheme-ascii', minLength: MIN_PIN, maxLength: MAX_PIN })
  .filter((p) => pinProblem(p) === null);
const signer = (priv: Uint8Array, nonDet = false) => async (m: string) => signPersonal(priv, m, nonDet);

describe('PIN rules', () => {
  it(`accepts ${MIN_PIN}..${MAX_PIN} printable characters, refuses shorter`, () => {
    expect(pinProblem('a'.repeat(9) + 'b')).toBeNull();
    expect(pinProblem('abcdefghi')).toMatch(/at least 10/u);
    expect(pinProblem('x'.repeat(10))).toMatch(/repeated/u);
    expect(pinProblem(`${'ab'.repeat(32)}c`)).toMatch(/at most/u);
    expect(pinProblem(' abcdefghij')).toMatch(/space/u);
    expect(pinProblem('abcdefghij\n')).toMatch(/space|control/u);
    expect(pinProblem('abcde\u0000fghij')).toMatch(/control/u);
    expect(pinProblem(undefined)).toMatch(/Enter/u);
    expect(pinProblem('ľščťžýáíé-pin')).toMatch(/standard keyboard/u);
    expect(pinProblem('emoji-pin-\u{1F600}')).toMatch(/standard keyboard/u);
  });
  it('property: every string shorter than the minimum is refused', () => {
    fc.assert(fc.property(fc.string({ maxLength: MIN_PIN - 1 }), (p) => pinProblem(p) !== null), { numRuns: 200 });
  });
});

describe('signed message never contains the PIN', () => {
  it('is a fixed domain-separated string and does not take a user secret', () => {
    const a = keysMessage();
    const b = keysMessage();
    expect(a).toBe(b);
    expect(a).toContain('unlock my private receive keys (v2)');
    expect(a).toContain('Chain ID: 1');
    expect(a).toContain('Domain: eph-private-receive-snap');
    expect(a).toContain('does not contain your PIN');
    expect(a).not.toMatch(/PIN:\s/u);
    expect(typeof keysMessage).toBe('function');
    expect(keysMessage.length).toBe(0);
  });

  it('the message signed during derivation is exactly keysMessage() and never includes the PIN', async () => {
    await fc.assert(
      fc.asyncProperty(privArb, pinArb, async (priv, pin) => {
        fc.pre(!keysMessage().includes(pin));
        const seen: string[] = [];
        await deriveWithChecks(async (m) => {
          seen.push(m);
          return signer(priv)(m);
        }, addressOf(priv), pin);
        return seen.length === 2 && seen[0] === keysMessage() && seen[1] === keysMessage() && !seen[0].includes(pin) && !seen[1].includes(pin);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('key derivation properties (fast-check)', () => {
  it('determinism: same account + PIN always gives the same keys', async () => {
    await fc.assert(
      fc.asyncProperty(privArb, pinArb, async (priv, pin) => {
        const a = await deriveWithChecks(signer(priv), addressOf(priv), pin);
        const b = await deriveWithChecks(signer(priv), addressOf(priv), pin);
        return a.keys.meta === b.keys.meta && a.signature === b.signature;
      }),
      { numRuns: RUNS },
    );
  });

  it('PIN change => different keys (same signature, local KDF only)', async () => {
    await fc.assert(
      fc.asyncProperty(privArb, pinArb, pinArb, async (priv, p1, p2) => {
        fc.pre(p1 !== p2);
        const message = keysMessage();
        const sig = signPersonal(priv, message);
        const a = keysFromSignatureAndPin(sig, p1);
        const b = keysFromSignatureAndPin(sig, p2);
        const fullA = await deriveWithChecks(signer(priv), addressOf(priv), p1);
        const fullB = await deriveWithChecks(signer(priv), addressOf(priv), p2);
        return a.meta !== b.meta && fullA.keys.meta === a.meta && fullB.keys.meta === b.meta && fullA.signature.toLowerCase() === fullB.signature.toLowerCase();
      }),
      { numRuns: RUNS },
    );
  });

  it('account change => different keys', async () => {
    await fc.assert(
      fc.asyncProperty(privArb, privArb, pinArb, async (k1, k2, pin) => {
        fc.pre(addressOf(k1) !== addressOf(k2));
        const a = await deriveWithChecks(signer(k1), addressOf(k1), pin);
        const b = await deriveWithChecks(signer(k2), addressOf(k2), pin);
        return a.keys.meta !== b.keys.meta;
      }),
      { numRuns: RUNS },
    );
  });

  it('wrong account is rejected (signature by another key)', async () => {
    await fc.assert(
      fc.asyncProperty(privArb, privArb, pinArb, async (k1, k2, pin) => {
        fc.pre(addressOf(k1) !== addressOf(k2));
        await expect(deriveWithChecks(signer(k2), addressOf(k1), pin)).rejects.toThrow(/not made by/u);
      }),
      { numRuns: Math.min(RUNS, 30) },
    );
  });

  it('only 65-byte signatures are accepted', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 300 }).filter((n) => n !== 65), fc.integer({ min: 0, max: 255 }), (len, byte) => {
        const sig = `0x${byte.toString(16).padStart(2, '0').repeat(len)}`;
        expect(() => verifyEoaSignature(keysMessage(), sig, addressOf(TEST_PRIV))).toThrow();
        expect(() => keysFromSignatureAndPin(sig, TEST_PIN)).toThrow();
      }),
      { numRuns: 200 },
    );
  });

  it('bad recovery byte is rejected', () => {
    const sig = signPersonal(TEST_PRIV, keysMessage());
    for (const v of ['00', '01', '1b', '1c']) expect(() => verifyEoaSignature(keysMessage(), sig.slice(0, -2) + v, addressOf(TEST_PRIV))).not.toThrow(/recovery/u);
    for (const v of ['02', '1d', 'ff']) expect(() => verifyEoaSignature(keysMessage(), sig.slice(0, -2) + v, addressOf(TEST_PRIV))).toThrow();
  });

  it('double-sign mismatch aborts (non-deterministic wallet)', async () => {
    await fc.assert(
      fc.asyncProperty(privArb, pinArb, async (priv, pin) => {
        await expect(deriveWithChecks(signer(priv, true), addressOf(priv), pin)).rejects.toThrow(/deterministic/u);
      }),
      { numRuns: Math.min(RUNS, 30) },
    );
  });

  it('malleability: the high-s twin of a signature gives the same keys', () => {
    fc.assert(
      fc.property(privArb, pinArb, (priv, pin) => {
        const sig = signPersonal(priv, keysMessage());
        const s = BigInt(`0x${sig.slice(66, 130)}`);
        const twin = `0x${sig.slice(2, 66)}${(secp256k1.CURVE.n - s).toString(16).padStart(64, '0')}${sig.slice(130)}`;
        const a = keysFromSignatureAndPin(sig, pin);
        const b = keysFromSignatureAndPin(twin, pin);
        return a.meta === b.meta && Buffer.from(canonicalRs(sig)).equals(Buffer.from(canonicalRs(twin)));
      }),
      { numRuns: RUNS },
    );
  });

  it('signature over an older or foreign domain message does not verify as the snap message', () => {
    const web = 'eph.money Stealth Tips: unlock my stealth keys (v1)';
    const v1 = 'Receive Privately by ephemeral: unlock my private receive keys (v1)';
    const snapMsg = keysMessage();
    expect(() => verifyEoaSignature(snapMsg, signPersonal(TEST_PRIV, web), addressOf(TEST_PRIV))).toThrow(/not made by/u);
    expect(() => verifyEoaSignature(snapMsg, signPersonal(TEST_PRIV, v1), addressOf(TEST_PRIV))).toThrow(/not made by/u);
    expect(keysFromSignatureAndPin(signPersonal(TEST_PRIV, web), TEST_PIN).meta).not.toBe(
      keysFromSignatureAndPin(signPersonal(TEST_PRIV, snapMsg), TEST_PIN).meta,
    );
  });

  it('golden vector (regression: changing the message or derivation would move every user)', async () => {
    const { keys } = await deriveWithChecks(signer(TEST_PRIV), addressOf(TEST_PRIV), TEST_PIN);
    expect(keys.meta).toMatchSnapshot();
  });
});

describe('stealth round-trip with signature keys (property)', () => {
  it('payer address -> receiver finds it -> derived one-time key controls it; other keys do not match', async () => {
    await fc.assert(
      fc.asyncProperty(privArb, privArb, pinArb, async (priv, other, pin) => {
        fc.pre(addressOf(priv) !== addressOf(other));
        const { keys } = await deriveWithChecks(signer(priv), addressOf(priv), pin);
        const { keys: theirs } = await deriveWithChecks(signer(other), addressOf(other), pin);
        const { stealthAddress, ephemeralPublicKey, viewTag } = generateStealthAddress(keys.meta);
        if (checkAnnouncement(keys, ephemeralPublicKey, viewTag, stealthAddress) !== stealthAddress) return false;
        if (checkAnnouncement(theirs, ephemeralPublicKey, viewTag, stealthAddress) !== null) return false;
        const k = stealthPrivateKey(keys, ephemeralPublicKey);
        return pointToAddress(secp256k1.ProjectivePoint.fromHex(secp256k1.getPublicKey(k, false))) === stealthAddress;
      }),
      { numRuns: RUNS },
    );
  });
});
