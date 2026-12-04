import type {
  OnHomePageHandler,
  OnInstallHandler,
  OnRpcRequestHandler,
  OnUserInputHandler,
  Json,
} from '@metamask/snaps-sdk';
import { MethodNotFoundError, UserInputEventType, UserRejectedRequestError } from '@metamask/snaps-sdk';
import {
  Address,
  Banner,
  Box,
  Button,
  Copyable,
  Divider,
  Dropdown,
  Field,
  Form,
  Heading,
  Input,
  Link,
  Option,
  Row,
  Section,
  Text,
} from '@metamask/snaps-sdk/jsx';

import {
  ANNOUNCER,
  ANNOUNCEMENT_TOPIC,
  HONESTY,
  SCHEME_TOPIC,
  checkAnnouncement,
  decodeAnnouncementLog,
  metaUri,
  payLink,
  pointToAddress,
  stealthPrivateKey,
} from './stealth';
import { secp256k1 } from '@noble/curves/secp256k1';
import { signTx1559 } from './tx';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { ignoreErrors, safeMessage } from './uisafe';
import { MIN_PIN, deriveWithChecks, keysFromStored, pinProblem, storedKeyMaterial } from './sigkeys';
import {
  ERC20_DECIMALS,
  ETH_TRANSFER_GAS,
  L1_FEE_FALLBACK,
  OP_GAS_ORACLE,
  TOKEN_TRANSFER_GAS_FALLBACK,
  encodeBalanceOf,
  encodeL1FeeUpperBound,
  feeCaps,
  formatUnits,
  gasFromEstimate,
  isAddress,
  l1Reserve,
  planEth,
  planToken,
  safetyChecks,
} from './withdraw';
import type { Check } from './withdraw';
import { CHAINS, DEFAULT_CHAIN, MIN_LOG_RANGE, PQ_CHAINS, SEPOLIA, chainById, chainByKey, chainOf, isRangeError, isRateLimit, startBlock, txUrl } from './chains';
import { PQ_SCHEME_ID, commitKeysRequest, pqKeysFromMaster, pqLogFilter, pqMasterFromSignatureAndPin, pqStealthPrivateKey, publicPqInfo, scanPq } from './pq';
import type { RawLog, SnapPqKeys } from './pq';
import type { ChainCfg } from './chains';
import {
  COMMITMENTS_DEPLOY_BLOCK,
  REGISTRY,
  REGISTRY_CHAINS,
  addrCall,
  commitmentOfCall,
  decodeAddressWord,
  decodeCommitment,
  decodeScheme1,
  decodeScheme3Full,
  metaOfCall,
  ownStatus,
  parseLookupQuery,
  registerKeysRequest,
  registryChainByKey,
  resolverCall,
} from './registry';
import type { LookupResult } from './registry';
import { PQ_REGISTRY } from './pq';
import { resolveCommittedMetaAddress, metaAddressToUri } from '@ephmoney/stealth-receive/pq';

export const INITIAL_LOOKBACK = 50_000; // Ethereum: blocks scanned on first run (about 7 days). Other chains: see chains.ts
export const CHUNK = 5_000;
export const MAX_CHUNKS_PER_SCAN = 20; // per chain and per Scan press

type Found = {
  /** chain the Announcement was read on. Missing on entries from 0.2.x = Ethereum (1). */
  chainId?: number;
  stealthAddress: string;
  ephemeralPublicKey: string;
  token: string | null;
  blockNumber: number;
  txHash: string;
  caller?: string;
  balanceWei?: string;
  tokenBalance?: string;
  tokenDecimals?: number;
  tokenSymbol?: string;
  withdrawn?: string[]; // tx hashes
  /** 3 = ERC-8441 hybrid (ML-KEM-768 + secp256k1). Missing = scheme 1. */
  scheme?: 3;
  /** scheme 3 only: the announcement, to re-derive the one-time key at withdrawal (public data, no secret). */
  pqLog?: { topics: string[]; data: string };
};
type Pending = {
  index: number;
  to?: string;
  asset?: string;
  review?: {
    kind: 'eth' | 'token';
    chainId: number;
    txTo: string;
    value: string;
    data: string;
    gasLimit: string;
    /** maxFeePerGas */
    gasPrice: string;
    maxPriorityFeePerGas: string;
    /** total max fee incl. the OP-stack L1 data fee reserve */
    fee: string;
    l1Fee?: string;
    amountText: string;
    checks: Check[];
  };
};
/** pqMaster (0.3.0+): 32-byte ERC-8441 scheme 3 keygen master, own scrypt domain. Missing on sessions unlocked by 0.2.x. */
type SigKeys = { version: 2; account: string; meta: string; pSpend: string; pView: string; pqMaster?: string };
type UnlockTrace = { step: 'account' | 'pin' | 'sign' | 'derive'; at: number };
type ChainScan = { lastBlock: number | null; span?: number };
/** lastBlock is the Ethereum cursor (kept in sync with scans['1'] so a 0.2.x downgrade does not rescan). scans holds one cursor per chain id. */
type State = { sigKeys?: SigKeys | null; unlockNote?: string | null; unlockTrace?: UnlockTrace | null; lastMeta?: string; lastBlock: number | null; scans?: Record<string, ChainScan>; found: Found[]; link?: string; linkChain?: string; scanChain?: string; destinations?: string[]; pending?: Pending | null; lookup?: LookupResult | null; lookupChain?: string; regCheck?: RegCheck | null; regChain?: string };
/** Result of "Check my registration" (public data only). */
type RegCheck = { chainId: number; chain: string; account: string; scheme1: 'registered' | 'different' | 'none' | 'invalid'; commitment?: 'registered' | 'different' | 'none'; at: number };

export class LockedError extends Error {
  constructor() {
    super('Receive Privately is locked. Open it from the Snaps menu and press Unlock.');
  }
}

/** Keys of the unlocked session, or null when locked. Only derived key material is stored (encrypted snap state). Never the PIN, never the signature. */
async function loadKeys() {
  const st = await getState();
  if (!st.sigKeys) return null;
  if (st.sigKeys.version !== 2 || !st.sigKeys.pSpend || !st.sigKeys.pView) {
    // Pre-0.2.1 state held a signature over a PIN-containing message. Drop it; keep lastMeta so the typo warning still fires.
    st.sigKeys = null;
    await setState(st);
    return null;
  }
  return keysFromStored(st.sigKeys.pSpend, st.sigKeys.pView);
}

async function askPin(title: string, body: string, error?: string) {
  const v = await snap.request({
    method: 'snap_dialog',
    params: {
      type: 'prompt',
      content: (
        <Box>
          <Heading>{title}</Heading>
          <Text>{body}</Text>
          {error ? <Banner title="Try again" severity="warning"><Text>{error}</Text></Banner> : null}
        </Box>
      ),
      placeholder: `PIN (${MIN_PIN}+ characters)`,
    },
  });
  if (typeof v !== 'string') throw new UserRejectedRequestError();
  return v;
}

/**
 * Unlock: the user picks an account and types a PIN twice, MetaMask asks for the same fixed message
 * twice (determinism check), and the snap combines the signature with the PIN locally. No snap_getEntropy.
 * Progress is written to state (step only, no secrets) instead of updating the popup: the popup can be closed by MetaMask at any point.
 */
