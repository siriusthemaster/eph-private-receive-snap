import type {
  OnHomePageHandler,
  OnInstallHandler,
  OnUserInputHandler,
} from '@metamask/snaps-sdk';
import { UserInputEventType, UserRejectedRequestError } from '@metamask/snaps-sdk';
import {
  Address,
  Banner,
  Box,
  Button,
  Checkbox,
  Container,
  Copyable,
  Divider,
  Dropdown,
  Field,
  Footer,
  Form,
  Heading,
  Input,
  Link,
  Option,
  Row,
  Section,
  Text,
} from '@metamask/snaps-sdk/jsx';

import { requireBlockNumber, requireHexCode, requireLogsArray } from './rpcguard';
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
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { keccak_256 } from '@noble/hashes/sha3';
import { ignoreErrors, safeMessage } from './uisafe';
import { KEY_GEN, MIN_PIN, deriveWithChecks, keysFromStored, keysV3FromSignatureAndPin, pinProblem, storedKeyMaterial, weakPinReason } from './sigkeys';
import type { Keys } from './stealth';
import {
  ERC20_DECIMALS,
  ETH_TRANSFER_GAS,
  ETH_STATE_GAS_FALLBACK,
  GLAMSTERDAM_FEE_NOTE,
  L1_FEE_FALLBACK,
  OP_GAS_ORACLE,
  TOKEN_TRANSFER_GAS_FALLBACK,
  encodeBalanceOf,
  encodeL1FeeUpperBound,
  feeCaps,
  formatUnits,
  gasFromEstimate,
  isSaneDecimals,
  isAddress,
  l1Reserve,
  planEth,
  planToken,
  safetyChecks,
  SYSTEM_ADDRESS,
  TRANSFER_TOPIC,
  destinationBlock,
  fundingChecks,
  fundingTransferFound,
  destinationLinkChecks,
  WHY_KEY_WALLET,
  WHY_SHARED_WALLET,
  parseEthTransferLog,
  parseTokenTransferLog,
  unspendableName,
} from './withdraw';
import type { Check, FundingEvidence, Linked } from './withdraw';
import { allCandidateTokens, noteDuplicate, promoteFundedToken } from './announcements';
import { CHAINS, DEFAULT_CHAIN, MIN_LOG_RANGE, PQ_CHAINS, SEPOLIA, chainById, chainByKey, chainOf, isRangeError, isRateLimit, paymentWindowBlocks, startBlock, txUrl } from './chains';
import { CLASSICAL_ONLY_NOTE, PQ_SCHEME_ID, pqKeysFromMaster, pqLogFilter, pqMasterFromSignatureAndPin, pqStealthPrivateKey, scanPq } from './pq';
import { pqWithdrawLabel, type PqReceiveLabel } from './pqlabel';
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
  choosePayScheme,
  hybridRegistrationPlan,
  metaOfCall,
  own3Status,
  ownStatus,
  parseLookupQuery,
  registerKeysRequest,
  registryChainByKey,
  resolverCall,
} from './registry';
import type { LookupResult } from './registry';
import { PQ_REGISTRY, registerPqKeysRequest } from './pq';
import { classifyRecipientCode, POISONING_WARNING } from './poisoning';
import { EIP1967_IMPL_SLOT, implFromSlot, permitCheck, permitPath, type PermitPath } from './permitcheck';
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
  /** 0.8.2: other tokens and callers named by later announcements for this address (the Announcer is permissionless). */
  altTokens?: string[];
  altTokenBalances?: Record<string, { balance?: string; decimals?: number; symbol?: string }>;
  altCallers?: string[];
  /** 3 = ERC-8441 hybrid (ML-KEM-768 + secp256k1). Missing = scheme 1. */
  scheme?: 3;
  /** scheme 3 only: the announcement, to re-derive the one-time key at withdrawal (public data, no secret). */
  pqLog?: { topics: string[]; data: string };
  /** Key generation that opens this payment. 3 = 0.5.0+ keys. Missing = 2 (keys of 0.2.1 to 0.4.x, the "old address"). */
  gen?: 2 | 3;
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
    /** Honest PQ label of this withdrawal (scheme 3 discovery + destination Account Facts). */
    pqLabel?: PqReceiveLabel;
    l1Fee?: string;
    amountText: string;
    checks: Check[];
  };
};
/** One key generation: scheme 1 keys and the 32-byte ERC-8441 scheme 3 keygen master (derived key material only). */
type KeySet = { meta: string; pSpend: string; pView: string; pqMaster?: string };
/**
 * Unlocked session (0.5.0+). Top level = key generation 3 (the current address). legacy = generation 2 keys (0.2.1 to 0.4.x), kept
 * so old payments stay scannable and withdrawable; null when the old address uses a different PIN and was not opened yet.
 * lastUsed drives the idle auto-lock. Never the PIN, never the signature.
 */
type SigKeys = { version: 3; account: string; meta: string; pSpend: string; pView: string; pqMaster: string; legacy?: KeySet | null; lastUsed?: number };
type Settings = { autoLockMin?: number; decoys?: boolean; manualBroadcast?: boolean };
type UnlockTrace = { step: 'account' | 'pin' | 'sign' | 'derive'; at: number };
type ChainScan = {
  lastBlock: number | null;
  span?: number;
  /** Oldest block this cursor has scanned. Missing in state saved before this field existed (then it is estimated, see oldestScanned). */
  oldest?: number | null;
};
/** lastBlock is the Ethereum cursor (kept in sync with scans['1'] so a 0.2.x downgrade does not rescan). scans holds one cursor per chain id. */
type State = {
  /** 3 once lastMeta is a generation 3 address. Missing = lastMeta (if any) came from 0.2.1 to 0.4.x. */
  keyGen?: 3;
  /** Scheme 1 address of the generation 2 keys of this user (the old address). Public data. */
  legacyMeta?: string | null;
  /** The old address opens with a different PIN than the current one (the user chose a new PIN at migration). */
  legacySeparatePin?: boolean;
  /** When the 0.5 migration happened and whether a new PIN was chosen. No secret. */
  migration?: { at: number; newPin: boolean } | null;
  settings?: Settings;
  /** Scheme 1 one-time addresses of other people's payments seen while scanning, per chain id: decoys for balance reads. Public data. */
  decoyPool?: Record<string, string[]>;
  sigKeys?: SigKeys | { version: number } | null; unlockNote?: string | null; unlockTrace?: UnlockTrace | null; lastMeta?: string; lastBlock: number | null; scans?: Record<string, ChainScan>; found: Found[]; link?: string; linkChain?: string; scanChain?: string; destinations?: string[]; pending?: Pending | null; lookup?: LookupResult | null; lookupChain?: string; regCheck?: RegCheck | null; regChain?: string };
/** Result of "Check my registration" (public data only). */
type RegCheck = { chainId: number; chain: string; account: string; scheme1: 'registered' | 'legacy' | 'different' | 'none' | 'invalid'; scheme3?: 'registered' | 'different' | 'none' | 'invalid'; commitment?: 'registered' | 'legacy' | 'different' | 'none'; at: number };

export class LockedError extends Error {
  constructor() {
    super('Receive Privately is locked. Open it from the Snaps menu and press Unlock.');
  }
}

export const AUTO_LOCK_DEFAULT_MIN = 15;
export const AUTO_LOCK_CHOICES = [5, 15, 60, 240] as const;
const autoLockMin = (st: State) => {
  const m = Number(st.settings?.autoLockMin);
  return (AUTO_LOCK_CHOICES as readonly number[]).includes(m) ? m : AUTO_LOCK_DEFAULT_MIN;
};
const isSession = (x: State['sigKeys']): x is SigKeys => {
  const k = x as SigKeys | null | undefined;
  return Boolean(k && k.version === 3 && k.pSpend && k.pView && k.pqMaster && k.meta);
};

/** Wipe the session keys from state (the caller saves). Payments, cursors and settings stay. */
function clearSession(st: State, note: string | null = null) {
  st.sigKeys = null;
  st.pending = null;
  st.unlockNote = note;
  st.unlockTrace = null;
}

/**
 * The unlocked session, or null when locked. Sessions from older versions (0.2.x to 0.4.x) are dropped: the next unlock migrates
 * them to key generation 3. Idle auto-lock: if the session was not used for the chosen number of minutes, it is wiped here, before
 * any key is used. Every use moves lastUsed forward.
 */
async function loadSession(): Promise<{ st: State; sk: SigKeys } | null> {
  const st = await getState();
  if (!st.sigKeys) return null;
  if (!isSession(st.sigKeys)) {
    // Older session (0.2.x to 0.4.x key format). Drop it; lastMeta, payments and cursors stay, so the next unlock can migrate.
    clearSession(st, st.sigKeys.version === 2 ? 'Version 0.5 needs one new unlock to move to the stronger PIN protection. Your payments are kept.' : null);
    await setState(st);
    return null;
  }
  const sk = st.sigKeys;
  const now = Date.now();
  const limit = autoLockMin(st) * 60_000;
  if (typeof sk.lastUsed !== 'number' || now - sk.lastUsed > limit || sk.lastUsed > now + 60_000) {
    clearSession(st, `Locked after ${autoLockMin(st)} minutes without use. Unlock again with your account and PIN.`);
    await setState(st);
    return null;
  }
  sk.lastUsed = now;
  await setState(st);
  return { st, sk };
}

/** Current (generation 3) scheme 1 keys of the unlocked session, or null when locked. */
async function loadKeys(): Promise<Keys | null> {
  const s = await loadSession();
  return s ? keysFromStored(s.sk.pSpend, s.sk.pView) : null;
}

/** All scheme 1 key sets of the session that can scan and spend: generation 3, then the old address if it is open. */
function scheme1Sets(sk: SigKeys): { gen: 2 | 3; keys: Keys }[] {
  const out: { gen: 2 | 3; keys: Keys }[] = [{ gen: 3, keys: keysFromStored(sk.pSpend, sk.pView) }];
  if (sk.legacy) out.push({ gen: 2, keys: keysFromStored(sk.legacy.pSpend, sk.legacy.pView) });
  return out;
}
function pqSets(sk: SigKeys): { gen: 2 | 3; k: SnapPqKeys }[] {
  const out: { gen: 2 | 3; k: SnapPqKeys }[] = [{ gen: 3, k: pqKeysFromMaster(sk.pqMaster) }];
  if (sk.legacy?.pqMaster) out.push({ gen: 2, k: pqKeysFromMaster(sk.legacy.pqMaster) });
  return out;
}

