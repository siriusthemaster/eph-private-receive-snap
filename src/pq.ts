/**
 * ERC-8441 scheme 3 (hybrid ML-KEM-768 + secp256k1) receive, on top of @ephmoney/stealth-receive/pq.
 *
 * Keys: the same unlock as scheme 1 (one PIN-free signature plus the PIN, combined only inside the snap), but a separate
 * scrypt with its own domain (PQ_KEYS_DOMAIN). The 32-byte result is the ERC-8441 keygen master, fed to the SDK's reference
 * derivation (deriveKeys, wire-compatible with kohaku-stealth). Scheme 1 keys and scheme 3 keys are independent: knowing one
 * set does not give the other.
 *
 * Nothing here returns a private key to a dapp. The one-time spend key is computed only for a withdrawal, inside the snap.
 */
import { scrypt } from '@noble/hashes/scrypt';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import {
  COMMITMENTS_SEPOLIA,
  COMMITMENTS_SEPOLIA_CHAIN_ID,
  buildCommitKeysTx,
  createPqScanner,
  encodeRegisterKeys,
  generatePqKeys,
  pqAnnouncementLogFilter,
  scanPqLogs,
} from '@ephmoney/stealth-receive/pq';
import type { PqKeys, PqLog } from '@ephmoney/stealth-receive/pq';

import { canonicalRs, pinProblem } from './sigkeys';
import { ANNOUNCER, REGISTRY, decodeAnnouncementLog } from './stealth';
import { SEPOLIA } from './chains';
import type { ChainCfg } from './chains';

export const PQ_SCHEME_ID = 3;
/** Scheme the snap uses by default: ERC-8441 scheme 3. */
export const DEFAULT_SCHEME_ID = PQ_SCHEME_ID;
/** Shown wherever scheme 1 is used. Spending is secp256k1 under every scheme, so nothing here claims PQ spending. */
export const CLASSICAL_ONLY_NOTE = 'classical-only discovery privacy';
/** What protects discovery under a scheme. `spendingPostQuantum` is always false. */
export function discoveryPrivacy(schemeId: number): { schemeId: number; discovery: 'hybrid' | 'classical-only'; spendingPostQuantum: false; note: string | null } {
  if (schemeId === PQ_SCHEME_ID) return { schemeId, discovery: 'hybrid', spendingPostQuantum: false, note: null };
  if (schemeId === 1) return { schemeId, discovery: 'classical-only', spendingPostQuantum: false, note: CLASSICAL_ONLY_NOTE };
  throw new Error(`unknown schemeId ${schemeId}`);
}
export const PQ_SCHEME_TOPIC = `0x${PQ_SCHEME_ID.toString(16).padStart(64, '0')}`;
/** Domain separator of the scheme 3 KDF. Differs from KEYS_DOMAIN, so scheme 1 and scheme 3 keys never share bytes. */
export const PQ_KEYS_DOMAIN = 'eph-private-receive-snap/pq-keys/erc8441-scheme3/v1';
/** Same stretching as scheme 1 (sigkeys.KEYS_SCRYPT), 32-byte output = the ERC-8441 keygen master. */
export const PQ_SCRYPT = { N: 2 ** 14, r: 8, p: 1, dkLen: 32 } as const;
export const PQ_META_BYTES = 1250;

/** Registry sketch with the ERC-8441 Section 4 commitment (commitKeys / commitHash / commitmentOf). Unaudited, Sepolia only. */
export const PQ_REGISTRY = COMMITMENTS_SEPOLIA;
export const PQ_REGISTRY_CHAIN_ID = COMMITMENTS_SEPOLIA_CHAIN_ID;

const strip0x = (h: string) => String(h).replace(/^0x/iu, '');

/** scrypt(PIN, PQ_KEYS_DOMAIN || canonical r||s): the 32-byte scheme 3 master. Same signature as scheme 1, never a new prompt. */
export function pqMasterFromSignatureAndPin(signature: string, pin: string): Uint8Array {
  const problem = pinProblem(pin);
  if (problem) throw new Error(problem);
  return scrypt(utf8ToBytes(pin), concatBytes(utf8ToBytes(PQ_KEYS_DOMAIN), canonicalRs(signature)), PQ_SCRYPT);
}

export type SnapPqKeys = PqKeys & { master: string };

/** Full scheme 3 key set from the stored master (ML-KEM-768 keygen, a few ms). */
export function pqKeysFromMaster(masterHex: string): SnapPqKeys {
  const master = hexToBytes(strip0x(masterHex));
  if (master.length !== 32) throw new Error('scheme 3 master must be 32 bytes');
  return { ...generatePqKeys({ master }), master: `0x${bytesToHex(master)}` };
}

