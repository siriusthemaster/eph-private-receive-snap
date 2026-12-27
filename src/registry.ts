/**
 * ERC-6538 registry support (0.4.0): register the scheme 1 receive address, and look up what any address or ENS name has
 * published, for scheme 1 (canonical registry) and scheme 3 (full bytes in the canonical registry, or the ERC-8441
 * commitment in the Sepolia commitments sketch).
 *
 * Everything here is pure: calldata builders and decoders. The snap never sends a registry transaction itself
 * (snaps cannot call eth_sendTransaction); it hands the request to the site, and the user approves it in MetaMask.
 * All registry data is public. No key or secret is read or written here.
 */
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { encodeRegisterKeys, encodeMetaOf } from '@ephmoney/stealth-receive';
import { decodeStealthMetaAddressResult, encodeCommitmentOf, decodeCommitmentResult, metaAddressToUri } from '@ephmoney/stealth-receive/pq';

import { REGISTRY, checksumAddress, encodeMetaAddress, metaUri, parseMetaAddress } from './stealth';
import { isAddress } from './withdraw';
import { CHAINS, SEPOLIA } from './chains';
import { CLASSICAL_ONLY_NOTE, registerPqKeysRequest } from './pq';
import type { SnapPqKeys } from './pq';
import type { ChainCfg } from './chains';

export { REGISTRY };
/** ENS registry, same address on Ethereum and Sepolia. */
export const ENS_REGISTRY = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
/** Block the Sepolia commitments sketch was deployed in (12,270,350): the floor of the commitment log search. */
export const COMMITMENTS_DEPLOY_BLOCK = 12_270_350;
/** Networks where the canonical registry can be used from the snap: the four scan networks plus Sepolia. */
export const REGISTRY_CHAINS: readonly ChainCfg[] = Object.freeze([...CHAINS, SEPOLIA]);

const strip0x = (h: string) => String(h).replace(/^0x/iu, '');
const sel = (sig: string) => bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8);
const word = (hex: string) => strip0x(hex).toLowerCase().padStart(64, '0');

export function registryChainByKey(k: unknown): ChainCfg | undefined {
  const s = String(k ?? '').trim().toLowerCase();
  if (s === 'sepolia' || s === '11155111' || s === '0xaa36a7') return SEPOLIA;
  const alias: Record<string, string> = { eth: 'eth', ethereum: 'eth', '1': 'eth', '0x1': 'eth', rh: 'rh', robinhood: 'rh', '4663': 'rh', arb: 'arb', arbitrum: 'arb', '42161': 'arb', base: 'base', '8453': 'base' };
  const key = alias[s];
  return key ? CHAINS.find((c) => c.key === key) : undefined;
}

/** registerKeys(1, meta) for the canonical registry. Validates the 66-byte meta-address first. */
export function registerKeysRequest(meta: string, chain: ChainCfg) {
  const { PSpend, PView } = parseMetaAddress(meta);
  const clean = encodeMetaAddress(PSpend, PView);
  return {
    schemeId: 1,
    chainId: chain.hex,
    chain: chain.name,
    registry: REGISTRY,
    metaAddress: metaUri(clean),
    tx: { to: REGISTRY, value: '0x0', data: encodeRegisterKeys(clean, 1) },
  };
}

/** stealthMetaAddressOf(registrant, schemeId) calldata. */
export const metaOfCall = (registrant: string, schemeId: number) => ({ to: REGISTRY, data: encodeMetaOf(registrant, schemeId) });

/** ABI-decode a single `bytes` return value. Returns 0x-hex ('0x' for empty). Throws on malformed data. */
export function decodeBytesReturn(ret: string): string {
  const h = strip0x(ret ?? '');
  if (h.length === 0) return '0x';
  if (h.length < 128 || h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/u.test(h)) throw new Error('Malformed registry answer.');
  const off = parseInt(h.slice(0, 64), 16) * 2;
  const len = parseInt(h.slice(off, off + 64), 16);
  if (!Number.isSafeInteger(off) || !Number.isSafeInteger(len) || off + 64 + len * 2 > h.length) throw new Error('Malformed registry answer.');
  return `0x${h.slice(off + 64, off + 64 + len * 2).toLowerCase()}`;
}