type PinMode = 'setup' | 'unlock' | 'new' | 'old';
const PIN_TWICE: Record<PinMode, boolean> = { setup: true, unlock: false, new: true, old: false };
const PIN_TITLE: Record<PinMode, string> = {
  setup: 'Choose your PIN',
  unlock: 'Enter your PIN',
  new: 'Choose a new PIN for your new keys',
  old: 'Enter your old PIN',
};
const PIN_BODY: Record<PinMode, string> = {
  setup: `Your PIN never appears in the message you sign. It is combined with the signature only inside this snap, so a copied signature alone cannot open your keys. Use at least ${MIN_PIN} characters that are not a word, a name or a sequence, and write the PIN down. With the same account and PIN you can restore on any device. If you lose the PIN, payments received here cannot be opened.`,
  unlock: 'Your PIN never appears in the message you sign. It is combined with the signature only inside this snap.',
  new: `This PIN opens only your new keys. Your old address keeps opening with your old PIN (press Open old address on the home page when you need it). Use at least ${MIN_PIN} characters that are not a word, a name or a sequence, and write it down.`,
  old: 'This is the PIN you used before version 0.5. It opens your old address so its payments can be scanned and withdrawn.',
};

export function pinUi(mode: PinMode, error?: string, weak?: string) {
  const twice = PIN_TWICE[mode];
  const clear = error ? '' : undefined;
  return (
    <Container>
      <Box>
        <Heading>{PIN_TITLE[mode]}</Heading>
        <Text>{PIN_BODY[mode]}</Text>
        <Form name="pin-form">
          <Field label="PIN">
            <Input name="pin" type="password" placeholder={`${MIN_PIN}+ characters`} value={clear} />
          </Field>
          {twice ? (
            <Field label="Repeat PIN">
              <Input name="pin2" type="password" placeholder="Type the same PIN again" value={clear} />
            </Field>
          ) : null}
          {weak ? (
            <Field label="Easy to guess">
              <Checkbox name="weakOk" label="I understand the risk, use this PIN anyway" />
            </Field>
          ) : null}
        </Form>
        {error ? <Banner title="Try again" severity="warning"><Text>{error}</Text></Banner> : null}
        {weak ? (
          <Banner title="This PIN is easy to guess" severity="danger">
            <Text>{`${weak} If a site ever tricks you into signing the unlock message, someone could guess this PIN and take your payments. Choose a longer PIN, or tick the box to keep it.`}</Text>
          </Banner>
        ) : null}
      </Box>
      <Footer>
        <Button name="pin-submit" type="submit" form="pin-form">Continue</Button>
      </Footer>
    </Container>
  );
}

/** PIN in a custom dialog with a masked input (0.5.0+). Validation happens in onUserInput; the dialog resolves with the PIN or null. */
async function askPin(mode: PinMode): Promise<string> {
  const id = (await snap.request({ method: 'snap_createInterface', params: { ui: pinUi(mode), context: { kind: 'pin', mode } } })) as string;
  const v = await snap.request({ method: 'snap_dialog', params: { id } } as any);
  if (typeof v !== 'string') throw new UserRejectedRequestError();
  return v;
}

/**
 * Check the submitted PIN form of dialog `id`: show the problem in the dialog, or resolve the dialog with the PIN. Only the form
 * submit event is handled (the footer button sends a click and a submit; Enter in a field sends only the submit).
 */
async function submitPin(id: string, mode: PinMode, value: unknown) {
  const v = (value ?? {}) as { pin?: unknown; pin2?: unknown; weakOk?: unknown };
  const pin = typeof v.pin === 'string' ? v.pin : '';
  const update = (ui: JSX.Element) => snap.request({ method: 'snap_updateInterface', params: { id, ui } });
  const problem = pinProblem(pin);
  if (problem) return update(pinUi(mode, problem));
  if (PIN_TWICE[mode]) {
    if (v.pin2 !== pin) return update(pinUi(mode, 'The two PINs did not match.'));
    const weak = weakPinReason(pin);
    if (weak && v.weakOk !== true) return update(pinUi(mode, undefined, weak));
  }
  return snap.request({ method: 'snap_resolveInterface', params: { id, value: pin } });
}

export function migrationUi() {
  return (
    <Container>
      <Box>
        <Heading>Stronger PIN protection</Heading>
        <Text>Version 0.5 checks your PIN with a much slower function (scrypt with N = 2^18 instead of 2^14). If a site ever tricks you into signing the unlock message, each PIN guess now costs about 16 times more work and memory.</Text>
        <Text>Your keys change, so you get a new private receive address. Your old address keeps working: this snap still scans it, and you can withdraw its payments as before. Share the new address from now on and register it again in the registry.</Text>
        <Banner title="Choose a new PIN (recommended)" severity="warning">
          <Text>A new PIN is the recommended choice. If you keep your PIN, a copied signature plus your old address still lets someone test PINs at the old speed, and that also opens the new keys. Keep my PIN stays available if you want it. Withdraw old payments soon either way.</Text>
        </Banner>
      </Box>
      <Footer>
        <Button name="mig-new">Choose a new PIN (recommended)</Button>
        <Button name="mig-keep">Keep my PIN</Button>
      </Footer>
    </Container>
  );
}

async function askMigration(): Promise<'keep' | 'new'> {
  const id = (await snap.request({ method: 'snap_createInterface', params: { ui: migrationUi(), context: { kind: 'mig' } } })) as string;
  const v = await snap.request({ method: 'snap_dialog', params: { id } } as any);
  if (v !== 'keep' && v !== 'new') throw new UserRejectedRequestError();
  return v;
}

async function confirmDifferentKeys() {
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
}

const hex = (b: Uint8Array) => `0x${bytesToHex(b)}`;

async function accountAndSigner() {
  const accounts = (await ethereum.request({ method: 'eth_requestAccounts' })) as string[];
  const account = accounts?.[0];
  if (!account || !isAddress(account)) throw new Error('No account was shared with the snap.');
  const sign = async (m: string) =>
    (await ethereum.request({ method: 'personal_sign', params: [`0x${bytesToHex(utf8ToBytes(m))}`, account] })) as string;
  return { account, sign };
}

/**
 * Unlock: the user picks an account and types the PIN (masked, twice for new keys), MetaMask asks for the same fixed message
 * twice (determinism check), and the snap combines the signature with the PIN locally. No snap_getEntropy.
 * Key generation 3 (strong scrypt) is the current address. Generation 2 (the 0.2.1 to 0.4.x keys) comes from the same signature
 * and PIN and is kept as the old address, so earlier payments stay reachable. State from 0.4.x is migrated here, once.
 * Progress is written to state (step only, no secrets) instead of updating the popup: the popup can be closed by MetaMask at any point.
 */
async function unlock() {
  await markUnlock('account', null);
  const { account, sign } = await accountAndSigner();
  const before = await getState();
  const fresh = !before.lastMeta;
  await markUnlock('pin');
  const pin = await askPin(fresh ? 'setup' : 'unlock');
  await markUnlock('sign');
  const { keys: legacy, signature } = await deriveWithChecks(sign, account, pin);
  await markUnlock('derive');
  // Generation 2 scheme 3 master: same signature and PIN through the legacy scheme 3 domain. The signature is not stored.
  const legacySet: KeySet = { meta: legacy.meta, ...storedKeyMaterial(legacy), pqMaster: hex(pqMasterFromSignatureAndPin(signature, pin)) };
  let cur = keysV3FromSignatureAndPin(signature, pin);
  const st = await getState();
  let keepLegacy = true;
  const resetPayments = () => {
    st.found = [];
    st.lastBlock = null;
    st.scans = {};
    st.link = undefined;
    st.pending = null;
    st.regCheck = null;
  };
  if (st.lastMeta && st.keyGen !== KEY_GEN) {
    // First unlock after an update from 0.2.1 to 0.4.x: lastMeta is a generation 2 address.
    if (st.lastMeta === legacy.meta) {
      const choice = await askMigration();
      let newPin = false;
      if (choice === 'new') {
        const pin2 = await askPin('new');
        if (pin2 !== pin) {
          cur.pqMaster.fill(0);
          cur = keysV3FromSignatureAndPin(signature, pin2);
          newPin = true;
        }
      }
      st.migration = { at: Date.now(), newPin };
      st.legacySeparatePin = newPin;
    } else {
      await confirmDifferentKeys();
      resetPayments();
      st.migration = null;
      st.legacySeparatePin = false;
    }
    st.legacyMeta = legacy.meta;
  } else if (st.lastMeta) {
    if (st.lastMeta !== cur.keys.meta) {
      if (st.legacySeparatePin && st.legacyMeta === legacy.meta) {
        throw new Error('This is your old PIN. It opens only your old address. Unlock with your new PIN, then press Open old address.');
      }
      await confirmDifferentKeys();
      resetPayments();
      st.migration = null;
      st.legacySeparatePin = false;
      st.legacyMeta = legacy.meta;
    } else if (st.legacySeparatePin) {
      keepLegacy = false; // the old address needs the old PIN (Open old address)
    } else {
      st.legacyMeta = legacy.meta;
    }
  } else {
    st.legacyMeta = legacy.meta;
    st.legacySeparatePin = false;
  }
  st.sigKeys = { version: 3, account, meta: cur.keys.meta, ...storedKeyMaterial(cur.keys), pqMaster: hex(cur.pqMaster), legacy: keepLegacy ? legacySet : null, lastUsed: Date.now() };
  cur.pqMaster.fill(0);
  st.keyGen = KEY_GEN;
  st.unlockNote = null;
  st.unlockTrace = null;
  st.lastMeta = cur.keys.meta;
  await setState(st);
  return cur.keys;
}

