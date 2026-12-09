import { describe, expect, it } from '@jest/globals';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { secp256k1 } from '@noble/curves/secp256k1';
import { verifyCommitment, SEL_COMMIT_KEYS, COMMITMENTS_SEPOLIA } from '@ephmoney/stealth-receive/pq';

import { PQ_KEYS_DOMAIN, PQ_SCHEME_TOPIC, commitKeysRequest, pqKeysFromMaster, pqMasterFromSignatureAndPin, publicPqInfo, scanPq, pqStealthPrivateKey } from './pq';
import { KEYS_DOMAIN, keysFromSignatureAndPin, keysMessage } from './sigkeys';
import { ANNOUNCEMENT_TOPIC, pointToAddress } from './stealth';
import { TEST_PIN, TEST_PRIV, pqLogFor, signPersonal } from './testkit';

const sig = signPersonal(TEST_PRIV, keysMessage());

describe('scheme 3 keys', () => {
  it('deterministic from signature + PIN, 1250-byte meta-address, keccak commitment', () => {
    const t0 = Date.now();
    const m1 = pqMasterFromSignatureAndPin(sig, TEST_PIN);
    const k = pqKeysFromMaster(bytesToHex(m1));
    const ms = Date.now() - t0;
    expect(ms).toBeLessThan(10_000);
    const again = pqKeysFromMaster(bytesToHex(pqMasterFromSignatureAndPin(sig, TEST_PIN)));
    expect(again.metaAddress).toBe(k.metaAddress);
    expect(hexToBytes(k.metaAddress.slice(2)).length).toBe(1250);
    expect(k.commitment).toBe(`0x${bytesToHex(keccak_256(hexToBytes(k.metaAddress.slice(2))))}`);
    expect(verifyCommitment(k.metaAddress, k.commitment)).toBe(true);
    expect(k.metaUri.startsWith('st:eth:0x')).toBe(true);
  });

  it('domain separated from scheme 1: different PIN or domain gives unrelated keys', () => {
    expect(PQ_KEYS_DOMAIN).not.toBe(KEYS_DOMAIN);
    const s1 = keysFromSignatureAndPin(sig, TEST_PIN);
    const m = pqMasterFromSignatureAndPin(sig, TEST_PIN);
    const hex = bytesToHex(m);
    expect(hex).not.toBe(bytesToHex(s1.pSpend));
    expect(hex).not.toBe(bytesToHex(s1.pView));
    const k = pqKeysFromMaster(hex);
    // scheme 3 spending key is not scheme 1's
    expect(k.masterKey.slice(2)).not.toBe(bytesToHex(s1.pSpend));
    const other = pqKeysFromMaster(bytesToHex(pqMasterFromSignatureAndPin(sig, `${TEST_PIN}x`)));
    expect(other.metaAddress).not.toBe(k.metaAddress);
  });

  it('refuses a bad PIN like scheme 1', () => {
    expect(() => pqMasterFromSignatureAndPin(sig, 'short')).toThrow(/at least/u);
  });

  it('public info and commitKeys request carry no secret', () => {
    const k = pqKeysFromMaster(bytesToHex(pqMasterFromSignatureAndPin(sig, TEST_PIN)));
    const info = publicPqInfo(k);
    const req = commitKeysRequest(k);
    expect(info.bytes).toBe(1250);
    expect(req.registry).toBe(COMMITMENTS_SEPOLIA);
    expect(req.chainId).toBe('0xaa36a7');
    expect(req.tx.data.startsWith(SEL_COMMIT_KEYS)).toBe(true);
    expect(req.tx.data).toContain(k.metaAddress.slice(2));
    const text = JSON.stringify({ info, req });
    for (const secret of [k.masterKey, k.trackingKey, k.master]) expect(text).not.toContain(secret.slice(2));
  });
});

describe('scheme 3 scan', () => {
  const k = pqKeysFromMaster(bytesToHex(pqMasterFromSignatureAndPin(sig, TEST_PIN)));
  const stranger = pqKeysFromMaster(bytesToHex(keccak_256(new TextEncoder().encode('stranger'))));

  it('finds our payment, ignores a stranger and scheme 1 logs, derives the matching one-time key', () => {
    const mine = pqLogFor(k.metaAddress, 123n, 7);
    const theirs = pqLogFor(stranger.metaAddress, 5n, 8);
    const s1 = { ...theirs.log, topics: [ANNOUNCEMENT_TOPIC, `0x${'0'.repeat(63)}1`, theirs.log.topics[2] as string, theirs.log.topics[3] as string] };
    const r = scanPq(k, [theirs.log, mine.log, s1]);
    expect(r.checked).toBe(2);
    expect(r.found).toHaveLength(1);
    const f = r.found[0]!;
    expect(f.stealthAddress.toLowerCase()).toBe(mine.p.stealthAddress.toLowerCase());
    expect(f.amountWei).toBe('123');
    expect(f.blockNumber).toBe(7);
    expect(JSON.stringify(f)).not.toContain(k.masterKey.slice(2));
    const priv = pqStealthPrivateKey(k, f.pqLog, f.stealthAddress);
    expect(pointToAddress(secp256k1.ProjectivePoint.fromHex(secp256k1.getPublicKey(priv, false))).toLowerCase()).toBe(f.stealthAddress.toLowerCase());
  });

  it('a stranger cannot open our payment', () => {
    const mine = pqLogFor(k.metaAddress);
    expect(scanPq(stranger, [mine.log]).found).toHaveLength(0);
    expect(() => pqStealthPrivateKey(stranger, mine.log, mine.p.stealthAddress)).toThrow(/does not open/u);
  });

  it('survives garbage logs', () => {
    const junk = { topics: [ANNOUNCEMENT_TOPIC, PQ_SCHEME_TOPIC, `0x${'0'.repeat(64)}`, `0x${'0'.repeat(64)}`], data: '0x1234', blockNumber: '0x1', transactionHash: '0x' };
    expect(scanPq(k, [junk]).found).toHaveLength(0);
  });
});