async function unlock() {
  await markUnlock('account', null);
  const accounts = (await ethereum.request({ method: 'eth_requestAccounts' })) as string[];
  const account = accounts?.[0];
  if (!account || !isAddress(account)) throw new Error('No account was shared with the snap.');
  const body = 'Your PIN never appears in the message you sign. It is combined with the signature only inside this snap, so a copied signature alone cannot open your keys. Write the PIN down. With the same account and PIN you can restore on any device. If you lose the PIN, payments received here cannot be opened.';
  await markUnlock('pin');
  let pin = '';
  let error: string | undefined;
  for (let tries = 0; ; tries++) {
    if (tries >= 3) throw new Error(error ?? 'PIN not accepted.');
    pin = await askPin('Enter your PIN', body, error);
    error = pinProblem(pin) ?? undefined;
    if (error) continue;
    const again = await askPin('Repeat your PIN', 'Type the same PIN again to rule out a typo.');
    if (again !== pin) {
      error = 'The two PINs did not match.';
      continue;
    }
    break;
  }
  await markUnlock('sign');
  const sign = async (m: string) =>
    (await ethereum.request({ method: 'personal_sign', params: [`0x${bytesToHex(utf8ToBytes(m))}`, account] })) as string;
  const { keys, signature } = await deriveWithChecks(sign, account, pin);
  // Scheme 3 comes from the same signature and PIN through its own KDF domain. The signature is not stored.
  const pqMaster = `0x${bytesToHex(pqMasterFromSignatureAndPin(signature, pin))}`;
  const st = await getState();
  if (st.lastMeta && st.lastMeta !== keys.meta) {
    const ok = await snap.request({
      method: 'snap_dialog',
      params: {
        type: 'confirmation',
        content: (
          <Box>
            <Heading>Different keys than last time</Heading>
            <Text>This account and PIN open a different private receive address than the one used before on this device. If you mistyped the PIN or picked another account, cancel and try again.</Text>
            <Text>Continue only if you want to start with new keys. Payments sent to the old address stay on-chain and open again with the old account and PIN.</Text>
          </Box>
        ),
      },
    });
    if (!ok) throw new UserRejectedRequestError();
    st.found = [];
    st.lastBlock = null;
    st.scans = {};
    st.link = undefined;
    st.pending = null;
  }
  st.sigKeys = { version: 2, account, meta: keys.meta, ...storedKeyMaterial(keys), pqMaster };
  st.unlockNote = null;
  st.unlockTrace = null;
  st.lastMeta = keys.meta;
  await setState(st);
  return keys;
}

async function getKeys() {
  const have = await loadKeys();
  if (have) return have;
  try {
    return await unlock();
  } catch (e) {
    await bestEffort(() => markUnlock(null, e instanceof UserRejectedRequestError ? 'Cancelled.' : safeMessage(e)), undefined);
    throw e;
  }
}

/** Scheme 3 keys of the unlocked session, or null (locked, or unlocked by 0.2.x before scheme 3 existed). */
async function loadPqKeys(): Promise<SnapPqKeys | null> {
  if (!(await loadKeys())) return null;
  const st = await getState();
  return st.sigKeys?.pqMaster ? pqKeysFromMaster(st.sigKeys.pqMaster) : null;
}

/** Scheme 3 keys, unlocking (again) when needed. A 0.2.x session has no scheme 3 master, so it asks for the PIN once more. */
async function getPqKeys(): Promise<SnapPqKeys> {
  const have = await loadPqKeys();
  if (have) return have;
  try {
    await unlock();
  } catch (e) {
    await bestEffort(() => markUnlock(null, e instanceof UserRejectedRequestError ? 'Cancelled.' : safeMessage(e)), undefined);
    throw e;
  }
  const k = await loadPqKeys();
  if (!k) throw new Error('Scheme 3 keys are not available.');
  return k;
}

async function lock() {
  const st = await getState();
  st.sigKeys = null;
  st.pending = null;
  st.unlockNote = null;
  st.unlockTrace = null;
  await setState(st);
}

async function getState(): Promise<State> {
  const s = (await snap.request({ method: 'snap_manageState', params: { operation: 'get', encrypted: true } })) as State | null;
  return s ?? { lastBlock: null, found: [] };
}
async function setState(s: State) {
  await snap.request({ method: 'snap_manageState', params: { operation: 'update', newState: s as any, encrypted: true } });
}

/** Remember how far an unlock got (no secrets). If MetaMask kills the request or closes the popup, the home page can still say where it stopped. */
async function markUnlock(step: UnlockTrace['step'] | null, note?: string | null) {
  const st = await getState();
  st.unlockTrace = step ? { step, at: Date.now() } : null;
  if (note !== undefined) st.unlockNote = note;
  await setState(st);
}

/** Update the open interface, but never let a stale or closed interface break the flow. The result is stored in state and shown on the next open. */
async function showSafe(id: string, ui: JSX.Element) {
  await ignoreErrors(() => snap.request({ method: 'snap_updateInterface', params: { id, ui } }));
}

/** Best-effort read of optional chain data: on any error the explicit fallback is used and the flow continues. */
async function bestEffort<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

const rpc = async (method: string, params: unknown[] = []) => ethereum.request({ method, params } as any) as Promise<any>;

export function formatEth(wei: string | bigint) {
  const w = BigInt(wei);
  const whole = w / 10n ** 18n;
  const frac = (w % 10n ** 18n).toString().padStart(18, '0').slice(0, 6).replace(/0+$/u, '');
  return `${whole}${frac ? `.${frac}` : ''} ETH`;
}

export class ChainUnavailableError extends Error {}

/**
 * Point this snap's provider at chain c and prove it with eth_chainId. wallet_switchEthereumChain only changes the snap's own network
 * (no prompt, no change for the user's dapps). wallet_addEthereumChain is not available to snaps, so a network the user has not
 * added to MetaMask (often Robinhood Chain) gives a clear message instead.
 */
export async function useChain(c: ChainCfg) {
  const current = await bestEffort(async () => BigInt(await rpc('eth_chainId')), null as bigint | null);
  if (current === BigInt(c.id)) return;
  try {
    await rpc('wallet_switchEthereumChain', [{ chainId: c.hex }]);
  } catch (e) {
    const err = e as { code?: number; message?: string };
    if (err?.code === 4902 || /unrecognized|not been added|not added|unknown chain|4902/iu.test(String(err?.message ?? ''))) {
      throw new ChainUnavailableError(`${c.name} is not in your MetaMask networks. Add it (chain id ${c.id}) in MetaMask settings, then scan again.`);
    }
    throw new ChainUnavailableError(`MetaMask did not switch to ${c.name}.`);
  }
  const now = BigInt(await rpc('eth_chainId'));
  if (now !== BigInt(c.id)) throw new ChainUnavailableError(`MetaMask is not on ${c.name}. Nothing was read or sent.`);
}

const ethCall = async (call: { to: string; data: string }) => (await rpc('eth_call', [{ to: call.to, data: call.data }, 'latest'])) as string;

/** The canonical registry must have code on this network before anything is read from it or a transaction is prepared for it. */
async function requireRegistry(c: ChainCfg) {
  const code = String(await rpc('eth_getCode', [REGISTRY, 'latest']));
  if (!code || /^0x0*$/u.test(code)) throw new Error(`The ERC-6538 registry is not deployed on ${c.name}. Nothing was read or prepared.`);
}

/** ENS name to address on Ethereum (the ENS registry, then the name's resolver). Read only. */
async function resolveEns(name: string, node: string): Promise<string> {
  await useChain(DEFAULT_CHAIN);
  const resolver = decodeAddressWord(await ethCall(resolverCall(node)));
  if (!resolver) throw new Error(`${name} has no ENS resolver on Ethereum. Check the spelling or paste the 0x address.`);
  const addr = decodeAddressWord(await ethCall(addrCall(resolver, node)));
  if (!addr) throw new Error(`${name} does not point to an address.`);
  return addr;
}

/**
 * Look up what an address or ENS name published: scheme 1 and full scheme 3 bytes in the canonical ERC-6538 registry on the
 * chosen network, plus (Sepolia) the ERC-8441 commitment, whose bytes are accepted only when keccak256 matches. Public data only.
 */