/** Open the old address when it uses a different PIN than the current keys (chosen at migration). Same account, two signatures. */
async function unlockLegacy() {
  const sess = await loadSession();
  if (!sess) throw new LockedError();
  if (!sess.st.legacyMeta) throw new Error('There is no old address on this device.');
  const { account, sign } = await accountAndSigner();
  if (account.toLowerCase() !== sess.sk.account.toLowerCase()) throw new Error('Pick the same account as for your current keys.');
  const pin = await askPin('old');
  const { keys: legacy, signature } = await deriveWithChecks(sign, account, pin);
  const st = await getState();
  if (!isSession(st.sigKeys)) throw new LockedError();
  if (legacy.meta !== st.legacyMeta) throw new Error('This PIN does not open your old address. Nothing was changed.');
  st.sigKeys.legacy = { meta: legacy.meta, ...storedKeyMaterial(legacy), pqMaster: hex(pqMasterFromSignatureAndPin(signature, pin)) };
  await setState(st);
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


async function lock() {
  const st = await getState();
  clearSession(st);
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
      const head = requireBlockNumber(await rpc('eth_blockNumber'));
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
  const sess = await loadSession();
  if (!sess) throw new LockedError();
  const { st, sk } = sess;
  const account = sk.account;
  const c = registryChainByKey(chainKey) ?? DEFAULT_CHAIN;
  await useChain(c);
  await requireRegistry(c);
  const entry = decodeScheme1(await ethCall(metaOfCall(account, 1)));
  let scheme1: RegCheck['scheme1'] = ownStatus(entry, sk.meta);
  if (scheme1 === 'different' && st.legacyMeta && ownStatus(entry, st.legacyMeta) === 'registered') scheme1 = 'legacy';
  const r: RegCheck = { chainId: c.id, chain: c.name, account, scheme1, at: Date.now() };
  // 0.8.0: the full scheme 3 address is read on every network, so one check shows both schemes. A node that cannot answer leaves it unknown.
  const e3 = await bestEffort(async () => decodeScheme3Full(await ethCall(metaOfCall(account, 3))), null);
  if (e3) r.scheme3 = own3Status(e3, pqKeysFromMaster(sk.pqMaster).metaUri);
  if (c.id === SEPOLIA.id) {
    const mine = pqKeysFromMaster(sk.pqMaster).commitment.toLowerCase();
    const old = sk.legacy?.pqMaster ? pqKeysFromMaster(sk.legacy.pqMaster).commitment.toLowerCase() : null;
    const v = await bestEffort(async () => decodeCommitment(await ethCall(commitmentOfCall(PQ_REGISTRY, account))), null);
    r.commitment = !v ? 'none' : v.toLowerCase() === mine ? 'registered' : v.toLowerCase() === old ? 'legacy' : 'different';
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

export type ChainScanResult = {
  chain: string;
  checked: number;
  upToBlock: number | null;
  head: number | null;
  done: boolean;
  error?: string;
  /** Oldest block scanned on this network so far (all scans, including Scan further back). */
  oldest?: number | null;
  /** Oldest block worth scanning on this network (0, or the chain's first Announcement block). */
  floor?: number;
  /** True when blocks older than `oldest` were scanned by a Scan further back press. */
  back?: boolean;
  /** Scan further back reached the network's floor. */
  caughtUp?: boolean;
};

/** Scan one chain from its own cursor. Progress is saved after every page, so a rate limit or a closed popup resumes where it stopped. */
export const DECOY_POOL_MAX = 64;
export const DECOYS_PER_READ = 3;

async function scanChain(sets: { gen: 2 | 3; keys: Keys }[], c: ChainCfg): Promise<ChainScanResult> {
  await useChain(c);
  const head = requireBlockNumber(await rpc('eth_blockNumber'));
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
      logs = requireLogsArray(
        await rpc('eth_getLogs', [
          { address: ANNOUNCER, topics: [ANNOUNCEMENT_TOPIC, SCHEME_TOPIC], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` },
        ]),
      );
    } catch (e) {
      if (isRangeError(e) && span > MIN_LOG_RANGE) {
        span = Math.max(MIN_LOG_RANGE, Math.floor(span / 2));
        cur.span = span;
        continue;
      }
      error = isRateLimit(e) ? `${c.name} RPC is rate limiting. Progress is kept, press Scan again in a minute.` : `${c.name}: ${safeMessage(e)}`;
      break;
    }
    for (const log of logs) {
      const a = decodeAnnouncementLog(log);
      if (!a) continue;
      checked += 1;
      let hit = false;
      for (const set of sets) {
        const mine = checkAnnouncement(set.keys, a.ephemeralPublicKey, a.viewTag, a.stealthAddress);
        if (!mine) continue;
        hit = true;
        const known = state.found.find((f) => sameFound(f, c.id, mine));
        if (known) noteDuplicate(known, a.token, a.caller);
        else state.found.push({ chainId: c.id, gen: set.gen, stealthAddress: mine, ephemeralPublicKey: a.ephemeralPublicKey, token: a.token, blockNumber: a.blockNumber, txHash: a.txHash, caller: a.caller });
        break;
      }
      if (!hit) addDecoy(state, c.id, a.stealthAddress);
    }
    cur.lastBlock = to;
    if (c.id === 1) state.lastBlock = to;
    if (cur.oldest == null) cur.oldest = from; // first page that was read: nothing older has been checked
    from = to + 1;
    chunks += 1;
    await setState(state);
    if (c.pauseMs && from <= head && chunks < MAX_CHUNKS_PER_SCAN) await new Promise((r) => setTimeout(r, c.pauseMs));
  }
  await refreshMany(state, c, state.found.filter((f) => chainOf(f).id === c.id));
  await setState(state);
  return { chain: c.name, checked, upToBlock: cur.lastBlock, head, done: (cur.lastBlock ?? -1) >= head, error, oldest: oldestScanned(cur, c), floor: scanFloor(c) };
}

/** Scan new ERC-5564 announcements on the chosen chains (default all four), keep the ones that are ours, refresh balances. */
export async function scan(only?: string) {
  const sess = await loadSession();
  if (!sess) throw new LockedError();
  const sets = scheme1Sets(sess.sk);
  const one = only && only !== 'all' ? chainByKey(only) : undefined;
  const targets = one ? [one] : [...CHAINS];
  const results: ChainScanResult[] = [];
  for (const c of targets) {
    try {
      results.push(await scanChain(sets, c));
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
async function scanPqChain(sets: { gen: 2 | 3; k: SnapPqKeys }[], c: ChainCfg): Promise<ChainScanResult> {
  await useChain(c);
  const head = requireBlockNumber(await rpc('eth_blockNumber'));
  const state = await getState();
  state.scans = state.scans ?? {};
  const key = `pq:${c.id}`;
  const cur = (state.scans[key] = state.scans[key] ?? { lastBlock: null }) as ChainScan;
  let from = cur.lastBlock === null ? startBlock(c, head) : cur.lastBlock + 1;
  let span = Math.max(MIN_LOG_RANGE, Math.min(cur.span ?? c.logRange, c.logRange));
  let chunks = 0;
  let checked = 0;
  let added = 0;
  let updated = 0;
  let error: string | undefined;
  while (from <= head && chunks < MAX_CHUNKS_PER_SCAN) {
    const to = Math.min(head, from + span - 1);
    let logs: RawLog[];
    try {
      logs = requireLogsArray(await rpc('eth_getLogs', [pqLogFilter(from, to)]));
    } catch (e) {
      if (isRangeError(e) && span > MIN_LOG_RANGE) {
        span = Math.max(MIN_LOG_RANGE, Math.floor(span / 2));
        cur.span = span;
        continue;
      }
      error = isRateLimit(e) ? `${c.name} RPC is rate limiting. Progress is kept, press Scan again in a minute.` : `${c.name}: ${safeMessage(e)}`;
      break;
    }
    for (const [i, set] of sets.entries()) {
      const r = scanPq(set.k, logs);
      if (i === 0) checked += r.checked;
      for (const m of r.found) {
        const known = state.found.find((f) => sameFound(f, c.id, m.stealthAddress));
        if (known) {
          if (noteDuplicate(known, m.token, m.caller)) updated += 1;
          continue;
        }
        added += 1;
        state.found.push({ chainId: c.id, gen: set.gen, scheme: PQ_SCHEME_ID, stealthAddress: m.stealthAddress, ephemeralPublicKey: '', token: m.token, blockNumber: m.blockNumber, txHash: m.txHash, caller: m.caller, pqLog: m.pqLog });
      }
    }
    cur.lastBlock = to;
    if (cur.oldest == null) cur.oldest = from;
    from = to + 1;
    chunks += 1;
    await setState(state);
  }
  // 0.8.0: the hybrid Scan runs scheme 1 first, which already refreshed the balances on this network. Read them again only when
  // scheme 3 found something new, so one press does not double the balance reads (and the decoy reads).
  if (added > 0 || updated > 0) await refreshMany(state, c, state.found.filter((f) => chainOf(f).id === c.id));
  await setState(state);
  return { chain: `${c.name} (scheme 3)`, checked, upToBlock: cur.lastBlock, head, done: (cur.lastBlock ?? -1) >= head, error, oldest: oldestScanned(cur, c), floor: scanFloor(c) };
}

export async function scanPqAll(chains: readonly ChainCfg[] = PQ_CHAINS) {
  const sess = await loadSession();
  if (!sess) throw new LockedError();
  const k = pqSets(sess.sk);
  const results: ChainScanResult[] = [];
  for (const c of chains) {
    try {
      results.push(await scanPqChain(k, c));
    } catch (e) {
      results.push({ chain: `${c.name} (scheme 3)`, checked: 0, upToBlock: null, head: null, done: false, error: e instanceof ChainUnavailableError ? e.message : `${c.name}: ${safeMessage(e)}` });
    }
  }
  const state = await getState();
  return { checked: results.reduce((n, r) => n + r.checked, 0), found: state.found.length, results, done: results.every((r) => r.done) };
}

/**
 * 0.8.0: one scan for both schemes. Scheme 1 on the chosen network (or all four), then scheme 3 on the same network (or all five
 * including Sepolia). Same cursors, paging and resume rules as before; only the button changed.
 */
export async function scanHybrid(only?: string) {
  const one = only && only !== 'all' ? chainByKey(only) : undefined;
  const r1 = await scan(only);
  const r3 = await scanPqAll(one ? [one] : undefined);
  return { checked: r1.checked + r3.checked, found: r3.found, results: [...r1.results, ...r3.results], done: r1.done && r3.done };
}

/** Oldest block that can hold an Announcement on this network. */
export function scanFloor(c: ChainCfg) {
  return c.fromBlock ?? 0;
}

/**
 * Oldest block scanned so far for a cursor. State saved by an older version has no `oldest`: the first scan of such a cursor
 * started at most one lookback window before the block it reached, so that estimate is used (it can only be too recent when the
 * first scan stopped early, and then Scan further back re-reads blocks that were already scanned, which is harmless).
 */
export function oldestScanned(cur: ChainScan, c: ChainCfg): number | null {
  if (cur.oldest != null) return cur.oldest;
  if (cur.lastBlock == null) return null;
  const window = c.lookback > 0 ? c.lookback : 0;
  return Math.max(scanFloor(c), cur.lastBlock - window);
}

const fmtBlock = (n: number) => n.toLocaleString('en-US');

export function scanNote(r: { results: ChainScanResult[] }) {
  return r.results
    .map((x) => {
      if (x.error) return x.error;
      const range = x.oldest != null && x.upToBlock != null ? ` in blocks ${fmtBlock(x.oldest)} to ${fmtBlock(x.upToBlock)}` : '';
      const older =
        x.oldest != null && x.floor != null && x.oldest > x.floor
          ? ` Older blocks were not checked: press Scan further back${x.back ? ' again' : ''} to look for older payments.`
          : x.back && x.caughtUp
            ? ' The oldest blocks of this network are now checked.'
            : '';
      const more = !x.back && !x.done ? ' More blocks left, press Scan again.' : '';
      return `${x.chain}: checked ${x.checked} announcements${range}${x.back ? '' : ` up to block ${x.upToBlock}`}.${more}${older}`;
    })
    .join(' ');
}

/** Blocks covered by one Scan further back press on this network. */
function backWindow(c: ChainCfg) {
  return c.lookback > 0 ? c.lookback : Math.max(MIN_LOG_RANGE, c.logRange) * MAX_CHUNKS_PER_SCAN;
}

/**
 * Scan the blocks just below the oldest block scanned so far (scheme 1 and scheme 3 cursors), down to the network's floor.
 * Pages go from the top down and `oldest` moves down after every page, so an interrupted press leaves no gap.
 */
async function scanBackCursor(
  state: State,
  cur: ChainScan,
  c: ChainCfg,
  label: string,
  filter: (from: number, to: number) => unknown,
  onLogs: (logs: any[]) => number,
): Promise<ChainScanResult> {
  const floor = scanFloor(c);
  let oldest = oldestScanned(cur, c);
  if (oldest == null) {
    // Nothing scanned yet on this network: a normal scan covers the first window.
    return { chain: label, checked: 0, upToBlock: cur.lastBlock, head: null, done: false, oldest: null, floor, back: true, error: `${label}: nothing scanned yet, press Scan first.` };
  }
  let span = Math.max(MIN_LOG_RANGE, Math.min(cur.span ?? c.logRange, c.logRange));
  let chunks = 0;
  let checked = 0;
  let error: string | undefined;
  // One press covers at most one lookback window (Ethereum: 50,000 blocks), however many pages that takes.
  const limit = Math.max(floor, oldest - backWindow(c));
  while (oldest > limit && chunks < MAX_CHUNKS_PER_SCAN) {
    const to = oldest - 1;
    const from = Math.max(limit, oldest - span);
    let logs: any[];
    try {
      logs = requireLogsArray(await rpc('eth_getLogs', [filter(from, to)]));
    } catch (e) {
      if (isRangeError(e) && span > MIN_LOG_RANGE) {
        span = Math.max(MIN_LOG_RANGE, Math.floor(span / 2));
        cur.span = span;
        continue;
      }
      error = isRateLimit(e) ? `${c.name} RPC is rate limiting. Progress is kept, press Scan further back again in a minute.` : `${c.name}: ${safeMessage(e)}`;
      break;
    }
    checked += onLogs(logs);
    oldest = from;
    cur.oldest = from;
    chunks += 1;
    await setState(state);
    if (c.pauseMs && oldest > limit && chunks < MAX_CHUNKS_PER_SCAN) await new Promise((r) => setTimeout(r, c.pauseMs));
  }
  return { chain: label, checked, upToBlock: cur.lastBlock, head: null, done: (cur.lastBlock ?? -1) >= 0, oldest, floor, back: true, error, caughtUp: oldest <= floor };
}

const scheme1Filter = (from: number, to: number) => ({
  address: ANNOUNCER,
  topics: [ANNOUNCEMENT_TOPIC, SCHEME_TOPIC],
  fromBlock: `0x${from.toString(16)}`,
  toBlock: `0x${to.toString(16)}`,
});

/** Scan further back on the chosen networks (default all), for scheme 1 and scheme 3 announcements. */
export async function scanFurtherBack(only?: string) {
  const sess = await loadSession();
  if (!sess) throw new LockedError();
  const sets = scheme1Sets(sess.sk);
  const pq = pqSets(sess.sk);
  const one = only && only !== 'all' ? chainByKey(only) : undefined;
  const targets = one ? [one] : [...CHAINS];
  const results: ChainScanResult[] = [];
  for (const c of targets) {
    try {
      await useChain(c);
      let state = await getState();
      const cur = scanCursor(state, c);
      results.push(
        await scanBackCursor(state, cur, c, c.name, scheme1Filter, (logs) => {
          let n = 0;
          for (const log of logs) {
            const a = decodeAnnouncementLog(log);
            if (!a) continue;
            n += 1;
            for (const set of sets) {
              const mine = checkAnnouncement(set.keys, a.ephemeralPublicKey, a.viewTag, a.stealthAddress);
              if (!mine) continue;
              const known = state.found.find((f) => sameFound(f, c.id, mine));
              if (known) noteDuplicate(known, a.token, a.caller);
              else state.found.push({ chainId: c.id, gen: set.gen, stealthAddress: mine, ephemeralPublicKey: a.ephemeralPublicKey, token: a.token, blockNumber: a.blockNumber, txHash: a.txHash, caller: a.caller });
              break;
            }
          }
          return n;
        }),
      );
      if (PQ_CHAINS.some((p) => p.id === c.id)) {
        state = await getState();
        state.scans = state.scans ?? {};
        const pcur = state.scans[`pq:${c.id}`] as ChainScan | undefined;
        // Scheme 3 on this network was never scanned: nothing to extend backwards, and no note about it.
        if (pcur && oldestScanned(pcur, c) != null) results.push(
          await scanBackCursor(state, pcur, c, `${c.name} (scheme 3)`, (from, to) => pqLogFilter(from, to), (logs) => {
            let n = 0;
            for (const [i, set] of pq.entries()) {
              const r = scanPq(set.k, logs);
              if (i === 0) n += r.checked;
              for (const m of r.found) {
                const known = state.found.find((f) => sameFound(f, c.id, m.stealthAddress));
                if (known) {
                  noteDuplicate(known, m.token, m.caller);
                  continue;
                }
                state.found.push({ chainId: c.id, gen: set.gen, scheme: PQ_SCHEME_ID, stealthAddress: m.stealthAddress, ephemeralPublicKey: '', token: m.token, blockNumber: m.blockNumber, txHash: m.txHash, caller: m.caller, pqLog: m.pqLog });
              }
            }
            return n;
          }),
        );
      }
      state = await getState();
      await refreshMany(state, c, state.found.filter((f) => chainOf(f).id === c.id));
      await setState(state);
    } catch (e) {
      if (e instanceof LockedError) throw e;
      results.push({ chain: c.name, checked: 0, upToBlock: null, head: null, done: false, error: e instanceof ChainUnavailableError ? e.message : `${c.name}: ${safeMessage(e)}` });
    }
  }
  return { checked: results.reduce((n, r) => n + r.checked, 0), results };
}

/** Remember another person's one-time address (public, from an Announcement) as a decoy for later balance reads. */
function addDecoy(state: State, chainId: number, addr: string) {
  if (!state.settings?.decoys || !isAddress(addr)) return;
  const pool = (state.decoyPool = state.decoyPool ?? {});
  const k = String(chainId);
  const list = pool[k] ?? [];
  if (list.some((x) => x.toLowerCase() === addr.toLowerCase())) return;
  list.push(addr);
  pool[k] = list.slice(-DECOY_POOL_MAX);
}

/** Uniform random index below n from WebCrypto (no secret depends on it, it only hides which reads are ours). */
function randomBelow(n: number) {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return (b[0] as number) % n;
}

/** Up to `count` decoy addresses for chain c, none of them ours. */
export function pickDecoys(pool: string[] | undefined, own: string[], count: number): string[] {
  const mine = new Set(own.map((a) => a.toLowerCase()));
  const left = (pool ?? []).filter((a) => !mine.has(a.toLowerCase()));
  const out: string[] = [];
  while (out.length < count && left.length) out.push(left.splice(randomBelow(left.length), 1)[0] as string);
  return out;
}

/**
 * Refresh balances of our payments on chain c (the caller has switched to it). With decoy reads on (Settings), the same
 * eth_getBalance call is also made for other people's one-time addresses, in random order, so the RPC cannot tell from the
 * balance reads alone which addresses are ours. Decoy results are thrown away.
 */
async function refreshMany(state: State, c: ChainCfg, list: Found[]) {
  if (!state.settings?.decoys || list.length === 0) {
    for (const f of list) await refreshBalances(f);
    return;
  }
  const decoys = pickDecoys(state.decoyPool?.[String(c.id)], state.found.map((f) => f.stealthAddress), DECOYS_PER_READ * list.length);
  const jobs: (Found | string)[] = [...list, ...decoys];
  for (let i = jobs.length - 1; i > 0; i--) {
    const j = randomBelow(i + 1);
    [jobs[i], jobs[j]] = [jobs[j] as Found | string, jobs[i] as Found | string];
  }
  for (const job of jobs) {
    if (typeof job === 'string') await bestEffort(() => rpc('eth_getBalance', [job, 'latest']), null);
    else await refreshBalances(job);
  }
}

/** Balances of one found address. The caller must have switched to the payment's chain (useChain). */
async function refreshBalances(f: Found) {
  const c = chainOf(f);
  f.balanceWei = await bestEffort(async () => BigInt(await rpc('eth_getBalance', [f.stealthAddress, 'latest'])).toString(), f.balanceWei);
  // 0.8.3 (C-036): prefer a candidate token with a real Transfer log into the one-time address over a lying balanceOf.
  const win = paymentWindowBlocks(c);
  const loWin = Math.max(0, f.blockNumber - win);
  const hiWin = f.blockNumber + win;
  const promoted = await promoteFundedToken(
    f,
    async (tk) => bestEffort(async () => BigInt(await rpc('eth_call', [{ to: tk, data: encodeBalanceOf(f.stealthAddress) }, 'latest'])), null as bigint | null),
    async (tk) => bestEffort(async () => {
      const logs = await logsPaged(c, { address: tk, topics: [TRANSFER_TOPIC, null, topicOf(f.stealthAddress.toLowerCase())] }, loWin, hiWin);
      return logs.length > 0;
    }, null as boolean | null),
  );
  if (promoted) {
    delete f.tokenBalance;
    delete f.tokenDecimals;
    delete f.tokenSymbol;
  }
  if (f.token) {
    const token = f.token;
    f.tokenBalance = await bestEffort(async () => BigInt(await rpc('eth_call', [{ to: token, data: encodeBalanceOf(f.stealthAddress) }, 'latest'])).toString(), f.tokenBalance);
    const known = c.knownTokens[token.toLowerCase()];
    if (known) {
      f.tokenDecimals = known.decimals;
      f.tokenSymbol = known.symbol;
    } else if (f.tokenDecimals === undefined || !isSaneDecimals(f.tokenDecimals)) {
      // Stored values are re-checked too, so an entry saved by an older version with a hostile decimals() heals on the next scan.
      if (f.tokenDecimals !== undefined) delete f.tokenDecimals;
      const decimals = await bestEffort(async () => Number(BigInt(await rpc('eth_call', [{ to: token, data: `0x${ERC20_DECIMALS}` }, 'latest']))), undefined as number | undefined);
      if (isSaneDecimals(decimals)) {
        f.tokenDecimals = decimals;
        f.tokenSymbol = 'tokens';
      } else if (decimals !== undefined) {
        f.tokenSymbol = 'unknown token';
      }
    }
  }
  if (f.altTokens && f.altTokens.length > 0) {
    const map: Record<string, { balance?: string; decimals?: number; symbol?: string }> = { ...(f.altTokenBalances ?? {}) };
    for (const alt of f.altTokens) {
      const k = alt.toLowerCase();
      const prev = map[k] ?? {};
      const bal = await bestEffort(async () => BigInt(await rpc('eth_call', [{ to: alt, data: encodeBalanceOf(f.stealthAddress) }, 'latest'])).toString(), prev.balance);
      const known = c.knownTokens[k];
      let decimals = known ? known.decimals : prev.decimals;
      let symbol = known ? known.symbol : prev.symbol;
      if (!known && (decimals === undefined || !isSaneDecimals(decimals))) {
        const d = await bestEffort(async () => Number(BigInt(await rpc('eth_call', [{ to: alt, data: `0x${ERC20_DECIMALS}` }, 'latest']))), undefined as number | undefined);
        if (isSaneDecimals(d)) { decimals = d; symbol = 'tokens'; }
        else if (d !== undefined) { symbol = 'unknown token'; }
      }
      map[k] = { balance: bal, decimals, symbol };
    }
    f.altTokenBalances = map;
  }
}

/** Token amount for the withdraw review. An unknown or hostile decimals() shows raw base units, never a wrong decimal point. */
function tokenAmountText(bal: bigint, meta: { decimals?: number; symbol?: string }) {
  if (meta.decimals !== undefined && !isSaneDecimals(meta.decimals)) return `${bal} raw units (unknown token)`;
  return `${formatUnits(bal, meta.decimals ?? 18)} ${meta.symbol ?? 'tokens'}`;
}

const netLabel = (f: Found) => `${chainOf(f).name}${f.scheme === PQ_SCHEME_ID ? ' (scheme 3)' : ''}${(f.gen ?? 2) === 2 ? ', old address' : ''}`;

/** Base units of a stored balance, or null when the stored value is not an integer string. */
function storedUnits(v: string | undefined) {
  try {
    return BigInt(v ?? '0');
  } catch {
    return null;
  }
}

function rowLabel(f: Found) {
  const eth = formatEth(f.balanceWei ?? '0');
  if (!f.token) return eth;
  // One broken entry (a token with a hostile decimals(), or a corrupt stored balance) must not break the whole home page.
  try {
    const bal = storedUnits(f.tokenBalance);
    if (bal === null) return `unreadable token balance + ${eth}`;
    if (f.tokenDecimals !== undefined && !isSaneDecimals(f.tokenDecimals)) return `${bal} raw units (unknown token) + ${eth}`;
    const extra = f.altTokens && f.altTokens.length > 0 ? ` (+${f.altTokens.length} other announced token${f.altTokens.length > 1 ? 's' : ''})` : '';
    return `${formatUnits(bal, f.tokenDecimals ?? 18)} ${f.tokenSymbol ?? 'tokens'}${extra} + ${eth}`;
  } catch {
    return `unreadable token + ${eth}`;
  }
}

function withdrawUi(f: Found, p: Pending, msg?: string) {
  const hasToken = Boolean(f.token);
  const options = [<Option value="eth">All ETH (minus network fee)</Option>];
  if (hasToken) options.push(<Option value="token">{(f.altTokens && f.altTokens.length > 0) ? `All ${f.tokenSymbol ?? 'tokens'} (${f.token!.slice(0, 8)}…)` : `All ${f.tokenSymbol ?? 'tokens'}`}</Option>);
  for (const alt of f.altTokens ?? []) {
    const info = f.altTokenBalances?.[alt.toLowerCase()];
    const sym = info?.symbol ?? 'tokens';
    const bText = info?.balance !== undefined
      ? (info.decimals !== undefined && !isSaneDecimals(info.decimals) ? ` ${info.balance} raw` : ` ${formatUnits(BigInt(info.balance), info.decimals ?? 18)}`)
      : '';
    options.push(<Option value={`token:${alt}`}>{`Alt:${bText} ${sym} (${alt.slice(0, 8)}…)`}</Option>);
  }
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
      {(f.altTokens && f.altTokens.length > 0) ? (
        <Banner title="Multiple tokens announced for this address" severity="warning">
          <Text>{`Other announced token contracts: ${f.altTokens.join(', ')}. Pick the real token in "What to send" below.`}</Text>
        </Banner>
      ) : null}
      {chainOf(f).id === 1 ? (
        <Banner title="Network fee after Glamsterdam" severity="warning">
          <Text>{GLAMSTERDAM_FEE_NOTE}</Text>
        </Banner>
      ) : null}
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
      {r.kind === 'token' ? (
        <Row label="Token contract">
          <Address address={r.txTo as `0x${string}`} />
        </Row>
      ) : null}
      {(f.altTokens && f.altTokens.length > 0) ? (
        <Banner title="Multiple tokens announced for this address" severity="warning">
          <Text>{`Selected contract: ${r.kind === 'token' ? r.txTo : 'ETH'}. Other announced token contracts: ${f.altTokens.join(', ')}.`}
          </Text>
        </Banner>
      ) : null}
      <Row label="Network fee (max)">
        <Text>{formatEth(r.fee)}</Text>
      </Row>
      {(r.chainId ?? 1) === 1 ? (
        <Banner title="Network fee after Glamsterdam" severity="warning">
          <Text>{GLAMSTERDAM_FEE_NOTE}</Text>
        </Banner>
      ) : null}
      {r.l1Fee ? (
        <Row label="Includes L1 data fee reserve">
          <Text>{formatEth(r.l1Fee)}</Text>
        </Row>
      ) : null}
      {r.checks.map((c) => (
        <Banner title={c.code === 'PQ' ? 'Post-quantum status' : c.level === 'block' ? `Blocked (${c.code})` : `Check (${c.code})`} severity={c.code === 'PQ' ? 'info' : c.level === 'block' ? 'danger' : 'warning'}>
          <Text>{c.text}</Text>
        </Banner>
      ))}
      {blocked ? <Text>Choose another destination.</Text> : <Button name="wd-confirm">Confirm and send</Button>}
      <Button name="wd-edit">Change</Button>
    </Box>
  );
}

function signedOnlyUi(f: Found, hash: string, raw: string) {
  return (
    <Box>
      <Heading>Signed, not sent</Heading>
      <Text>{`Manual broadcast is on, so this snap did not send the withdrawal from ${f.stealthAddress.slice(0, 8)}... through MetaMask's RPC. Copy the signed transaction and broadcast it from a node or network connection of your choice. It is valid only on ${chainOf(f).name} and only until another transaction from this address uses the same nonce.`}</Text>
      <Text>Signed transaction</Text>
      <Copyable value={raw} />
      <Text>Transaction hash (to find it on the explorer after you broadcast it)</Text>
      <Copyable value={hash} />
      <Button name="wd-back">Back</Button>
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

/** Blocks around a payment that can hold the transfer that paid it in (a day either side, as the leak scanner method). */
/** Most eth_getLogs pages one funding read may take before it gives up (and the check blocks). */
const FUNDING_MAX_PAGES = 200;

const topicOf = (a: string) => `0x${a.replace(/^0x/u, '').toLowerCase().padStart(64, '0')}`;

/** eth_getLogs over [from, to] in pages of the chain's log range, halving the page when the RPC refuses the range. Throws on any other error. */
async function logsPaged(c: ChainCfg, filter: { address: string; topics: (string | null)[] }, from: number, to: number): Promise<any[]> {
  const out: any[] = [];
  let span = Math.max(MIN_LOG_RANGE, c.logRange);
  let pages = 0;
  let lo = from;
  while (lo <= to) {
    if (pages++ >= FUNDING_MAX_PAGES) throw new Error('too many log pages');
    const hi = Math.min(to, lo + span - 1);
    let logs: any[];
    try {
      logs = requireLogsArray(await rpc('eth_getLogs', [{ ...filter, fromBlock: `0x${lo.toString(16)}`, toBlock: `0x${hi.toString(16)}` }]));
    } catch (e) {
      if (isRangeError(e) && span > MIN_LOG_RANGE) {
        span = Math.max(MIN_LOG_RANGE, Math.floor(span / 2));
        continue;
      }
      throw e;
    }
    if (!Array.isArray(logs)) throw new Error('bad eth_getLogs answer');
    out.push(...logs);
    lo = hi + 1;
  }
  return out;
}

/**
 * Who paid this payment in and who sent ETH to its one-time address (bug bounty 9 Dec 2026). The announcement only names who
 * called the Announcer; the funder can be another address (a relayer or router announces, the sender pays from its own wallet).
 * Token payments: the token's Transfer logs to the address. ETH: the announcement transaction itself when it carried the ETH,
 * and EIP-7708 ETH transfer logs where the network has them. Every ETH transfer that is not the payment is a gas source for H5.
 */
async function readFunding(c: ChainCfg, f: Found, head: number, announceTx: { from?: string; to?: string; value?: string } | null, selectedToken: string | null = f.token): Promise<FundingEvidence> {
  const addr = f.stealthAddress.toLowerCase();
  const win = paymentWindowBlocks(c);
  const lo = Math.max(0, f.blockNumber - win);
  const hiPay = Math.min(head, f.blockNumber + win);
  const ev: FundingEvidence = { funders: [], fundersRead: true, funderFound: false, gasFrom: [], gasRead: 'unavailable', registeredGasFrom: [] };
  // Separate list for H5 ETH gas-payment exemption: only the selected token's funders (plus direct ETH announceTx),
  // never unrelated alternate-token contracts whose forged Transfer events could otherwise exempt a linked wallet (CWE-807).
  const selectedFunders: string[] = [];
  const add = (list: string[], a: unknown) => {
    if (typeof a === 'string' && isAddress(a) && !list.some((x) => x.toLowerCase() === a.toLowerCase())) list.push(a.toLowerCase());
  };
  const txSenders = new Map<string, string | null>();
  const senderOf = async (tx: string) => {
    if (!txSenders.has(tx)) txSenders.set(tx, (await rpc('eth_getTransactionByHash', [tx]))?.from ?? null);
    return txSenders.get(tx) ?? null;
  };
  let paymentEth = 0n;
  // The announcement transaction paid the ETH in directly.
  if (announceTx && typeof announceTx.to === 'string' && announceTx.to.toLowerCase() === addr && BigInt(announceTx.value ?? '0x0') > 0n) {
    add(ev.funders, announceTx.from);
    add(selectedFunders, announceTx.from);
    paymentEth += BigInt(announceTx.value ?? '0x0');
    if (!f.token) ev.funderFound = true;
  }
  const candidateTokens = allCandidateTokens(f);
  if (candidateTokens.length > 0) {
    for (const tk of candidateTokens) {
      const isSelected = Boolean(selectedToken && tk.toLowerCase() === selectedToken.toLowerCase());
      try {
        const logs = await logsPaged(c, { address: tk, topics: [TRANSFER_TOPIC, null, topicOf(addr)] }, lo, hiPay);
        const values: bigint[] = [];
        for (const l of logs) {
          const t = parseTokenTransferLog(l, tk, addr);
          if (!t) continue;
          values.push(t.value);
          add(ev.funders, t.from);
          const txFrom = t.tx ? await senderOf(t.tx) : null;
          if (txFrom) add(ev.funders, txFrom);
          if (isSelected) {
            add(selectedFunders, t.from);
            if (txFrom) add(selectedFunders, txFrom);
          }
        }
        // Dust does not count as the funding transfer (0.8.2). Its sender is still a funder: sending back to it stays blocked.
        const tkBalStr = f.token && tk.toLowerCase() === f.token.toLowerCase()
          ? f.tokenBalance
          : f.altTokenBalances?.[tk.toLowerCase()]?.balance;
        if (fundingTransferFound(values, tkBalStr === undefined ? null : BigInt(tkBalStr))) {
          ev.funderFound = true;
        }
      } catch {
        ev.fundersRead = false;
      }
    }
  }
  const logsFrom = c.ethTransferLogsFrom;
  if (logsFrom !== undefined && head >= logsFrom) {
    try {
      const logs = await logsPaged(c, { address: SYSTEM_ADDRESS, topics: [TRANSFER_TOPIC, null, topicOf(addr)] }, Math.max(lo, logsFrom), head);
      const eth = logs.map((l) => parseEthTransferLog(l)).filter((x): x is NonNullable<typeof x> => x !== null);
      // ETH payment: the ETH in the payment window is the payment, so its senders are funders (relayer announces, sender pays).
      // Token payment: ETH the selected token's own funders sent is gas the payer included, not a top-up; any other ETH is a gas source.
      const paymentFunders = [...selectedFunders];
      const ethValues: bigint[] = [];
      for (const e of eth) {
        const sender = e.tx ? await senderOf(e.tx) : null;
        const inWindow = e.block >= lo && e.block <= hiPay;
        const isPayment = f.token ? paymentFunders.some((a) => a === e.from || a === sender?.toLowerCase()) : inWindow;
        if (isPayment) {
          if (!f.token) {
            ethValues.push(e.value);
            add(ev.funders, e.from);
            add(ev.funders, sender);
          }
        } else {
          add(ev.gasFrom, e.from);
          add(ev.gasFrom, sender);
        }
      }
      // Dust does not count as the funding transfer (0.8.2); its sender is still listed as a funder.
      if (!f.token && fundingTransferFound(ethValues, f.balanceWei === undefined ? null : BigInt(f.balanceWei))) ev.funderFound = true;
      ev.gasRead = 'ok';
    } catch {
      ev.gasRead = 'failed';
      if (!f.token) ev.fundersRead = false;
    }
  }
  if (ev.gasRead === 'unavailable') {
    const bal = BigInt(f.balanceWei ?? '0');
    ev.unexplainedEth = bal > paymentEth ? bal - paymentEth : 0n;
  }
  if (ev.gasRead === 'ok' && f.token && ev.gasFrom.length > 0) {
    try {
      const reg: string[] = [];
      for (const g of ev.gasFrom) {
        const s1 = decodeScheme1(await ethCall(metaOfCall(g, 1)));
        const s3 = decodeScheme3Full(await ethCall(metaOfCall(g, PQ_SCHEME_ID)));
        if (s1.status !== 'none' || s3.status !== 'none') reg.push(g);
      }
      ev.registeredGasFrom = reg;
    } catch {
      ev.registeredGasFrom = null;
    }
  }
  return ev;
}

/** Wallets tied to the user that the snap knows about: the key wallet, wallets shared with the snap, other one-time addresses, past destinations. */
async function linkedWallets(state: State, f: Found): Promise<Linked[]> {
  const out: Linked[] = [];
  if (isSession(state.sigKeys) && isAddress(state.sigKeys.account)) out.push({ address: state.sigKeys.account, why: WHY_KEY_WALLET });
  const shared = await bestEffort(async () => ((await rpc('eth_accounts')) as string[]) ?? [], [] as string[]);
  for (const a of Array.isArray(shared) ? shared : []) if (isAddress(a)) out.push({ address: a, why: WHY_SHARED_WALLET });
  for (const x of state.found) {
    if (x.stealthAddress.toLowerCase() !== f.stealthAddress.toLowerCase()) out.push({ address: x.stealthAddress, why: 'another of your one-time addresses' });
  }
  for (const d of state.destinations ?? []) if (isAddress(d)) out.push({ address: d, why: 'a wallet you withdrew to before' });
  return out;
}

async function buildReview(state: State, f: Found, p: Pending): Promise<string | null> {
  const to = String(p.to ?? '').trim();
  if (!isAddress(to)) return 'Enter a valid 0x address.';
  // Burn addresses, precompiles, system contracts, and a token sent to its own contract (bug bounty 9 Dec 2026).
  const assetStr = p.asset ?? 'eth';
  const selectedToken = assetStr.startsWith('token:') ? assetStr.slice(6) : (assetStr === 'token' ? f.token : null);
  const tokenWithdrawal = Boolean(selectedToken);
  const destErr = destinationBlock(to, selectedToken);
  if (destErr) return destErr;
  const c = chainOf(f);
  await useChain(c);
  await refreshMany(state, c, [f]);
  const { maxFeePerGas: gasPrice, maxPriorityFeePerGas, now } = await feesNow(c);
  const payer: string | null = f.caller ?? null;
  const announceTx: { from?: string; to?: string; value?: string } | null = await bestEffort(async () => (await rpc('eth_getTransactionByHash', [f.txHash])) ?? null, null);
  const payerTx: string | null = announceTx?.from ?? null;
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
  // EIP-7702 address poisoning: a look-alike that delegates to a known poisoning contract (0xef0100 || delegate).
  const toCode = await bestEffort(async () => requireHexCode(await rpc('eth_getCode', [to, 'latest'])), null as string | null);
  if (classifyRecipientCode(to, toCode).knownPoisoning) {
    checks.unshift({ level: 'warn', code: 'P1', text: POISONING_WARNING });
  }
  // E1: the token's permit is checked with ecrecover only, so a permit-based (gasless or relayed) spend from
  // this one-time address stops working once its ECDSA key is retired (EIP-7851 / EIP-8151). Never blocks.
  if (selectedToken) {
    const token = selectedToken;
    const path = await bestEffort(async () => {
      const code = String((await rpc('eth_getCode', [token, 'latest'])) ?? '0x');
      const slot = await bestEffort(async () => String((await rpc('eth_getStorageAt', [token, EIP1967_IMPL_SLOT, 'latest'])) ?? '0x'), null as string | null);
      const impl = implFromSlot(slot);
      const implCode = impl ? await bestEffort(async () => String((await rpc('eth_getCode', [impl, 'latest'])) ?? '0x'), null as string | null) : undefined;
      return permitPath(code, implCode);
    }, 'unknown' as PermitPath);
    const e1 = permitCheck(path);
    if (e1) checks.push(e1);
  }
  // Honest PQ label (scheme 3 discovery + destination Account Facts). Informational; never blocks.
  let pqLabel: PqReceiveLabel | undefined;
  {
    pqLabel = await pqWithdrawLabel({ request: (a) => rpc(a.method, a.params ?? []) }, f.scheme === PQ_SCHEME_ID ? PQ_SCHEME_ID : 1, to);
    for (const line of pqLabel.lines) checks.push({ level: 'warn', code: 'PQ', text: line });
  }
  if (payerTx && payerTx.toLowerCase() === to.toLowerCase() && !checks.some((ch) => ch.code === 'H2')) {
    checks.unshift({ level: 'block', code: 'H2', text: 'This is the wallet that sent the payment. Sending back links the payment to you.' });
  }
  // H2 against the funder (not only the announcer) and H5 for a token withdrawal (bug bounty 9 Dec 2026).
  const head = await bestEffort(async () => Number(BigInt(await rpc('eth_blockNumber'))), f.blockNumber + paymentWindowBlocks(c));
  const ev = await readFunding(c, f, head, announceTx, selectedToken);
  const linkedNow = await linkedWallets(state, f);
  const fc = fundingChecks({ to, tokenWithdrawal, ev, linked: linkedNow });
  // H1 against the destination: key wallet, shared wallets and registered receivers (0.8.2). Later announcers are payers too.
  const registered = await bestEffort(async () => {
    const r1 = await ethCall(metaOfCall(to, 1));
    const r3 = await ethCall(metaOfCall(to, PQ_SCHEME_ID));
    if (!r1 || r1 === '0x' || !r3 || r3 === '0x') throw new Error('no registry answer'); // nothing deployed here or the node gave no answer: unreadable
    return decodeScheme1(r1).status !== 'none' || decodeScheme3Full(r3).status !== 'none';
  }, null as boolean | null);
  fc.push(...destinationLinkChecks({ to, linked: linkedNow, registered }));
  if ((f.altCallers ?? []).some((a) => a.toLowerCase() === to.toLowerCase()) && !checks.some((ch) => ch.code === 'H2' && ch.level === 'block')) {
    fc.unshift({ level: 'block', code: 'H2', text: 'This address also announced this payment. Sending back links the payment to you.' });
  }
  for (const ch of fc) {
    if (ch.code === 'H2' && checks.some((x) => x.code === 'H2' && x.level === 'block')) continue;
    if (ch.level === 'block') checks.unshift(ch);
    else checks.push(ch);
  }
  const eth = BigInt(f.balanceWei ?? '0');
  const common = { chainId: c.id, gasPrice: gasPrice.toString(), maxPriorityFeePerGas: maxPriorityFeePerGas.toString(), checks };
  if (selectedToken) {
    const isAlt = !f.token || selectedToken.toLowerCase() !== f.token.toLowerCase();
    const altInfo = isAlt ? f.altTokenBalances?.[selectedToken.toLowerCase()] : undefined;
    const bal = BigInt((isAlt ? altInfo?.balance : f.tokenBalance) ?? '0');
    const token = selectedToken;
    const data = `0xa9059cbb${to.slice(2).toLowerCase().padStart(64, '0')}${bal.toString(16).padStart(64, '0')}`;
    const est = await bestEffort(async () => BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to: token, data }])), null as bigint | null);
    // Arbitrum chains price L1 data in gas units, so a fixed fallback can be too low there: require a real estimate.
    if (est === null && c.fee === 'arbitrum') return `Could not estimate the ${c.name} network fee. Nothing was sent, try again.`;
    const gasLimit = est === null ? TOKEN_TRANSFER_GAS_FALLBACK : (est * 6n) / 5n;
    const l1 = await l1FeeReserve(c, data);
    const plan = planToken(token, to, bal, eth, gasPrice, gasLimit, l1);
    if (!plan.ok) return plan.needWei ? `${plan.reason} Needed: ${formatEth(plan.needWei)}.` : plan.reason;
    if (plan.kind !== 'token') return 'Unexpected plan.';
    const meta = isAlt ? { decimals: altInfo?.decimals, symbol: altInfo?.symbol } : { decimals: f.tokenDecimals, symbol: f.tokenSymbol };
    p.review = { ...common, kind: 'token', txTo: plan.txTo, value: '0', data: plan.data, gasLimit: plan.gasLimit.toString(), fee: plan.fee.toString(), l1Fee: l1 ? l1.toString() : undefined, amountText: tokenAmountText(bal, meta), pqLabel };
    return null;
  }
  let gasLimit: bigint | null;
  if (c.fee === 'arbitrum') {
    // 21000 is not enough on Arbitrum chains (the L1 part is in gas units): always estimate.
    gasLimit = await bestEffort(async () => gasFromEstimate(BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to, value: '0x1' }]))), null as bigint | null);
    if (gasLimit === null) return `Could not estimate the ${c.name} network fee. Nothing was sent, try again.`;
  } else if (c.stateGas) {
    // New-account state gas (Sepolia now, Ethereum after Glamsterdam: about 204,600 to a never-used address) makes a flat 21000 revert: always estimate.
    // Use the estimate as is, no +20%: fee cap == tip cap, so any unused gas is refunded to the one-time address and stays
    // there as dust (a +20% limit left about 9% of a 0.0005 ETH payment behind in the Flask test). The node's estimate is the
    // lowest limit that succeeds and a plain transfer does not depend on the value. If estimate fails, use ETH_STATE_GAS_FALLBACK (210,000), which is above the measured 204,600.
    gasLimit = await bestEffort(async () => {
      const est = BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to, value: '0x1' }]));
      return est <= ETH_TRANSFER_GAS ? ETH_TRANSFER_GAS : est;
    }, null as bigint | null);
    if (gasLimit === null) gasLimit = ETH_STATE_GAS_FALLBACK;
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
  p.review = { ...common, kind: 'eth', txTo: to, value: plan.value.toString(), data: '0x', gasLimit: plan.gasLimit.toString(), fee: plan.fee.toString(), l1Fee: l1 ? l1.toString() : undefined, amountText: formatEth(plan.value), pqLabel };
  return null;
}

