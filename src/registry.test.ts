/** 0.4.0 ERC-6538 helpers: calldata, decoders, ENS namehash and input parsing. Independent encodings, no network. */
import { describe, expect, it } from '@jest/globals';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { encodeRegisterKeys as sdkRegister } from '@ephmoney/stealth-receive';

import {
  REGISTRY,
  decodeAddressWord,
  decodeBytesReturn,
  decodeScheme1,
  choosePayScheme,
  decodeScheme3Full,
  hybridRegistrationPlan,
  metaOfCall,
  own3Status,
  namehash,
  ownStatus,
  parseLookupQuery,
  registerKeysRequest,
  registryChainByKey,
} from './registry';
import { keysFromSeed } from './testkit';
import { pqKeysFromMaster, registerPqKeysRequest } from './pq';
import { CHAINS, SEPOLIA } from './chains';

const A = keysFromSeed(`0x${'11'.repeat(32)}`);
const B = keysFromSeed(`0x${'22'.repeat(32)}`);
const PQ = pqKeysFromMaster(`0x${'33'.repeat(32)}`);
const sel = (sig: string) => bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8);
/** ABI encoding of one `bytes` return value, written out by hand. */
const bytesRet = (hex: string) => {
  const h = hex.replace(/^0x/u, '');
  return `0x${'20'.padStart(64, '0')}${(h.length / 2).toString(16).padStart(64, '0')}${h.padEnd(Math.ceil(h.length / 64) * 64, '0')}`;
};

describe('registerKeysRequest', () => {
  it('registerKeys(1, meta) for the canonical registry, byte for byte equal to a hand encoding and to the SDK', () => {
    const r = registerKeysRequest(A.meta, SEPOLIA);
    const meta = A.meta.slice(2);
    const hand = `0x${sel('registerKeys(uint256,bytes)')}${'1'.padStart(64, '0')}${'40'.padStart(64, '0')}${(66).toString(16).padStart(64, '0')}${meta.padEnd(192, '0')}`;
    expect(r.tx.data).toBe(hand);
    expect(r.tx.data).toBe(sdkRegister(A.meta, 1));
    expect(r.tx.to).toBe(REGISTRY);
    expect(r.tx.to).toBe('0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538');
    expect(r.tx.value).toBe('0x0');
    expect(r.chainId).toBe('0xaa36a7');
    expect(r.schemeId).toBe(1);
    expect(r.metaAddress).toBe(`st:eth:${A.meta}`);
  });
  it('refuses anything that is not two valid compressed points', () => {
    expect(() => registerKeysRequest(`0x${('02' + 'ff'.repeat(32)).repeat(2)}`, SEPOLIA)).toThrow();
    expect(() => registerKeysRequest('0x1234', SEPOLIA)).toThrow();
  });
  it('network keys', () => {
    expect(registryChainByKey('sepolia')?.id).toBe(11155111);
    expect(registryChainByKey('eth')?.id).toBe(1);
    expect(registryChainByKey('base')?.id).toBe(8453);
    expect(registryChainByKey('arb')?.id).toBe(42161);
    expect(registryChainByKey('rh')?.id).toBe(4663);
    expect(registryChainByKey('goerli')).toBeUndefined();
  });
});