export async function lookupRegistry(query: unknown, chainKey: unknown): Promise<LookupResult> {
  const q = parseLookupQuery(query);
  const c = registryChainByKey(chainKey) ?? DEFAULT_CHAIN;
  const address = q.kind === 'address' ? q.address : await resolveEns(q.name, q.node);
  await useChain(c);
  await requireRegistry(c);
  const scheme1 = decodeScheme1(await ethCall(metaOfCall(address, 1)));
  const scheme3 = decodeScheme3Full(await ethCall(metaOfCall(address, PQ_SCHEME_ID)));
  const out: LookupResult = { query: String(query).trim().slice(0, 100), address, chainId: c.id, chain: c.name, scheme1, scheme3, at: Date.now() };
  if (q.kind === 'ens') out.ensName = q.name;
  if (c.id === SEPOLIA.id) {
    const value = await bestEffort(async () => decodeCommitment(await ethCall(commitmentOfCall(PQ_REGISTRY, address))), null);
    if (value) {
      const head = parseInt(await rpc('eth_blockNumber'), 16);
      const resolved = await bestEffort(
        () => resolveCommittedMetaAddress((a: { method: string; params?: unknown[] }) => rpc(a.method, a.params ?? []), { registry: PQ_REGISTRY, registrant: address, fromBlock: COMMITMENTS_DEPLOY_BLOCK, toBlock: head, chunk: 50_000 }),
        null,
      );
      out.commitment = resolved
        ? { value, verified: true, uri: metaAddressToUri(resolved.meta) }
        : { value, verified: false, note: 'A commitment is set, but no matching bytes were found in the registry logs. Ask the receiver for the address and check it against this commitment.' };
    } else {
      out.commitment = { value: null, verified: false };
    }
  }
  return out;
}

/** Is this session's scheme 1 address (and, on Sepolia, its scheme 3 commitment) registered for the account the keys come from? */
async function checkOwnRegistration(chainKey: unknown): Promise<RegCheck> {
  const keys = await loadKeys();
  if (!keys) throw new LockedError();
  const st = await getState();
  const account = st.sigKeys?.account;
  if (!account) throw new Error('No account in this session. Lock and unlock again.');
  const c = registryChainByKey(chainKey) ?? DEFAULT_CHAIN;
  await useChain(c);
  await requireRegistry(c);
  const r: RegCheck = { chainId: c.id, chain: c.name, account, scheme1: ownStatus(decodeScheme1(await ethCall(metaOfCall(account, 1))), keys.meta), at: Date.now() };
  if (c.id === SEPOLIA.id && st.sigKeys?.pqMaster) {
    const mine = pqKeysFromMaster(st.sigKeys.pqMaster).commitment.toLowerCase();
    const v = await bestEffort(async () => decodeCommitment(await ethCall(commitmentOfCall(PQ_REGISTRY, account))), null);
    r.commitment = !v ? 'none' : v.toLowerCase() === mine ? 'registered' : 'different';
  }
  return r;
}

function scanCursor(state: State, c: ChainCfg): ChainScan {
  state.scans = state.scans ?? {};
  if (!state.scans['1']) state.scans['1'] = { lastBlock: state.lastBlock ?? null }; // migrate the 0.2.x single cursor (it was Ethereum)
  const k = String(c.id);
  state.scans[k] = state.scans[k] ?? { lastBlock: null };
  return state.scans[k] as ChainScan;
}

const sameFound = (a: Found, chainId: number, addr: string) => (a.chainId ?? 1) === chainId && a.stealthAddress.toLowerCase() === addr.toLowerCase();

export type ChainScanResult = { chain: string; checked: number; upToBlock: number | null; head: number | null; done: boolean; error?: string };