/** What a dapp may see: the public meta-address and its commitment. */
export function publicPqInfo(k: SnapPqKeys) {
  return {
    schemeId: PQ_SCHEME_ID,
    metaAddress: k.metaAddress,
    metaUri: k.metaUri,
    commitment: k.commitment,
    bytes: strip0x(k.metaAddress).length / 2,
  };
}

/** commitKeys(3, metaAddress) for the dapp to send from the user's account. Stores keccak256(meta) in one slot (about 160k gas). */
export function commitKeysRequest(k: SnapPqKeys) {
  const tx = buildCommitKeysTx({ registry: PQ_REGISTRY, meta: k.metaAddress });
  return {
    schemeId: PQ_SCHEME_ID,
    chainId: `0x${PQ_REGISTRY_CHAIN_ID.toString(16)}`,
    registry: PQ_REGISTRY,
    commitment: k.commitment,
    tx: { to: tx.to, value: tx.value, data: tx.data },
  };
}

/**
 * registerKeys(3, 1250 bytes) for the canonical ERC-6538 registry (0.6.0-pq). The full meta-address goes on-chain, so a sender
 * needs no commitment log search: stealthMetaAddressOf(registrant, 3) returns the bytes. 0.8.0: any network where the canonical
 * registry exists (default Sepolia, as before). ERC-8441 is a draft, so the home page says so next to the data.
 * 40 new storage slots: 4,563,557 gas measured on Sepolia (5 Dec 2026, with its state gas pricing); roughly 1M under classic
 * EIP-2929 pricing. Built by the SDK encoder; nothing secret in it.
 */
export function registerPqKeysRequest(k: SnapPqKeys, chain: ChainCfg = SEPOLIA) {
  const meta = hexToBytes(strip0x(k.metaAddress));
  if (meta.length !== PQ_META_BYTES) throw new Error('scheme 3 meta-address must be 1250 bytes');
  return {
    schemeId: PQ_SCHEME_ID,
    chainId: chain.hex,
    chain: chain.name,
    registry: REGISTRY,
    metaAddress: k.metaUri,
    commitment: k.commitment,
    bytes: meta.length,
    tx: { to: REGISTRY, value: '0x0', data: encodeRegisterKeys(meta, PQ_SCHEME_ID) },
  };
}

export function pqLogFilter(fromBlock: number, toBlock: number) {
  return pqAnnouncementLogFilter({ fromBlock, toBlock, announcer: ANNOUNCER });
}

export type RawLog = { topics: string[]; data: string; blockNumber: string; transactionHash: string; logIndex?: string };
export type PqFound = {
  stealthAddress: string;
  token: string | null;
  blockNumber: number;
  txHash: string;
  caller: string;
  amountWei: string | null;
  /** The announcement itself, kept to re-derive the one-time key at withdrawal (no secret in it). */
  pqLog: { topics: string[]; data: string };
};

/** Scheme 3 announcements that belong to these keys. Uses only the tracking key: no spend key is touched while scanning. */
export function scanPq(k: SnapPqKeys, logs: RawLog[]): { checked: number; found: PqFound[] } {
  const ours = logs.filter((l) => String(l?.topics?.[1] ?? '').toLowerCase() === PQ_SCHEME_TOPIC);
  if (ours.length === 0) return { checked: 0, found: [] };
  const scanner = createPqScanner({ trackingKey: k.trackingKey, metaAddress: k.metaAddress });
  const found: PqFound[] = [];
  for (const log of ours) {
    const hits = scanPqLogs([log as PqLog], scanner);
    const hit = hits[0];
    if (!hit) continue;
    const a = decodeAnnouncementLog(log);
    if (!a || a.stealthAddress.toLowerCase() !== hit.stealthAddress.toLowerCase()) continue;
    found.push({
      stealthAddress: a.stealthAddress,
      token: a.token,
      blockNumber: a.blockNumber,
      txHash: a.txHash,
      caller: a.caller,
      amountWei: hit.amountWei === null ? null : hit.amountWei.toString(),
      pqLog: { topics: [...log.topics], data: log.data },
    });
  }
  return { checked: ours.length, found };
}

/** One-time private key for a found scheme 3 payment. Only called by the withdrawal signer; the caller zeroes it after use. */
export function pqStealthPrivateKey(k: SnapPqKeys, pqLog: { topics: string[]; data: string }, stealthAddress: string): Uint8Array {
  const hits = scanPqLogs([pqLog as PqLog], { trackingKey: k.trackingKey, metaAddress: k.metaAddress, masterKey: k.masterKey });
  const hit = hits[0];
  if (!hit?.stealthPrivateKey || hit.stealthAddress.toLowerCase() !== stealthAddress.toLowerCase()) {
    throw new Error('This payment does not open with the current keys. Nothing was sent.');
  }
  return hexToBytes(strip0x(hit.stealthPrivateKey));
}