/** Derive the one-time key, check it controls the address, sign for the payment's own chain and broadcast. The key never leaves this function. */
async function sendWithdrawal(f: Found, p: Pending) {
  const r = p.review!;
  if (r.checks.some((ch) => ch.level === 'block')) throw new Error('Blocked by a safety check.');
  if (unspendableName(r.txTo) || (r.kind === 'token' && unspendableName(`0x${r.data.slice(34, 74)}`))) throw new Error('That destination can never send anything back. Nothing was sent.');
  const c = chainOf(f);
  if ((r.chainId ?? 1) !== c.id) throw new Error('This review was made for another network. Press Change and review again. Nothing was sent.');
  await useChain(c);
  const chainId = BigInt(await rpc('eth_chainId'));
  if (chainId !== BigInt(c.id)) throw new Error(`MetaMask is not on ${c.name}. Nothing was sent.`);
  const nonce = BigInt(await rpc('eth_getTransactionCount', [f.stealthAddress, 'pending']));
  const sess = await loadSession();
  if (!sess) throw new LockedError();
  const { sk } = sess;
  const set: KeySet | null | undefined = (f.gen ?? 2) === 3 ? sk : sk.legacy;
  if (!set) throw new Error('This payment is on your old address. Press Open old address on the home page and enter your old PIN first. Nothing was sent.');
  let priv: Uint8Array;
  if (f.scheme === PQ_SCHEME_ID) {
    if (!set.pqMaster || !f.pqLog) throw new LockedError();
    priv = pqStealthPrivateKey(pqKeysFromMaster(set.pqMaster), f.pqLog, f.stealthAddress);
  } else {
    priv = stealthPrivateKey(keysFromStored(set.pSpend, set.pView), f.ephemeralPublicKey);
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
  const hash = `0x${bytesToHex(keccak_256(hexToBytes(raw.replace(/^0x/u, ''))))}`;
  if (sess.st.settings?.manualBroadcast) return { hash, raw, sent: false };
  const sent = (await rpc('eth_sendRawTransaction', [raw])) as string;
  return { hash: sent, raw, sent: true };
}


function unlockingUi() {
  return (
    <Box>
      <Heading>Unlocking</Heading>
      <Text>MetaMask will ask for your account, then your PIN (twice when new keys are created), then two signature requests for the same message. The message does not contain your PIN. Deriving the keys then takes a few seconds.</Text>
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
      <Text>The snap locks itself after a period without use (15 minutes unless you change it).</Text>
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
  if (!isSession(state.sigKeys)) return null;
  const k = pqKeysFromMaster(state.sigKeys.pqMaster);
  return (
    <Section>
      <Heading>Default receive address (ERC-8441 scheme 3)</Heading>
      <Text>Scheme 3 is the default. Discovery is post-quantum hybrid (ML-KEM-768 plus secp256k1): linking a payment to you needs both to be broken. Spending stays ECDSA at every one-time address, so this is not post-quantum spending. It becomes post-quantum only after a sweep into an account that reads post-quantum only under Post-Quantum Account Facts, on code this snap has reviewed (none yet). Same account and PIN, separate keys.</Text>
      <Text>{`Scheme 3 receive address (${PQ_META_BYTES_TEXT})`}</Text>
      <Copyable value={k.metaUri} />
      <Text>Commitment, keccak256 of the address (what commitKeys stores)</Text>
      <Copyable value={k.commitment} />
      <Text>Senders that know scheme 3 pay this address. Everyone else can still pay your scheme 1 address below. Register both in the registry section further down, so a payer who only knows your account finds them. The Scan button below looks for both schemes.</Text>
      <Button name="pq-scan">Scan scheme 3 only (advanced)</Button>
    </Section>
  );
}
const PQ_META_BYTES_TEXT = '1250 bytes';

const REG1_TEXT: Record<RegCheck['scheme1'], string> = {
  registered: 'Registered. Senders who look up this account find your private receive address.',
  legacy: 'Your old address (keys from before 0.5) is registered. Register again so senders find your new address.',
  different: 'This account has a different scheme 1 address registered (other keys or an older PIN). Register again to replace it.',
  none: 'Not registered yet.',
  invalid: 'The registry holds bytes that are not a valid scheme 1 address. Register again to replace them.',
};
const REG3_FULL_TEXT: Record<NonNullable<RegCheck['scheme3']>, string> = {
  registered: 'registered, matches your scheme 3 address. Payers that know scheme 3 use it.',
  different: 'registered, but another scheme 3 address (other keys). Register again to replace it.',
  none: 'not registered yet. Until you register it, payers who look you up fall back to scheme 1 (classical-only discovery privacy).',
  invalid: 'the registry holds bytes that are not a valid scheme 3 address. Register again to replace them.',
};
const REG3_TEXT: Record<NonNullable<RegCheck['commitment']>, string> = {
  registered: 'Scheme 3 commitment: registered, matches your scheme 3 address.',
  legacy: 'Scheme 3 commitment: set for your old scheme 3 address. Commit again for the new one.',
  different: 'Scheme 3 commitment: set, but for a different scheme 3 address.',
  none: 'Scheme 3 commitment: not set.',
};

function payChoiceText(r: LookupResult): string {
  const c = choosePayScheme(r);
  if (c.schemeId === 3) return 'Pay to: the scheme 3 address (default, hybrid discovery).';
  if (c.schemeId === 1) return `Pay to: the scheme 1 address, ${CLASSICAL_ONLY_NOTE} (${c.reason}).`;
  return `Do not pay yet: ${c.reason}.`;
}

function lookupUi(r: LookupResult) {
  return (
    <Section>
      <Text>{`Result on ${r.chain}${r.ensName ? ` for ${r.ensName}` : ''}`}</Text>
      <Text>{payChoiceText(r)}</Text>
      <Row label="Registrant">
        <Address address={r.address as `0x${string}`} />
      </Row>
      {r.scheme1.status === 'ok' ? (
        <Box>
          <Text>{`Scheme 1 (secp256k1, ERC-5564): registered. ${r.scheme3.status === 'ok' ? 'Prefer scheme 3 below.' : `Scheme 1 only: ${CLASSICAL_ONLY_NOTE}.`}`}</Text>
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
          <Text>Scheme 3 (ML-KEM-768 plus secp256k1, ERC-8441): full address registered. Default: pay to this one.</Text>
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
/**
 * 0.6.0: registration from the home page. Snaps cannot send a transaction from the user's account (eth_sendTransaction is not
 * available to snaps), so the snap shows the exact registerKeys call to send from any wallet or a block explorer's Write contract.
 */
function registerUi(meta: string, state: State) {
  const c = registryChainByKey(state.regChain ?? 'eth') ?? DEFAULT_CHAIN;
  const r = registerKeysRequest(meta, c);
  const pqRequest = isSession(state.sigKeys) ? registerPqKeysRequest(pqKeysFromMaster(state.sigKeys.pqMaster), c) : null;
  return (
    <Box>
      <Text>{`To register on ${c.name}: from the account you want senders to look up, call registerKeys on the registry. On a block explorer use Write contract, connect that account, then enter the schemeId and the address below. Or send the transaction data below to the registry from a wallet that lets you add data. You review the gas in your wallet. This snap never sends it. Register both schemes: a payer then uses scheme 3 and falls back to scheme 1 only when it has to.`}</Text>
      <Row label="Registry">
        <Address address={REGISTRY as `0x${string}`} />
      </Row>
      <Text>stealthMetaAddress (schemeId 1)</Text>
      <Copyable value={r.metaAddress.replace(/^st:eth:/u, '')} />
      <Text>Transaction data (schemeId 1)</Text>
      <Copyable value={r.tx.data} />
      {pqRequest ? (
        <Box>
          <Text>{`Scheme 3 (schemeId 3, ${PQ_META_BYTES_TEXT}). ERC-8441 is a draft. About 4.6 million gas under Glamsterdam state pricing (measured on Sepolia), so check the fee in your wallet first. The first line is the address, the second the transaction data.`}</Text>
          <Copyable value={pqRequest.metaAddress} />
          <Copyable value={pqRequest.tx.data} />
        </Box>
      ) : null}
    </Box>
  );
}

/**
 * 0.8.0 migration for existing users: the keys already exist (scheme 3 keys come from the same account and PIN), so the check
 * only has to say what is missing on this network and show the exact data to send. Nothing is sent by the snap.
 */
function hybridPlanUi(meta: string, state: State, rc: RegCheck) {
  if (!isSession(state.sigKeys)) return null;
  const c = registryChainByKey(rc.chainId) ?? DEFAULT_CHAIN;
  const steps = hybridRegistrationPlan({ chain: c, meta, pq: pqKeysFromMaster(state.sigKeys.pqMaster), scheme1: rc.scheme1, scheme3: rc.scheme3 });
  if (rc.scheme3 === undefined) return <Text>Scheme 3 could not be read on this network. Try again in a minute.</Text>;
  if (steps.length === 0) return <Text>{`Hybrid is complete on ${rc.chain}: scheme 3 first, scheme 1 as the fallback.`}</Text>;
  return (
    <Box>
      <Text>{`To finish the hybrid registration on ${rc.chain}, send ${steps.length === 1 ? 'this transaction' : 'these transactions in order'} to the registry ${REGISTRY} from ${rc.account}. The snap never sends them.`}</Text>
      {steps.map((st) => (
        <Box>
          <Text>{`Scheme ${st.schemeId}: ${st.why}. Transaction data (${st.bytes} bytes registered):`}</Text>
          <Copyable value={st.data} />
        </Box>
      ))}
    </Box>
  );
}

function registryUi(meta: string, state: State, lookupNote?: string) {
  const rc = state.regCheck;
  return (
    <Section>
      <Heading>Registry (ERC-6538)</Heading>
      <Text>Publish your private receive address once in the canonical ERC-6538 registry, so people can pay you privately from your account or ENS name alone. Registering shows publicly that this account receives stealth payments. The payments themselves stay unlinked from it.</Text>
      {registerUi(meta, state)}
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
      {rc?.scheme3 ? <Text>{`Scheme 3 address: ${REG3_FULL_TEXT[rc.scheme3]}`}</Text> : null}
      {rc?.commitment ? <Text>{REG3_TEXT[rc.commitment]}</Text> : null}
      {rc ? hybridPlanUi(meta, state, rc) : null}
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

/** Old address block (keys from 0.2.1 to 0.4.x), shown after a migration or when old payments were found. */
function legacyUi(state: State) {
  const sk = isSession(state.sigKeys) ? state.sigKeys : null;
  const oldPayments = state.found.filter((f) => (f.gen ?? 2) === 2);
  if (!state.migration && oldPayments.length === 0) return null;
  const open = Boolean(sk?.legacy);
  return (
    <Section>
      <Heading>Old address (keys from before 0.5)</Heading>
      <Text>{open ? 'Still scanned on every network. Withdraw its payments, then stop sharing it: it keeps the weaker PIN protection of older versions.' : 'It opens with your old PIN, so it is not scanned right now. Open it to scan and withdraw its payments.'}</Text>
      {state.legacyMeta ? <Text>{`Old address starts with ${metaUri(state.legacyMeta).slice(0, 22)}...`}</Text> : null}
      <Text>{`Payments found on it: ${oldPayments.length}`}</Text>
      {!open && state.legacySeparatePin ? <Button name="legacy-open">Open old address</Button> : null}
    </Section>
  );
}

/** Auto-lock and RPC privacy options (no secret, stored with the rest of the encrypted state). */
function settingsUi(state: State, note?: string) {
  const st = state.settings ?? {};
  return (
    <Section>
      <Heading>Security and privacy</Heading>
      <Form name="settings-form">
        <Field label="Lock after this many minutes without use">
          <Dropdown name="autoLockMin" value={String(autoLockMin(state))}>
            {AUTO_LOCK_CHOICES.map((m) => (
              <Option value={String(m)}>{`${m} minutes`}</Option>
            ))}
          </Dropdown>
        </Field>
        <Field label="Decoy balance reads">
          <Checkbox name="decoys" checked={Boolean(st.decoys)} label="Also read balances of other people's one-time addresses, in random order" />
        </Field>
        <Field label="Manual broadcast">
          <Checkbox name="manualBroadcast" checked={Boolean(st.manualBroadcast)} label="Sign withdrawals but do not send them through MetaMask's RPC" />
        </Field>
        <Button type="submit" name="settings-save">Save</Button>
      </Form>
      {note ? <Text>{note}</Text> : null}
      <Text>Scans, balance reads and withdrawals go through MetaMask's RPC (Infura by default). That RPC can see which one-time addresses one user checks and sweeps. Decoy reads hide which balance reads are yours. Manual broadcast lets you send the signed withdrawal through a node you choose. Fee and nonce reads for a withdrawal still go through MetaMask.</Text>
    </Section>
  );
}

function homeUi(meta: string, state: State, note?: string, regNote?: string) {
  const account = isSession(state.sigKeys) ? state.sigKeys.account : undefined;
  return (
    <Box>
      <Heading>Receive privately</Heading>
      {(state.linkChain ?? 'eth') === 'eth' ? (
        <Banner title="Network fee after Glamsterdam" severity="warning">
          <Text>{GLAMSTERDAM_FEE_NOTE}</Text>
        </Banner>
      ) : null}
      {account ? (
        <Row label="Keys from account">
          <Address address={account as `0x${string}`} />
        </Row>
      ) : null}
      <Text>Share this once. Every payment lands on a fresh one-time address that only you can open.</Text>
      {pqUi(state)}
      <Section>
        <Text>Scheme 1 receive address (ERC-5564), for pay links and wallets without scheme 3</Text>
        <Copyable value={metaUri(meta)} />
        <Text>{`Scheme 1: ${CLASSICAL_ONLY_NOTE}.`}</Text>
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
      <Text>Scans scheme 3 and scheme 1 on each network, with the same one-time keys.</Text>
      <Button name="scan-back">Scan further back</Button>
      <Text>The first scan on a network only looks back a limited window (Ethereum: the last 50,000 blocks, about 7 days). Scan further back checks older blocks, one window per press.</Text>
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
      {registryUi(meta, state, regNote?.startsWith('Settings') ? undefined : regNote)}
      {legacyUi(state) ? <Divider /> : null}
      {legacyUi(state)}
      <Divider />
      {settingsUi(state, regNote?.startsWith('Settings') ? regNote : undefined)}
      <Divider />
      <Button name="lock">Lock</Button>
      <Text>{`Lock removes the keys from this snap. Your payments stay on-chain. Unlock again with the same account and PIN. It also locks by itself after ${autoLockMin(state)} minutes without use.`}</Text>
    </Box>
  );
}

export const onHomePage: OnHomePageHandler = async () => {
  const keys = await loadKeys();
  const state = await getState();
  if (!keys) return { content: lockedUi(state.unlockNote ?? undefined, state.unlockTrace) };
  return { content: homeUi(keys.meta, state) };
};

export const onUserInput: OnUserInputHandler = async ({ id, event, context }) => {
  const show = async (ui: JSX.Element) => snap.request({ method: 'snap_updateInterface', params: { id, ui } });
  const ctx = (context ?? {}) as { kind?: string; mode?: PinMode };
  if (ctx.kind === 'pin') {
    if (event.type === UserInputEventType.FormSubmitEvent && event.name === 'pin-form' && ctx.mode && ctx.mode in PIN_TWICE) {
      const value = event.value;
      await ignoreErrors(() => submitPin(id, ctx.mode as PinMode, value));
    }
    return;
  }
  if (ctx.kind === 'mig') {
    if (event.type === UserInputEventType.ButtonClickEvent && (event.name === 'mig-keep' || event.name === 'mig-new')) {
      await ignoreErrors(() => snap.request({ method: 'snap_resolveInterface', params: { id, value: event.name === 'mig-keep' ? 'keep' : 'new' } }));
    }
    return;
  }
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
  if (event.type === UserInputEventType.ButtonClickEvent && event.name === 'legacy-open') {
    await showSafe(id, unlockingUi());
    let note: string | undefined;
    try {
      await unlockLegacy();
      note = 'Old address opened. Press Scan to look for its payments.';
    } catch (e) {
      note = e instanceof UserRejectedRequestError ? 'Cancelled.' : safeMessage(e);
    }
    const k2 = await loadKeys();
    await showSafe(id, k2 ? homeUi(k2.meta, await getState(), note) : lockedUi(note));
    return;
  }
  if (event.type === UserInputEventType.FormSubmitEvent && event.name === 'settings-form') {
    const v = (event.value ?? {}) as Record<string, unknown>;
    const st = await getState();
    const m = Number(v.autoLockMin);
    st.settings = {
      autoLockMin: (AUTO_LOCK_CHOICES as readonly number[]).includes(m) ? m : autoLockMin(st),
      decoys: v.decoys === true,
      manualBroadcast: v.manualBroadcast === true,
    };
    if (!st.settings.decoys) st.decoyPool = {};
    await setState(st);
    await showSafe(id, homeUi(keys.meta, st, undefined, 'Settings saved.'));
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
        const r = await sendWithdrawal(f, p);
        if (r.sent) f.withdrawn = [...(f.withdrawn ?? []), r.hash];
        state.destinations = [...(state.destinations ?? []), String(p.to)];
        state.pending = null;
        await setState(state);
        await show(r.sent ? sentUi(f, r.hash) : signedOnlyUi(f, r.hash, r.raw));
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
      const r = await scanHybrid(only);
      note = scanNote(r);
    } catch (e) {
      note = `Scan failed: ${(e as Error).message}`;
    }
    await snap.request({ method: 'snap_updateInterface', params: { id, ui: homeUi(keys.meta, await getState(), note) } });
    return;
  }
  if (event.type === UserInputEventType.ButtonClickEvent && event.name === 'scan-back') {
    let note: string;
    try {
      note = scanNote(await scanFurtherBack('all'));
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
  const now = await snap.request({
    method: 'snap_dialog',
    params: {
      type: 'confirmation',
      content: (
        <Box>
          <Heading>Receive privately is ready</Heading>
          <Text>Set up your private receive address now? You can also do it later from the Snaps menu.</Text>
          <Text>{HONESTY}</Text>
          <Text>{`Your keys come from one signature of your MetaMask account plus a PIN you choose (at least ${MIN_PIN} characters). Write the PIN down: without it, payments received here cannot be opened. Withdrawals are signed inside this snap after you review them.`}</Text>
        </Box>
      ),
    },
  });
  if (!now) return;
  let content: JSX.Element;
  try {
    const k = await getKeys();
    content = (
      <Box>
        <Heading>Your private receive address</Heading>
        <Text>Share this once. Every payment lands on a fresh one-time address that only you can open. Open the snap from the Snaps menu to scan, withdraw, make pay links or register it.</Text>
        <Text>{`Your default scheme 3 address (ERC-8441 hybrid) is on the snap home page. The address below is scheme 1: ${CLASSICAL_ONLY_NOTE}.`}</Text>
        <Copyable value={metaUri(k.meta)} />
      </Box>
    );
  } catch (e) {
    const msg = e instanceof UserRejectedRequestError ? 'Cancelled.' : safeMessage(e);
    content = (
      <Box>
        <Heading>Not set up yet</Heading>
        <Text>{`${msg} Open the snap from the Snaps menu and press Unlock when you are ready.`}</Text>
      </Box>
    );
  }
  await snap.request({ method: 'snap_dialog', params: { type: 'alert', content } });
};

// 0.6.0: no dapp API. MetaMask installs snaps without an allowlist only if they use open permissions, and endowment:rpc is not
// one of them, so every flow (receive address, pay link, registration, scan, withdraw, scheme 3) lives on the home page.