describe('decoders', () => {
  it('stealthMetaAddressOf calldata', () => {
    const c = metaOfCall('0x00000000000000000000000000000000000000aa', 3);
    expect(c.to).toBe(REGISTRY);
    expect(c.data).toBe(`0x${sel('stealthMetaAddressOf(address,uint256)')}${'aa'.padStart(64, '0')}${'3'.padStart(64, '0')}`);
  });
  it('bytes return: empty, value, malformed', () => {
    expect(decodeBytesReturn('0x')).toBe('0x');
    expect(decodeBytesReturn(bytesRet(''))).toBe('0x');
    expect(decodeBytesReturn(bytesRet('abcd'))).toBe('0xabcd');
    expect(() => decodeBytesReturn(`0x${'20'.padStart(64, '0')}${'ff'.padStart(64, '0')}`)).toThrow();
  });
  it('scheme 1: none, ok, invalid', () => {
    expect(decodeScheme1(bytesRet(''))).toEqual({ status: 'none' });
    expect(decodeScheme1(bytesRet(A.meta))).toEqual({ status: 'ok', meta: A.meta, uri: `st:eth:${A.meta}` });
    expect(decodeScheme1(bytesRet(('02' + 'ff'.repeat(32)).repeat(2)))).toEqual({ status: 'invalid', bytes: 66 });
    expect(decodeScheme1(bytesRet(PQ.metaAddress))).toEqual({ status: 'invalid', bytes: 1250 });
  });
  it('scheme 3 full bytes: validated by the SDK (1250 bytes, points, ML-KEM key)', () => {
    expect(decodeScheme3Full(bytesRet(''))).toEqual({ status: 'none' });
    const ok = decodeScheme3Full(bytesRet(PQ.metaAddress));
    expect(ok).toEqual({ status: 'ok', uri: PQ.metaUri });
    expect(decodeScheme3Full(bytesRet(A.meta))).toEqual({ status: 'invalid' });
    expect(decodeScheme3Full(bytesRet('00'.repeat(1250)))).toEqual({ status: 'invalid' });
  });
  it('address word', () => {
    expect(decodeAddressWord(`0x${'0'.repeat(64)}`)).toBeNull();
    expect(decodeAddressWord(`0x${'0'.repeat(24)}d8da6bf26964af9d7eed9e03e53415d37aa96045`)).toBe('0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
    expect(decodeAddressWord('0x')).toBeNull();
    expect(decodeAddressWord(`0x${'f'.repeat(64)}`)).toBeNull();
  });
  it('own status', () => {
    expect(ownStatus({ status: 'ok', meta: A.meta, uri: '' }, A.meta)).toBe('registered');
    expect(ownStatus({ status: 'ok', meta: B.meta, uri: '' }, A.meta)).toBe('different');
    expect(ownStatus({ status: 'none' }, A.meta)).toBe('none');
    expect(ownStatus({ status: 'invalid', bytes: 3 }, A.meta)).toBe('invalid');
  });
});

describe('ENS and input', () => {
  it('namehash matches the EIP-137 vectors', () => {
    expect(namehash('')).toBe(`0x${'0'.repeat(64)}`);
    expect(namehash('eth')).toBe('0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae');
    expect(namehash('foo.eth')).toBe('0xde9b09fd7c5f901e23a3f19fecc54828e9c848539801e86591bd9801b019f84f');
  });
  it('address or ENS name', () => {
    expect(parseLookupQuery(' 0xd8da6bf26964af9d7eed9e03e53415d37aa96045 ')).toEqual({ kind: 'address', address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' });
    expect(parseLookupQuery('Vitalik.ETH')).toEqual({ kind: 'ens', name: 'vitalik.eth', node: namehash('vitalik.eth') });
    expect(() => parseLookupQuery('0x1234')).toThrow(/not a valid address/u);
    expect(() => parseLookupQuery('')).toThrow();
    expect(() => parseLookupQuery('vitalik')).toThrow(/plain ens names/iu);
    expect(() => parseLookupQuery('vit\u00e4lik.eth')).toThrow(/plain ens names/iu);
    expect(() => parseLookupQuery('a..eth')).toThrow();
  });
});

describe('hybrid by default (0.8.0)', () => {
  const ok1 = { status: 'ok' as const, meta: A.meta, uri: `st:eth:${A.meta}` };
  const ok3 = { status: 'ok' as const, uri: PQ.metaUri };

  it('choosePayScheme: scheme 3 first, scheme 1 with the reason, nothing otherwise', () => {
    expect(choosePayScheme({ scheme1: ok1, scheme3: ok3 })).toMatchObject({ schemeId: 3, fellBack: false, note: null });
    expect(choosePayScheme({ scheme1: ok1, scheme3: { status: 'none' } })).toMatchObject({ schemeId: 1, fellBack: true, note: 'classical-only discovery privacy', reason: 'no scheme 3 address is registered' });
    expect(choosePayScheme({ scheme1: ok1, scheme3: { status: 'invalid' } })).toMatchObject({ schemeId: 1, reason: 'the scheme 3 entry in the registry is invalid' });
    expect(choosePayScheme({ scheme1: { status: 'invalid', bytes: 5 }, scheme3: { status: 'none' } }).schemeId).toBeNull();
    expect(choosePayScheme({ scheme1: { status: 'none' }, scheme3: { status: 'invalid' } }).schemeId).toBeNull();
    expect(choosePayScheme({ scheme1: { status: 'none' }, scheme3: ok3 }).schemeId).toBe(3);
  });

  it('own3Status compares the registered scheme 3 address with the session address, case-insensitively', () => {
    expect(own3Status(ok3, PQ.metaUri.toUpperCase().replace('ST:ETH:0X', 'st:eth:0x'))).toBe('registered');
    expect(own3Status(ok3, 'st:eth:0x00')).toBe('different');
    expect(own3Status({ status: 'none' }, PQ.metaUri)).toBe('none');
    expect(own3Status({ status: 'invalid' }, PQ.metaUri)).toBe('invalid');
  });

  it('hybridRegistrationPlan: only what is missing, scheme 1 first, calldata equal to the SDK encoders', () => {
    const both = hybridRegistrationPlan({ chain: SEPOLIA, meta: A.meta, pq: PQ, scheme1: 'none', scheme3: 'none' });
    expect(both.map((x) => x.schemeId)).toEqual([1, 3]);
    expect(both[0]!.data).toBe(sdkRegister(A.meta, 1));
    expect(both[0]!.to).toBe(REGISTRY);
    expect(both[1]!.data).toBe(registerPqKeysRequest(PQ).tx.data);
    expect(both[1]!.bytes).toBe(1250);
    expect(hybridRegistrationPlan({ chain: SEPOLIA, meta: A.meta, pq: PQ, scheme1: 'registered', scheme3: 'none' }).map((x) => x.schemeId)).toEqual([3]);
    expect(hybridRegistrationPlan({ chain: SEPOLIA, meta: A.meta, pq: PQ, scheme1: 'registered', scheme3: 'different' }).map((x) => x.schemeId)).toEqual([3]);
    expect(hybridRegistrationPlan({ chain: SEPOLIA, meta: A.meta, pq: PQ, scheme1: 'registered', scheme3: 'registered' })).toEqual([]);
    expect(hybridRegistrationPlan({ chain: SEPOLIA, meta: A.meta, pq: PQ, scheme1: 'legacy', scheme3: 'registered' }).map((x) => x.schemeId)).toEqual([1]);
    // scheme 3 unknown (node did not answer): no scheme 3 step is invented
    expect(hybridRegistrationPlan({ chain: SEPOLIA, meta: A.meta, pq: PQ, scheme1: 'registered' })).toEqual([]);
  });

  it('registerPqKeysRequest follows the chain, Sepolia by default', () => {
    expect(registerPqKeysRequest(PQ).chainId).toBe(SEPOLIA.hex);
    expect(registerPqKeysRequest(PQ, CHAINS[0]!).chainId).toBe(CHAINS[0]!.hex);
    expect(registerPqKeysRequest(PQ, CHAINS[0]!).tx.data).toBe(registerPqKeysRequest(PQ).tx.data);
  });
});