/** Scan one chain from its own cursor. Progress is saved after every page, so a rate limit or a closed popup resumes where it stopped. */
async function scanChain(keys: NonNullable<Awaited<ReturnType<typeof loadKeys>>>, c: ChainCfg): Promise<ChainScanResult> {
  await useChain(c);
  const head = parseInt(await rpc('eth_blockNumber'), 16);
  const state = await getState();
  const cur = scanCursor(state, c);
  let from = cur.lastBlock === null ? startBlock(c, head) : cur.lastBlock + 1;
  let span = Math.max(MIN_LOG_RANGE, Math.min(cur.span ?? c.logRange, c.logRange));
  let chunks = 0;
  let checked = 0;
  let error: string | undefined;
  while (from <= head && chunks < MAX_CHUNKS_PER_SCAN) {
    const to = Math.min(head, from + span - 1);
    let logs: any[];
    try {
      logs = await rpc('eth_getLogs', [
        { address: ANNOUNCER, topics: [ANNOUNCEMENT_TOPIC, SCHEME_TOPIC], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` },
      ]);
    } catch (e) {
      if (isRangeError(e) && span > MIN_LOG_RANGE) {
        span = Math.max(MIN_LOG_RANGE, Math.floor(span / 2));
        cur.span = span;
        continue;
      }
      error = isRateLimit(e) ? `${c.name} RPC is rate limiting. Progress is kept, press Scan again in a minute.` : `${c.name}: ${safeMessage(e)}`;
      break;
    }
    for (const log of logs ?? []) {
      const a = decodeAnnouncementLog(log);
      if (!a) continue;
      checked += 1;
      const mine = checkAnnouncement(keys, a.ephemeralPublicKey, a.viewTag, a.stealthAddress);
      if (mine && !state.found.some((f) => sameFound(f, c.id, mine))) {
        state.found.push({ chainId: c.id, stealthAddress: mine, ephemeralPublicKey: a.ephemeralPublicKey, token: a.token, blockNumber: a.blockNumber, txHash: a.txHash, caller: a.caller });
      }
    }
    cur.lastBlock = to;
    if (c.id === 1) state.lastBlock = to;
    from = to + 1;
    chunks += 1;
    await setState(state);
    if (c.pauseMs && from <= head && chunks < MAX_CHUNKS_PER_SCAN) await new Promise((r) => setTimeout(r, c.pauseMs));
  }
  for (const f of state.found) if (chainOf(f).id === c.id) await refreshBalances(f);
  await setState(state);
  return { chain: c.name, checked, upToBlock: cur.lastBlock, head, done: (cur.lastBlock ?? -1) >= head, error };
}

/** Scan new ERC-5564 announcements on the chosen chains (default all four), keep the ones that are ours, refresh balances. */
export async function scan(only?: string) {
  const keys = await loadKeys();
  if (!keys) throw new LockedError();
  const one = only && only !== 'all' ? chainByKey(only) : undefined;
  const targets = one ? [one] : [...CHAINS];
  const results: ChainScanResult[] = [];
  for (const c of targets) {
    try {
      results.push(await scanChain(keys, c));
    } catch (e) {
      if (e instanceof LockedError) throw e;
      results.push({ chain: c.name, checked: 0, upToBlock: null, head: null, done: false, error: e instanceof ChainUnavailableError ? e.message : `${c.name}: ${safeMessage(e)}` });
    }
  }
  const state = await getState();
  const checked = results.reduce((n, r) => n + r.checked, 0);
  return { checked, found: state.found.length, results, done: results.every((r) => r.done) };
}

/** Scan schemeId 3 announcements on one network (Sepolia by default). Same paging, cursor and resume rules as scheme 1. */
async function scanPqChain(k: SnapPqKeys, c: ChainCfg): Promise<ChainScanResult> {
  await useChain(c);
  const head = parseInt(await rpc('eth_blockNumber'), 16);
  const state = await getState();
  state.scans = state.scans ?? {};
  const key = `pq:${c.id}`;
  const cur = (state.scans[key] = state.scans[key] ?? { lastBlock: null }) as ChainScan;
  let from = cur.lastBlock === null ? startBlock(c, head) : cur.lastBlock + 1;
  let span = Math.max(MIN_LOG_RANGE, Math.min(cur.span ?? c.logRange, c.logRange));
  let chunks = 0;
  let checked = 0;
  let error: string | undefined;
  while (from <= head && chunks < MAX_CHUNKS_PER_SCAN) {
    const to = Math.min(head, from + span - 1);
    let logs: RawLog[];
    try {
      logs = await rpc('eth_getLogs', [pqLogFilter(from, to)]);
    } catch (e) {
      if (isRangeError(e) && span > MIN_LOG_RANGE) {
        span = Math.max(MIN_LOG_RANGE, Math.floor(span / 2));
        cur.span = span;
        continue;
      }
      error = isRateLimit(e) ? `${c.name} RPC is rate limiting. Progress is kept, press Scan again in a minute.` : `${c.name}: ${safeMessage(e)}`;
      break;
    }
    const r = scanPq(k, logs ?? []);
    checked += r.checked;
    for (const m of r.found) {
      if (state.found.some((f) => sameFound(f, c.id, m.stealthAddress))) continue;
      state.found.push({ chainId: c.id, scheme: PQ_SCHEME_ID, stealthAddress: m.stealthAddress, ephemeralPublicKey: '', token: m.token, blockNumber: m.blockNumber, txHash: m.txHash, caller: m.caller, pqLog: m.pqLog });
    }
    cur.lastBlock = to;
    from = to + 1;
    chunks += 1;
    await setState(state);
  }
  for (const f of state.found) if (chainOf(f).id === c.id) await refreshBalances(f);
  await setState(state);
  return { chain: `${c.name} (scheme 3)`, checked, upToBlock: cur.lastBlock, head, done: (cur.lastBlock ?? -1) >= head, error };
}

export async function scanPqAll() {
  const k = await loadPqKeys();
  if (!k) throw new LockedError();
  const results: ChainScanResult[] = [];
  for (const c of PQ_CHAINS) {
    try {
      results.push(await scanPqChain(k, c));
    } catch (e) {
      results.push({ chain: `${c.name} (scheme 3)`, checked: 0, upToBlock: null, head: null, done: false, error: e instanceof ChainUnavailableError ? e.message : `${c.name}: ${safeMessage(e)}` });
    }
  }
  const state = await getState();
  return { checked: results.reduce((n, r) => n + r.checked, 0), found: state.found.length, results, done: results.every((r) => r.done) };
}

export function scanNote(r: Awaited<ReturnType<typeof scan>>) {
  return r.results
    .map((x) => (x.error ? x.error : `${x.chain}: checked ${x.checked} announcements up to block ${x.upToBlock}.${x.done ? '' : ' More blocks left, press Scan again.'}`))
    .join(' ');
}

/** Balances of one found address. The caller must have switched to the payment's chain (useChain). */
async function refreshBalances(f: Found) {
  const c = chainOf(f);
  f.balanceWei = await bestEffort(async () => BigInt(await rpc('eth_getBalance', [f.stealthAddress, 'latest'])).toString(), f.balanceWei);
  if (f.token) {
    const token = f.token;
    f.tokenBalance = await bestEffort(async () => BigInt(await rpc('eth_call', [{ to: token, data: encodeBalanceOf(f.stealthAddress) }, 'latest'])).toString(), f.tokenBalance);
    const known = c.knownTokens[token.toLowerCase()];
    if (known) {
      f.tokenDecimals = known.decimals;
      f.tokenSymbol = known.symbol;
    } else if (f.tokenDecimals === undefined) {
      const decimals = await bestEffort(async () => Number(BigInt(await rpc('eth_call', [{ to: token, data: `0x${ERC20_DECIMALS}` }, 'latest']))), undefined as number | undefined);
      if (decimals !== undefined) {
        f.tokenDecimals = decimals;
        f.tokenSymbol = 'tokens';
      }
    }
  }
}

const netLabel = (f: Found) => `${chainOf(f).name}${f.scheme === PQ_SCHEME_ID ? ' (scheme 3)' : ''}`;

function rowLabel(f: Found) {
  const eth = formatEth(f.balanceWei ?? '0');
  if (!f.token) return eth;
  return `${formatUnits(BigInt(f.tokenBalance ?? '0'), f.tokenDecimals ?? 18)} ${f.tokenSymbol ?? 'tokens'} + ${eth}`;
}

function withdrawUi(f: Found, p: Pending, msg?: string) {
  const hasToken = Boolean(f.token);
  const options = [<Option value="eth">All ETH (minus network fee)</Option>];
  if (hasToken) options.push(<Option value="token">{`All ${f.tokenSymbol ?? 'tokens'}`}</Option>);
  return (
    <Box>
      <Heading>Withdraw</Heading>
      <Row label="Network">
        <Text>{netLabel(f)}</Text>
      </Row>
      <Row label="From one-time address">
        <Address address={f.stealthAddress as `0x${string}`} />
      </Row>
      <Text>Balance: {rowLabel(f)}</Text>
      <Form name="wd-form">
        <Field label="Send to (a fresh wallet that is not linked to you)">
          <Input name="to" placeholder="0x..." value={p.to ?? ''} />
        </Field>
        <Field label="What to send">
          <Dropdown name="asset" value={p.asset ?? (hasToken ? 'token' : 'eth')}>
            {options}
          </Dropdown>
        </Field>
        <Button type="submit" name="wd-review">Review</Button>
      </Form>
      {msg ? <Banner title="Cannot continue" severity="warning"><Text>{msg}</Text></Banner> : null}
      <Button name="wd-back">Back</Button>
    </Box>
  );
}

function reviewUi(f: Found, p: Pending) {
  const r = p.review!;
  const blocked = r.checks.some((c) => c.level === 'block');
  return (
    <Box>
      <Heading>Review withdrawal</Heading>
      <Row label="Network">
        <Text>{`${chainOf(f).name} (chain id ${r.chainId ?? 1})`}</Text>
      </Row>
      <Row label="From">
        <Address address={f.stealthAddress as `0x${string}`} />
      </Row>
      <Row label="To">
        <Address address={p.to as `0x${string}`} />
      </Row>
      <Row label="Amount">
        <Text>{r.amountText}</Text>
      </Row>
      <Row label="Network fee (max)">
        <Text>{formatEth(r.fee)}</Text>
      </Row>
      {r.l1Fee ? (
        <Row label="Includes L1 data fee reserve">
          <Text>{formatEth(r.l1Fee)}</Text>
        </Row>
      ) : null}
      {r.checks.map((c) => (
        <Banner title={c.level === 'block' ? `Blocked (${c.code})` : `Check (${c.code})`} severity={c.level === 'block' ? 'danger' : 'warning'}>
          <Text>{c.text}</Text>
        </Banner>
      ))}
      {blocked ? <Text>Choose another destination.</Text> : <Button name="wd-confirm">Confirm and send</Button>}
      <Button name="wd-edit">Change</Button>
    </Box>
  );
}

function sentUi(f: Found, hash: string) {
  return (
    <Box>
      <Heading>Sent</Heading>
      <Text>{`Withdrawal submitted on ${chainOf(f).name} from ${f.stealthAddress.slice(0, 8)}...`}</Text>
      <Copyable value={hash} />
      <Link href={txUrl(chainOf(f), hash)}>{`View on ${chainOf(f).explorerName}`}</Link>
      <Button name="wd-back">Back</Button>
    </Box>
  );
}

/** Fee caps for the payment's chain (caller has switched to it). */
async function feesNow(c: ChainCfg) {
  const block = await rpc('eth_getBlockByNumber', ['latest', false]);
  const baseFee = BigInt(block?.baseFeePerGas ?? (await bestEffort(() => rpc('eth_gasPrice'), '0x0')));
  const prio = c.fee === 'arbitrum' ? 0n : await bestEffort(async () => BigInt(await rpc('eth_maxPriorityFeePerGas')), 10n ** 9n); // fallback 1 gwei
  return { ...feeCaps(c.fee, baseFee, prio), now: Number(BigInt(block?.timestamp ?? '0x0')) };
}

/** OP-stack only: reserve for the L1 data fee, which is charged on top of gasLimit * gasPrice. Upper bound from the GasPriceOracle. */
async function l1FeeReserve(c: ChainCfg, data: string) {
  if (c.fee !== 'op') return 0n;
  const size = 120 + Math.ceil(String(data).replace(/^0x/u, '').length / 2); // unsigned type-2 tx: fixed fields <= ~120 bytes + calldata
  const bound = await bestEffort(async () => BigInt(await rpc('eth_call', [{ to: OP_GAS_ORACLE, data: encodeL1FeeUpperBound(size) }, 'latest'])), L1_FEE_FALLBACK);
  return l1Reserve(bound);
}

async function buildReview(state: State, f: Found, p: Pending): Promise<string | null> {
  const to = String(p.to ?? '').trim();
  if (!isAddress(to)) return 'Enter a valid 0x address.';
  const c = chainOf(f);
  await useChain(c);
  await refreshBalances(f);
  const { maxFeePerGas: gasPrice, maxPriorityFeePerGas, now } = await feesNow(c);
  const payer: string | null = f.caller ?? null;
  const payerTx: string | null = await bestEffort(async () => (await rpc('eth_getTransactionByHash', [f.txHash]))?.from ?? null, null);
  const receivedSecondsAgo: number | null = await bestEffort(async () => {
    const b = await rpc('eth_getBlockByNumber', [`0x${f.blockNumber.toString(16)}`, false]);
    return b?.timestamp && now ? now - Number(BigInt(b.timestamp)) : null;
  }, null);
  const checks = safetyChecks({
    to,
    payer,
    ownStealthAddresses: state.found.map((x) => x.stealthAddress),
    pastDestinations: state.destinations ?? [],
    receivedSecondsAgo,
  });
  if (payerTx && payerTx.toLowerCase() === to.toLowerCase() && !checks.some((ch) => ch.code === 'H2')) {
    checks.unshift({ level: 'block', code: 'H2', text: 'This is the wallet that sent the payment. Sending back links the payment to you.' });
  }
  const eth = BigInt(f.balanceWei ?? '0');
  const common = { chainId: c.id, gasPrice: gasPrice.toString(), maxPriorityFeePerGas: maxPriorityFeePerGas.toString(), checks };
  if ((p.asset ?? 'eth') === 'token' && f.token) {
    const bal = BigInt(f.tokenBalance ?? '0');
    const token = f.token;
    const data = `0xa9059cbb${to.slice(2).toLowerCase().padStart(64, '0')}${bal.toString(16).padStart(64, '0')}`;
    const est = await bestEffort(async () => BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to: token, data }])), null as bigint | null);
    // Arbitrum chains price L1 data in gas units, so a fixed fallback can be too low there: require a real estimate.
    if (est === null && c.fee === 'arbitrum') return `Could not estimate the ${c.name} network fee. Nothing was sent, try again.`;
    const gasLimit = est === null ? TOKEN_TRANSFER_GAS_FALLBACK : (est * 6n) / 5n;
    const l1 = await l1FeeReserve(c, data);
    const plan = planToken(f.token, to, bal, eth, gasPrice, gasLimit, l1);
    if (!plan.ok) return plan.needWei ? `${plan.reason} Needed: ${formatEth(plan.needWei)}.` : plan.reason;
    if (plan.kind !== 'token') return 'Unexpected plan.';
    p.review = { ...common, kind: 'token', txTo: plan.txTo, value: '0', data: plan.data, gasLimit: plan.gasLimit.toString(), fee: plan.fee.toString(), l1Fee: l1 ? l1.toString() : undefined, amountText: `${formatUnits(bal, f.tokenDecimals ?? 18)} ${f.tokenSymbol ?? 'tokens'}` };
    return null;
  }
  let gasLimit: bigint | null;
  if (c.fee === 'arbitrum') {
    // 21000 is not enough on Arbitrum chains (the L1 part is in gas units): always estimate.
    gasLimit = await bestEffort(async () => gasFromEstimate(BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to, value: '0x1' }]))), null as bigint | null);
    if (gasLimit === null) return `Could not estimate the ${c.name} network fee. Nothing was sent, try again.`;
  } else if (c.stateGas) {
    // New-account state gas (live on Sepolia: about 207k to a never-used address) makes a flat 21000 revert: always estimate.
    // Use the estimate as is, no +20%: fee cap == tip cap, so any unused gas is refunded to the one-time address and stays
    // there as dust (a +20% limit left about 9% of a 0.0005 ETH payment behind in the Flask test). The node's estimate is the
    // lowest limit that succeeds and a plain transfer does not depend on the value. Turn stateGas on for a mainnet chain when it ships there.
    gasLimit = await bestEffort(async () => {
      const est = BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to, value: '0x1' }]));
      return est <= ETH_TRANSFER_GAS ? ETH_TRANSFER_GAS : est;
    }, null as bigint | null);
    if (gasLimit === null) return `Could not estimate the ${c.name} network fee. Nothing was sent, try again.`;
  } else {
    gasLimit = await bestEffort(async () => {
      const code = await rpc('eth_getCode', [to, 'latest']);
      if (!code || code === '0x') return ETH_TRANSFER_GAS; // plain address
      return (BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to, value: '0x1' }])) * 6n) / 5n;
    }, ETH_TRANSFER_GAS);
  }
  const l1 = await l1FeeReserve(c, '0x');
  const plan = planEth(eth, gasPrice, gasLimit, l1);
  if (!plan.ok) return plan.needWei ? `${plan.reason} Needed: ${formatEth(plan.needWei)} more.` : plan.reason;
  if (plan.kind !== 'eth') return 'Unexpected plan.';
  p.review = { ...common, kind: 'eth', txTo: to, value: plan.value.toString(), data: '0x', gasLimit: plan.gasLimit.toString(), fee: plan.fee.toString(), l1Fee: l1 ? l1.toString() : undefined, amountText: formatEth(plan.value) };
  return null;
}

/** Derive the one-time key, check it controls the address, sign for the payment's own chain and broadcast. The key never leaves this function. */
async function sendWithdrawal(f: Found, p: Pending) {
  const r = p.review!;
  if (r.checks.some((ch) => ch.level === 'block')) throw new Error('Blocked by a safety check.');
  const c = chainOf(f);
  if ((r.chainId ?? 1) !== c.id) throw new Error('This review was made for another network. Press Change and review again. Nothing was sent.');
  await useChain(c);
  const chainId = BigInt(await rpc('eth_chainId'));
  if (chainId !== BigInt(c.id)) throw new Error(`MetaMask is not on ${c.name}. Nothing was sent.`);
  const nonce = BigInt(await rpc('eth_getTransactionCount', [f.stealthAddress, 'pending']));
  const keys = await loadKeys();
  if (!keys) throw new LockedError();
  let priv: Uint8Array;
  if (f.scheme === PQ_SCHEME_ID) {
    const pq = await loadPqKeys();
    if (!pq || !f.pqLog) throw new LockedError();
    priv = pqStealthPrivateKey(pq, f.pqLog, f.stealthAddress);
  } else {
    priv = stealthPrivateKey(keys, f.ephemeralPublicKey);
  }
  let raw: string;
  try {
    const addr = pointToAddress(secp256k1.ProjectivePoint.fromHex(secp256k1.getPublicKey(priv, false)));
    if (addr.toLowerCase() !== f.stealthAddress.toLowerCase()) throw new Error('Key check failed, nothing was sent.');
    raw = signTx1559(
      { chainId: BigInt(c.id), nonce, maxPriorityFeePerGas: BigInt(r.maxPriorityFeePerGas ?? r.gasPrice), maxFeePerGas: BigInt(r.gasPrice), gasLimit: BigInt(r.gasLimit), to: r.txTo, value: BigInt(r.value), data: r.data },
      priv,
    );
  } finally {
    priv.fill(0);
  }
  return (await rpc('eth_sendRawTransaction', [raw])) as string;
}

function unlockingUi() {
  return (
    <Box>
      <Heading>Unlocking</Heading>
      <Text>MetaMask will ask for your account, then your PIN (twice), then two signature requests for the same message. The message does not contain your PIN.</Text>
      <Text>If this popup closes or you do not see a signature request: open the MetaMask icon again. A pending request waits there. Then open this snap's home page again to see how far the unlock got.</Text>
    </Box>
  );
}

const STEP_TEXT: Record<UnlockTrace['step'], string> = {
  account: 'waiting for the account choice',
  pin: 'waiting for the PIN',
  sign: 'waiting for your signature in MetaMask (open the MetaMask icon: a pending request may be waiting)',
  derive: 'deriving keys',
};

function lockedUi(note?: string, trace?: UnlockTrace | null) {
  return (
    <Box>
      <Heading>Receive privately</Heading>
      <Text>Locked. Unlock with your MetaMask account and your PIN to see your private receive address and payments.</Text>
      <Text>{`First time? Choose a PIN of at least ${MIN_PIN} characters and write it down. MetaMask will then ask you to sign the same message twice. The message does not contain your PIN, sends no transaction and costs nothing.`}</Text>
      <Button name="unlock">Unlock</Button>
      {note ? <Banner title="Not unlocked" severity="warning"><Text>{note}</Text></Banner> : null}
      {!note && trace ? <Banner title="Last unlock did not finish" severity="info"><Text>{`It stopped while ${STEP_TEXT[trace.step]}. Press Unlock to try again.`}</Text></Banner> : null}
      <Banner title="What this hides" severity="info">
        <Text>{HONESTY}</Text>
      </Banner>
    </Box>
  );
}

/** ERC-8441 scheme 3 block of the home page: public meta-address, its commitment, Sepolia scan. Never a private key. */
function pqUi(state: State) {
  const master = state.sigKeys?.pqMaster;
  if (!master) {
    return (
      <Section>
        <Heading>Post-quantum receive (ERC-8441 scheme 3)</Heading>
        <Text>This session was unlocked by an older version. Unlock once more with the same account and PIN to add the scheme 3 address. Your scheme 1 address does not change.</Text>
        <Button name="pq-enable">Add scheme 3</Button>
      </Section>
    );
  }
  const k = pqKeysFromMaster(master);
  return (
    <Section>
      <Heading>Post-quantum receive (ERC-8441 scheme 3)</Heading>
      <Text>Testnet preview on Sepolia. Hybrid ML-KEM-768 plus secp256k1: a payment stays private even if secp256k1 is broken later. Same account and PIN, separate keys.</Text>
      <Text>{`Scheme 3 receive address (${PQ_META_BYTES_TEXT})`}</Text>
      <Copyable value={k.metaUri} />
      <Text>Commitment, keccak256 of the address (what commitKeys stores)</Text>
      <Copyable value={k.commitment} />
      <Button name="pq-scan">{`Scan ${SEPOLIA.name} (scheme 3)`}</Button>
    </Section>
  );
}
const PQ_META_BYTES_TEXT = '1250 bytes';

const REG1_TEXT: Record<RegCheck['scheme1'], string> = {
  registered: 'Registered. Senders who look up this account find your private receive address.',
  different: 'This account has a different scheme 1 address registered (other keys or an older PIN). Register again to replace it.',
  none: 'Not registered yet.',
  invalid: 'The registry holds bytes that are not a valid scheme 1 address. Register again to replace them.',
};
const REG3_TEXT: Record<NonNullable<RegCheck['commitment']>, string> = {
  registered: 'Scheme 3 commitment: registered, matches your scheme 3 address.',
  different: 'Scheme 3 commitment: set, but for a different scheme 3 address.',
  none: 'Scheme 3 commitment: not set.',
};

function lookupUi(r: LookupResult) {
  return (
    <Section>
      <Text>{`Result on ${r.chain}${r.ensName ? ` for ${r.ensName}` : ''}`}</Text>
      <Row label="Registrant">
        <Address address={r.address as `0x${string}`} />
      </Row>
      {r.scheme1.status === 'ok' ? (
        <Box>
          <Text>Scheme 1 (secp256k1, ERC-5564): registered</Text>
          <Copyable value={r.scheme1.uri} />
          {r.chainId === SEPOLIA.id ? (
            <Text>Sepolia is a testnet: no pay link. The address above works on every network.</Text>
          ) : (
            <Box>
              <Text>{`Pay link for this receiver on ${r.chain}`}</Text>
              <Copyable value={payLink(r.scheme1.meta, { chain: chainById(r.chainId)?.key })} />
            </Box>
          )}
        </Box>
      ) : (
        <Text>{r.scheme1.status === 'none' ? 'Scheme 1 (secp256k1, ERC-5564): not registered' : 'Scheme 1: the registry holds invalid bytes, do not pay to them'}</Text>
      )}
      {r.scheme3.status === 'ok' ? (
        <Box>
          <Text>Scheme 3 (ML-KEM-768 plus secp256k1, ERC-8441): full address registered</Text>
          <Copyable value={r.scheme3.uri} />
        </Box>
      ) : (
        <Text>{r.scheme3.status === 'none' ? 'Scheme 3 full address: not registered' : 'Scheme 3: the registry holds invalid bytes, do not pay to them'}</Text>
      )}
      {r.commitment ? (
        r.commitment.value ? (
          <Box>
            <Text>{r.commitment.verified ? 'Scheme 3 commitment (Sepolia sketch): set, address found and verified against it' : 'Scheme 3 commitment (Sepolia sketch): set'}</Text>
            <Copyable value={r.commitment.value} />
            {r.commitment.uri ? <Copyable value={r.commitment.uri} /> : null}
            {r.commitment.note ? <Text>{r.commitment.note}</Text> : null}
          </Box>
        ) : (
          <Text>Scheme 3 commitment (Sepolia sketch): not set</Text>
        )
      ) : null}
    </Section>
  );
}

/** ERC-6538 block of the home page: own registration status, how to register, and lookup of anyone. Public data only. */
function registryUi(state: State, lookupNote?: string) {
  const rc = state.regCheck;
  return (
    <Section>
      <Heading>Registry (ERC-6538)</Heading>
      <Text>Publish your private receive address once in the canonical ERC-6538 registry, so people can pay you privately from your account or ENS name alone. Registering shows publicly that this account receives stealth payments. The payments themselves stay unlinked from it.</Text>
      <Text>{'To register, use a site that supports this snap and press Register. MetaMask shows the registerKeys transaction from your account, you review the gas and approve it. This snap never sends it on its own.'}</Text>
      <Form name="reg-form">
        <Field label="Network">
          <Dropdown name="regChain" value={state.regChain ?? 'eth'}>
            {REGISTRY_CHAINS.map((c) => (
              <Option value={c.key}>{c.name}</Option>
            ))}
          </Dropdown>
        </Field>
        <Button type="submit" name="reg-check">Check my registration</Button>
      </Form>
      {rc ? <Text>{`${rc.chain}: ${REG1_TEXT[rc.scheme1]}`}</Text> : null}
      {rc?.commitment ? <Text>{REG3_TEXT[rc.commitment]}</Text> : null}
      <Divider />
      <Text>Look up anyone</Text>
      <Form name="lookup-form">
        <Field label="Address or ENS name">
          <Input name="q" placeholder="name.eth or 0x..." />
        </Field>
        <Field label="Registry network">
          <Dropdown name="lookupChain" value={state.lookupChain ?? 'eth'}>
            {REGISTRY_CHAINS.map((c) => (
              <Option value={c.key}>{c.name}</Option>
            ))}
          </Dropdown>
        </Field>
        <Button type="submit" name="lookup">Look up</Button>
      </Form>
      {lookupNote ? <Text>{lookupNote}</Text> : null}
      {state.lookup ? lookupUi(state.lookup) : null}
      <Text>ENS names are read on Ethereum. Registry reads go through MetaMask, like scanning.</Text>
    </Section>
  );
}

function homeUi(meta: string, state: State, note?: string, regNote?: string) {
  const account = state.sigKeys?.account;
  return (
    <Box>
      <Heading>Receive privately</Heading>
      {account ? (
        <Row label="Keys from account">
          <Address address={account as `0x${string}`} />
        </Row>
      ) : null}
      <Text>Share this once. Every payment lands on a fresh one-time address that only you can open.</Text>
      <Section>
        <Text>Your private receive address (ERC-5564)</Text>
        <Copyable value={metaUri(meta)} />
      </Section>
      <Form name="link-form">
        <Field label="Network the payer uses">
          <Dropdown name="chain" value={state.linkChain ?? 'eth'}>
            {CHAINS.map((c) => (
              <Option value={c.key}>{c.name}</Option>
            ))}
          </Dropdown>
        </Field>
        <Field label="Amount in ETH (optional)">
          <Input name="amount" placeholder="0.05" />
        </Field>
        <Field label="Note (optional)">
          <Input name="note" placeholder="Invoice 12" />
        </Field>
        <Button type="submit" name="make-link">Create pay link</Button>
      </Form>
      {state.link ? (
        <Section>
          <Text>Pay link</Text>
          <Copyable value={state.link} />
        </Section>
      ) : null}
      <Divider />
      <Button name="scan">Scan all networks</Button>
      <Form name="scan-form">
        <Field label="Or scan one network">
          <Dropdown name="scanChain" value={state.scanChain ?? 'eth'}>
            {CHAINS.map((c) => (
              <Option value={c.key}>{c.name}</Option>
            ))}
          </Dropdown>
        </Field>
        <Button type="submit" name="scan-one">Scan this network</Button>
      </Form>
      {note ? <Text>{note}</Text> : null}
      {state.found.length === 0 ? (
        <Text>No payments found yet.</Text>
      ) : (
        <Box>
          {state.found.map((f, i) => (
            <Box>
              <Row label={`${netLabel(f)}: ${rowLabel(f)}`}>
                <Address address={f.stealthAddress as `0x${string}`} />
              </Row>
              <Button name={`wd-${i}`}>Withdraw</Button>
            </Box>
          ))}
        </Box>
      )}
      <Banner title="What this hides" severity="info">
        <Text>{HONESTY}</Text>
      </Banner>
      <Divider />
      {registryUi(state, regNote)}
      <Divider />
      {pqUi(state)}
      <Divider />
      <Button name="lock">Lock</Button>
      <Text>Lock removes the keys from this snap. Your payments stay on-chain. Unlock again with the same account and PIN.</Text>
    </Box>
  );
}

export const onHomePage: OnHomePageHandler = async () => {
  const keys = await loadKeys();
  const state = await getState();
  if (!keys) return { content: lockedUi(state.unlockNote ?? undefined, state.unlockTrace) };
  return { content: homeUi(keys.meta, state) };
};

export const onUserInput: OnUserInputHandler = async ({ id, event }) => {
  const show = async (ui: JSX.Element) => snap.request({ method: 'snap_updateInterface', params: { id, ui } });
  if (event.type === UserInputEventType.ButtonClickEvent && event.name === 'unlock') {
    await showSafe(id, unlockingUi());
    try {
      const k = await unlock();
      await showSafe(id, homeUi(k.meta, await getState()));
    } catch (e) {
      const msg = e instanceof UserRejectedRequestError ? 'Cancelled.' : safeMessage(e);
      await bestEffort(() => markUnlock(null, msg), undefined);
      await showSafe(id, lockedUi(msg));
    }
    return;
  }
  if (event.type === UserInputEventType.ButtonClickEvent && event.name === 'lock') {
    await lock();
    await show(lockedUi());
    return;
  }
  const keys = await loadKeys();
  if (!keys) {
    await show(lockedUi());
    return;
  }
  if (event.type === UserInputEventType.ButtonClickEvent && event.name === 'pq-enable') {
    await showSafe(id, unlockingUi());
    let note: string | undefined;
    try {
      await getPqKeys();
    } catch (e) {
      note = e instanceof UserRejectedRequestError ? 'Cancelled.' : safeMessage(e);
    }
    const k2 = await loadKeys();
    await showSafe(id, k2 ? homeUi(k2.meta, await getState(), note) : lockedUi(note));
    return;
  }
  if (event.type === UserInputEventType.ButtonClickEvent && event.name === 'pq-scan') {
    let note: string;
    try {
      note = scanNote(await scanPqAll());
    } catch (e) {
      note = `Scan failed: ${(e as Error).message}`;
    }
    await snap.request({ method: 'snap_updateInterface', params: { id, ui: homeUi(keys.meta, await getState(), note) } });
    return;
  }
  if (event.type === UserInputEventType.ButtonClickEvent && event.name?.startsWith('wd')) {
    const state = await getState();
    const name = event.name;
    if (/^wd-\d+$/u.test(name)) {
      const index = Number(name.slice(3));
      const f = state.found[index];
      if (!f) return;
      state.pending = { index };
      await bestEffort(async () => {
        await useChain(chainOf(f));
        await refreshBalances(f);
      }, undefined);
      await setState(state);
      await show(withdrawUi(f, state.pending));
      return;
    }
    const p = state.pending;
    const f = p ? state.found[p.index] : undefined;
    if (name === 'wd-back' || !p || !f) {
      state.pending = null;
      await setState(state);
      await show(homeUi(keys.meta, state));
      return;
    }
    if (name === 'wd-edit') {
      await show(withdrawUi(f, p));
      return;
    }
    if (name === 'wd-confirm' && p.review) {
      try {
        const hash = await sendWithdrawal(f, p);
        f.withdrawn = [...(f.withdrawn ?? []), hash];
        state.destinations = [...(state.destinations ?? []), String(p.to)];
        state.pending = null;
        await setState(state);
        await show(sentUi(f, hash));
      } catch (e) {
        await show(withdrawUi(f, p, (e as Error).message));
      }
      return;
    }
  }
  if (event.type === UserInputEventType.FormSubmitEvent && event.name === 'wd-form') {
    const state = await getState();
    const p = state.pending;
    const f = p ? state.found[p.index] : undefined;
    if (!p || !f) return;
    const v = (event.value ?? {}) as { to?: string; asset?: string };
    p.to = String(v.to ?? '').trim();
    p.asset = String(v.asset ?? (f.token ? 'token' : 'eth'));
    p.review = undefined;
    let err: string | null;
    try {
      err = await buildReview(state, f, p);
    } catch (e) {
      err = `Could not prepare: ${(e as Error).message}`;
    }
    await setState(state);
    await show(err ? withdrawUi(f, p, err) : reviewUi(f, p));
    return;
  }
  const scanOne = event.type === UserInputEventType.FormSubmitEvent && event.name === 'scan-form';
  if ((event.type === UserInputEventType.ButtonClickEvent && event.name === 'scan') || scanOne) {
    let note: string;
    try {
      const only = scanOne ? (chainByKey(((event as { value?: Record<string, unknown> }).value ?? {}).scanChain) ?? DEFAULT_CHAIN).key : 'all';
      if (scanOne) {
        const st = await getState();
        st.scanChain = only; // keep the dropdown on this network after the screen refreshes
        await setState(st);
      }
      const r = await scan(only);
      note = scanNote(r);
    } catch (e) {
      note = `Scan failed: ${(e as Error).message}`;
    }
    await snap.request({ method: 'snap_updateInterface', params: { id, ui: homeUi(keys.meta, await getState(), note) } });
    return;
  }
  if (event.type === UserInputEventType.FormSubmitEvent && (event.name === 'lookup-form' || event.name === 'reg-form')) {
    const v = (event.value ?? {}) as Record<string, unknown>;
    let regNote: string | undefined;
    if (event.name === 'lookup-form') {
      const chainKey = (registryChainByKey(v.lookupChain) ?? DEFAULT_CHAIN).key;
      try {
        const r = await lookupRegistry(v.q, chainKey);
        const st = await getState();
        st.lookupChain = chainKey;
        st.lookup = r;
        await setState(st);
      } catch (e) {
        const st = await getState();
        st.lookupChain = chainKey;
        st.lookup = null;
        await setState(st);
        regNote = `Lookup failed: ${safeMessage(e)}`;
      }
    } else {
      const chainKey = (registryChainByKey(v.regChain) ?? DEFAULT_CHAIN).key;
      try {
        const r = await checkOwnRegistration(chainKey);
        const st = await getState();
        st.regChain = chainKey;
        st.regCheck = r;
        await setState(st);
      } catch (e) {
        if (e instanceof LockedError) throw e;
        const st = await getState();
        st.regChain = chainKey;
        st.regCheck = null;
        await setState(st);
        regNote = `Check failed: ${safeMessage(e)}`;
      }
    }
    await showSafe(id, homeUi(keys.meta, await getState(), undefined, regNote));
    return;
  }
  if (event.type === UserInputEventType.FormSubmitEvent && event.name === 'link-form') {
    const v = (event.value ?? {}) as { amount?: string; note?: string; chain?: string };
    const amount = String(v.amount ?? '').trim();
    const state = await getState();
    const chain = (chainByKey(v.chain) ?? DEFAULT_CHAIN).key;
    let note: string | undefined;
    if (amount && !/^\d{1,6}(\.\d{1,18})?$/u.test(amount)) {
      note = 'Amount must be a number like 0.05';
    } else {
      state.linkChain = chain;
      state.link = payLink(keys.meta, { amount: amount || undefined, note: String(v.note ?? '').trim() || undefined, chain });
      await setState(state);
    }
    await snap.request({ method: 'snap_updateInterface', params: { id, ui: homeUi(keys.meta, state, note) } });
  }
};

export const onInstall: OnInstallHandler = async () => {
  await snap.request({
    method: 'snap_dialog',
    params: {
      type: 'alert',
      content: (
        <Box>
          <Heading>Receive privately is ready</Heading>
          <Text>Open it from the Snaps menu to copy your private receive address or a pay link.</Text>
          <Text>{HONESTY}</Text>
          <Text>{`Your keys come from one signature of your MetaMask account plus a PIN you choose (at least ${MIN_PIN} characters). Write the PIN down: without it, payments received here cannot be opened. Withdrawals are signed inside this snap after you review them.`}</Text>
        </Box>
      ),
    },
  });
};

/** Dapps can ask for the public receive address or a pay link, only after the user agrees. They never see found payments or keys. */
export const onRpcRequest: OnRpcRequestHandler = async ({ origin, request }) => {
  switch (request.method) {
    case 'getMetaAddress':
    case 'getPayLink': {
      const ok = await snap.request({
        method: 'snap_dialog',
        params: {
          type: 'confirmation',
          content: (
            <Box>
              <Heading>Share your private receive address?</Heading>
              <Text>{origin} wants your ERC-5564 receive address. It can be used to pay you, but it does not show your balance or your main wallet.</Text>
            </Box>
          ),
        },
      });
      if (!ok) throw new UserRejectedRequestError();
      const keys = await getKeys();
      if (request.method === 'getMetaAddress') {
        const out: Json = { schemeId: 1, metaAddress: metaUri(keys.meta) };
        return out;
      }
      const p = (request.params ?? {}) as { amount?: string; note?: string; chain?: string };
      const amount = p.amount && /^\d{1,6}(\.\d{1,18})?$/u.test(String(p.amount)) ? String(p.amount) : undefined;
      const note = p.note ? String(p.note).slice(0, 140) : undefined;
      const chain = chainByKey(p.chain)?.key; // unknown or missing -> Ethereum link, as on eph.money /r
      const out: Json = { schemeId: 1, metaAddress: metaUri(keys.meta), link: payLink(keys.meta, { amount, note, chain }) };
      return out;
    }
    case 'getRegisterKeysTx': {
      const p = (request.params ?? {}) as Record<string, unknown>;
      const c = registryChainByKey(p.chain ?? 'eth');
      if (!c) throw new Error('Unknown network. Use eth, base, arb, rh or sepolia.');
      const ok = await snap.request({
        method: 'snap_dialog',
        params: {
          type: 'confirmation',
          content: (
            <Box>
              <Heading>Publish your receive address?</Heading>
              <Text>{`${origin} wants to register your private receive address (scheme 1) in the ERC-6538 registry on ${c.name}.`}</Text>
              <Text>After that, anyone can look up your private receive address from the account that sends this transaction, or its ENS name, and pay you on a fresh one-time address.</Text>
              <Banner title="Public on-chain" severity="warning">
                <Text>Registering shows publicly that the sending account uses stealth receiving. Payments to you stay unlinked from it. Do not register from an account you want to keep separate.</Text>
              </Banner>
              <Text>{`This snap only prepares registerKeys(1, address) for the registry ${REGISTRY}. The site asks MetaMask to send it, and you review and approve it there, including the gas.`}</Text>
            </Box>
          ),
        },
      });
      if (!ok) throw new UserRejectedRequestError();
      const keys = await getKeys();
      const out: Json = registerKeysRequest(keys.meta, c);
      return out;
    }
    case 'lookupMetaAddress': {
      const p = (request.params ?? {}) as Record<string, unknown>;
      const out = (await lookupRegistry(p.query, p.chain ?? 'eth')) as unknown as Json;
      return out;
    }
    case 'getPqMetaAddress':
    case 'getCommitKeysTx': {
      const commit = request.method === 'getCommitKeysTx';
      const ok = await snap.request({
        method: 'snap_dialog',
        params: {
          type: 'confirmation',
          content: (
            <Box>
              <Heading>{commit ? 'Prepare a commitKeys transaction?' : 'Share your scheme 3 receive address?'}</Heading>
              <Text>{`${origin} wants your ERC-8441 scheme 3 (post-quantum hybrid) receive address and its keccak256 commitment. It can be used to pay you, but it does not show your balance, your payments or your main wallet.`}</Text>
              {commit ? (
                <Text>{`It also gets a commitKeys(3, address) transaction for the ${SEPOLIA.name} registry sketch. Nothing is sent by this snap: the site asks MetaMask to send it from your account, and you review it there. Testnet only, the contract is unaudited.`}</Text>
              ) : null}
            </Box>
          ),
        },
      });
      if (!ok) throw new UserRejectedRequestError();
      const k = await getPqKeys();
      const out: Json = commit ? { ...publicPqInfo(k), ...commitKeysRequest(k) } : publicPqInfo(k);
      return out;
    }
    default:
      throw new MethodNotFoundError() as unknown as Error;
  }
};
