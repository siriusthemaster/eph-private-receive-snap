import { describe, expect, it } from '@jest/globals';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { generateKeys, generateStealthAddress } from '@ephmoney/stealth-receive/pq';
import { readFileSync } from 'fs';
import { join } from 'path';

import { PQ_SCHEME_TOPIC, pqStealthPrivateKey, scanPq } from './pq';
import type { SnapPqKeys } from './pq';
import { ANNOUNCEMENT_TOPIC } from './stealth';

/**
 * ERC-8441 scheme 3 known-answer vectors from erc8441-ts main 256f052
 * (tests/vectors/scheme3-known-answers.json, MIT, sha256 f882eb3d7b29bb19033caabaffed82037de48b91100c03bbc732e33135f4f2af),
 * copied to test-fixtures/. No network. Checks the scheme 3 code this snap ships
 * (@ephmoney/stealth-receive/pq) and the snap's own scanPq and pqStealthPrivateKey against them.
 */
type Vector = { id: string; seed: string; metaAddress: string; trackingKey: string; spendingKey: string; esk: string; m: string; stealthAddress: string; ephemeralPubKey: string; viewTag: number; stealthKey: string };
const file = JSON.parse(readFileSync(join(__dirname, '..', 'test-fixtures', 'erc8441-scheme3-known-answers.json'), 'utf8')) as { version: number; vectors: Vector[] };
const b = (h: string) => hexToBytes(h.replace(/^0x/u, ''));
const h = (u: Uint8Array) => `0x${bytesToHex(u)}`;
const word = (n: number) => n.toString(16).padStart(64, '0');
const enc = (hex: string) => word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');

/** The ERC-5564 Announcement log for a vector, metadata = the view tag byte. */
function logOf(v: Vector) {
  const e = enc(v.ephemeralPubKey.slice(2));
  const meta = enc(v.viewTag.toString(16).padStart(2, '0'));
  return {
    address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
    topics: [ANNOUNCEMENT_TOPIC, PQ_SCHEME_TOPIC, `0x${'0'.repeat(24)}${v.stealthAddress.slice(2).toLowerCase()}`, `0x${'0'.repeat(24)}${'ab'.repeat(20)}`],
    data: `0x${word(64)}${word(64 + e.length / 2)}${e}${meta}`,
    blockNumber: '0x64',
    transactionHash: `0x${'cd'.repeat(32)}`,
    logIndex: '0x0',
  };
}

function keysOf(v: Vector): SnapPqKeys {
  return { metaAddress: v.metaAddress, trackingKey: v.trackingKey, masterKey: v.spendingKey, master: '0x' } as unknown as SnapPqKeys;
}

describe('ERC-8441 scheme 3 known answers (erc8441-ts main)', () => {
  it('has the 12 vectors of version 1', () => {
    expect(file.version).toBe(1);
    expect(file.vectors.map((v) => v.id)).toEqual(['KA-A0', 'KA-A1', 'KA-A2', 'KA-A3', 'KA-A4', 'KA-A5', 'KA-A6', 'KA-A7', 'KA-B0', 'KA-C0', 'KA-D0', 'KA-E0']);
  });

  it.each(file.vectors.map((v) => [v.id, v] as const))('%s: keygen and send with fixed randomness give the vector', (_id, v) => {
    const k = generateKeys(b(v.seed));
    expect(h(k.metaAddress)).toBe(v.metaAddress.toLowerCase());
    expect(h(k.trackingKey)).toBe(v.trackingKey.toLowerCase());
    expect(h(k.masterKey)).toBe(v.spendingKey.toLowerCase());

    const p = generateStealthAddress(k.metaAddress, { ephemeralSecretKey: b(v.esk), encapsulationRandomness: b(v.m) });
    expect(p.stealthAddress).toBe(v.stealthAddress);
    expect(h(p.ephemeralPubKey)).toBe(v.ephemeralPubKey.toLowerCase());
    expect(p.viewTag).toBe(v.viewTag);
  });

  it.each(file.vectors.map((v) => [v.id, v] as const))('%s: the snap scanPq finds the payment and pqStealthPrivateKey gives the vector key', (_id, v) => {
    const keys = keysOf(v);
    const log = logOf(v);
    const { checked, found } = scanPq(keys, [log]);
    expect(checked).toBe(1);
    expect(found).toHaveLength(1);
    expect(found[0]?.stealthAddress.toLowerCase()).toBe(v.stealthAddress.toLowerCase());
    expect(h(pqStealthPrivateKey(keys, found[0]!.pqLog, v.stealthAddress))).toBe(v.stealthKey.toLowerCase());
  });

  it('another recipient (KA-B0 keys) finds nothing in an A payment', () => {
    const a = file.vectors.find((v) => v.id === 'KA-A0')!;
    const other = file.vectors.find((v) => v.id === 'KA-B0')!;
    expect(scanPq(keysOf(other), [logOf(a)]).found).toHaveLength(0);
  });
});