export type Scheme1Entry = { status: 'none' } | { status: 'ok'; meta: string; uri: string } | { status: 'invalid'; bytes: number };
/** Scheme 1 entry from a stealthMetaAddressOf(..., 1) answer. Only two valid compressed points count as registered. */
export function decodeScheme1(ret: string): Scheme1Entry {
  const b = decodeBytesReturn(ret);
  if (b === '0x') return { status: 'none' };
  try {
    const { PSpend, PView } = parseMetaAddress(b);
    const meta = encodeMetaAddress(PSpend, PView);
    return { status: 'ok', meta, uri: metaUri(meta) };
  } catch {
    return { status: 'invalid', bytes: strip0x(b).length / 2 };
  }
}

export type Scheme3Full = { status: 'none' } | { status: 'ok'; uri: string } | { status: 'invalid' };
/** Scheme 3 bytes written in full with registerKeys(3, 1250 bytes). Validated by the SDK (length, points, ML-KEM key). */
export function decodeScheme3Full(ret: string): Scheme3Full {
  try {
    const m = decodeStealthMetaAddressResult(ret);
    return m ? { status: 'ok', uri: metaAddressToUri(m) } : { status: 'none' };
  } catch {
    return { status: 'invalid' };
  }
}

/** commitmentOf(registrant, 3) on the Sepolia commitments sketch. */
export const commitmentOfCall = (registry: string, registrant: string) => ({ to: registry, data: encodeCommitmentOf(registrant, 3) });
export const decodeCommitment = (ret: string) => decodeCommitmentResult(ret);

/** ENS namehash (EIP-137). */
export function namehash(name: string): string {
  let node = new Uint8Array(32);
  if (name) {
    const labels = name.split('.');
    for (let i = labels.length - 1; i >= 0; i--) {
      const lh = keccak_256(utf8ToBytes(labels[i] as string));
      const buf = new Uint8Array(64);
      buf.set(node, 0);
      buf.set(lh, 32);
      node = keccak_256(buf);
    }
  }
  return `0x${bytesToHex(node)}`;
}

export const resolverCall = (node: string) => ({ to: ENS_REGISTRY, data: `0x${sel('resolver(bytes32)')}${word(node)}` });
export const addrCall = (resolver: string, node: string) => ({ to: resolver, data: `0x${sel('addr(bytes32)')}${word(node)}` });

/** The address in a 32-byte ABI word, or null for zero / malformed. */
export function decodeAddressWord(ret: string): string | null {
  const h = strip0x(ret ?? '');
  if (h.length < 64 || !/^0{24}[0-9a-fA-F]{40}/u.test(h)) return null;
  const a = h.slice(24, 64);
  return /^0+$/u.test(a) ? null : checksumAddress(a);
}

export type LookupQuery = { kind: 'address'; address: string } | { kind: 'ens'; name: string; node: string };
/**
 * What the user typed: a 0x address, or an ENS name. ENS names are accepted in plain ASCII only (a to z, 0 to 9, hyphen,
 * underscore), lowercased, which is already the ENSIP-15 normal form for those characters. Other scripts and emoji get a clear
 * error instead of a possibly wrong normalization.
 */
export function parseLookupQuery(input: unknown): LookupQuery {
  const q = String(input ?? '').trim();
  if (!q) throw new Error('Type an address (0x...) or an ENS name.');
  if (/^0x/iu.test(q)) {
    if (!isAddress(q)) throw new Error('That is not a valid address. It must be 0x followed by 40 hex characters.');
    return { kind: 'address', address: checksumAddress(q) };
  }
  const name = q.toLowerCase();
  if (name.length > 255 || !/^([a-z0-9_-]+\.)+[a-z0-9-]{2,}$/u.test(name) || name.split('.').some((l) => l.length === 0 || l.length > 63)) {
    throw new Error('Only plain ENS names (a to z, 0 to 9, hyphen) are supported here, like name.eth. For other names paste the 0x address.');
  }
  return { kind: 'ens', name, node: namehash(name) };
}

export type LookupResult = {
  query: string;
  ensName?: string;
  address: string;
  chainId: number;
  chain: string;
  scheme1: Scheme1Entry;
  scheme3: Scheme3Full;
  /** Sepolia only: the ERC-8441 one-slot commitment and whether matching bytes were found and verified. */
  commitment?: { value: string | null; verified: boolean; uri?: string; note?: string };
  at: number;
};

/** Compare a registered scheme 1 entry with this user's own meta-address. */
export function ownStatus(entry: Scheme1Entry, ownMeta: string): 'registered' | 'different' | 'none' | 'invalid' {
  if (entry.status === 'none') return 'none';
  if (entry.status === 'invalid') return 'invalid';
  return entry.meta.toLowerCase() === `0x${strip0x(ownMeta)}`.toLowerCase() ? 'registered' : 'different';
}


/** Compare a registered scheme 3 entry with this user's own scheme 3 address (`st:eth:` URI, as the SDK writes it). */
export function own3Status(entry: Scheme3Full, ownUri: string): 'registered' | 'different' | 'none' | 'invalid' {
  if (entry.status === 'none') return 'none';
  if (entry.status === 'invalid') return 'invalid';
  return entry.uri.toLowerCase() === String(ownUri).toLowerCase() ? 'registered' : 'different';
}

/**
 * What a payer should use for a receiver, hybrid first: scheme 3 when the registry holds a valid scheme 3 address, else scheme 1
 * (with the classical-only note and the reason), else nothing. An invalid scheme 3 entry never blocks a scheme 1 payment and an
 * invalid scheme 1 entry is never used.
 */
export type PayChoice =
  | { schemeId: 3; uri: string; fellBack: false; note: null; reason: null }
  | { schemeId: 1; uri: string; fellBack: true; note: string; reason: string }
  | { schemeId: null; uri: null; fellBack: false; note: null; reason: string };
export function choosePayScheme(r: { scheme1: Scheme1Entry; scheme3: Scheme3Full }): PayChoice {
  if (r.scheme3.status === 'ok') return { schemeId: 3, uri: r.scheme3.uri, fellBack: false, note: null, reason: null };
  if (r.scheme1.status === 'ok') {
    const why = r.scheme3.status === 'invalid' ? 'the scheme 3 entry in the registry is invalid' : 'no scheme 3 address is registered';
    return { schemeId: 1, uri: r.scheme1.uri, fellBack: true, note: CLASSICAL_ONLY_NOTE, reason: why };
  }
  return { schemeId: null, uri: null, fellBack: false, note: null, reason: 'nothing usable is registered under scheme 3 or scheme 1' };
}

export type RegStep = { schemeId: 1 | 3; why: string; to: string; value: '0x0'; data: string; bytes: number };
/**
 * The transactions still needed to be registered under both schemes on one network, scheme 1 first. A scheme that already
 * matches (`registered`, or scheme 1 `legacy` is not accepted) is skipped; `different`, `none` and `invalid` get a step that
 * writes this session's address. Empty when both match. Pure: the snap only shows the data, the user sends it.
 */
export function hybridRegistrationPlan(opts: { chain: ChainCfg; meta: string; pq: SnapPqKeys; scheme1: 'registered' | 'legacy' | 'different' | 'none' | 'invalid'; scheme3?: 'registered' | 'different' | 'none' | 'invalid' }): RegStep[] {
  const steps: RegStep[] = [];
  if (opts.scheme1 !== 'registered') {
    const r = registerKeysRequest(opts.meta, opts.chain);
    steps.push({ schemeId: 1, why: opts.scheme1 === 'none' ? 'scheme 1 is not registered' : 'scheme 1 holds another address', to: r.tx.to, value: '0x0', data: r.tx.data, bytes: 66 });
  }
  if (opts.scheme3 !== undefined && opts.scheme3 !== 'registered') {
    const r = registerPqKeysRequest(opts.pq, opts.chain);
    steps.push({ schemeId: 3, why: opts.scheme3 === 'none' ? 'scheme 3 is not registered' : 'scheme 3 holds another address', to: r.tx.to, value: '0x0', data: r.tx.data, bytes: r.bytes });
  }
  return steps;
}
