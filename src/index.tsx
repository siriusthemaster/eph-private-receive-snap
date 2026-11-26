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
  KNOWN_TOKENS,
  TOKEN_TRANSFER_GAS_FALLBACK,
  encodeBalanceOf,
  formatUnits,
  isAddress,
  pickGasPrice,
  planEth,
  planToken,
  safetyChecks,
} from './withdraw';
import type { Check } from './withdraw';

export const INITIAL_LOOKBACK = 50_000; // blocks scanned on first run (about 7 days on Ethereum)
export const CHUNK = 5_000;
export const MAX_CHUNKS_PER_SCAN = 20;

type Found = {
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
};
type Pending = {
  index: number;
  to?: string;
  asset?: string;
  review?: { kind: 'eth' | 'token'; txTo: string; value: string; data: string; gasLimit: string; gasPrice: string; fee: string; amountText: string; checks: Check[] };
};
type SigKeys = { version: 2; account: string; meta: string; pSpend: string; pView: string };
type UnlockTrace = { step: 'account' | 'pin' | 'sign' | 'derive'; at: number };
type State = { sigKeys?: SigKeys | null; unlockNote?: string | null; unlockTrace?: UnlockTrace | null; lastMeta?: string; lastBlock: number | null; found: Found[]; link?: string; destinations?: string[]; pending?: Pending | null };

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
  const { keys } = await deriveWithChecks(sign, account, pin);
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
    st.link = undefined;
    st.pending = null;
  }
  st.sigKeys = { version: 2, account, meta: keys.meta, ...storedKeyMaterial(keys) };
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

/** Scan new ERC-5564 announcements, keep the ones that are ours, refresh balances. */
export async function scan() {
  const keys = await loadKeys();
  if (!keys) throw new LockedError();
  const state = await getState();
  const head = parseInt(await rpc('eth_blockNumber'), 16);
  let from = state.lastBlock === null ? Math.max(0, head - INITIAL_LOOKBACK) : state.lastBlock + 1;
  let chunks = 0;
  let checked = 0;
  while (from <= head && chunks < MAX_CHUNKS_PER_SCAN) {
    const to = Math.min(head, from + CHUNK - 1);
    const logs: any[] = await rpc('eth_getLogs', [
      { address: ANNOUNCER, topics: [ANNOUNCEMENT_TOPIC, SCHEME_TOPIC], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` },
    ]);
    for (const log of logs ?? []) {
      const a = decodeAnnouncementLog(log);
      if (!a) continue;
      checked += 1;
      const mine = checkAnnouncement(keys, a.ephemeralPublicKey, a.viewTag, a.stealthAddress);
      if (mine && !state.found.some((f) => f.stealthAddress.toLowerCase() === mine.toLowerCase())) {
        state.found.push({ stealthAddress: mine, ephemeralPublicKey: a.ephemeralPublicKey, token: a.token, blockNumber: a.blockNumber, txHash: a.txHash, caller: a.caller });
      }
    }
    state.lastBlock = to;
    from = to + 1;
    chunks += 1;
  }
  for (const f of state.found) await refreshBalances(f);
  await setState(state);
  return { checked, found: state.found.length, upToBlock: state.lastBlock, head, done: (state.lastBlock ?? 0) >= head };
}

async function refreshBalances(f: Found) {
  f.balanceWei = await bestEffort(async () => BigInt(await rpc('eth_getBalance', [f.stealthAddress, 'latest'])).toString(), f.balanceWei);
  if (f.token) {
    const token = f.token;
    f.tokenBalance = await bestEffort(async () => BigInt(await rpc('eth_call', [{ to: token, data: encodeBalanceOf(f.stealthAddress) }, 'latest'])).toString(), f.tokenBalance);
    const known = KNOWN_TOKENS[token.toLowerCase()];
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
      <Text>Withdrawal submitted from {f.stealthAddress.slice(0, 8)}...</Text>
      <Copyable value={hash} />
      <Link href={`https://etherscan.io/tx/${hash}`}>View on Etherscan</Link>
      <Button name="wd-back">Back</Button>
    </Box>
  );
}

async function gasPriceNow() {
  const block = await rpc('eth_getBlockByNumber', ['latest', false]);
  const prio = await bestEffort(async () => BigInt(await rpc('eth_maxPriorityFeePerGas')), 10n ** 9n); // fallback 1 gwei
  return { gasPrice: pickGasPrice(BigInt(block?.baseFeePerGas ?? '0x0'), prio), now: Number(BigInt(block?.timestamp ?? '0x0')) };
}

async function buildReview(state: State, f: Found, p: Pending): Promise<string | null> {
  const to = String(p.to ?? '').trim();
  if (!isAddress(to)) return 'Enter a valid 0x address.';
  await refreshBalances(f);
  const { gasPrice, now } = await gasPriceNow();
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
  if (payerTx && payerTx.toLowerCase() === to.toLowerCase() && !checks.some((c) => c.code === 'H2')) {
    checks.unshift({ level: 'block', code: 'H2', text: 'This is the wallet that sent the payment. Sending back links the payment to you.' });
  }
  const eth = BigInt(f.balanceWei ?? '0');
  if ((p.asset ?? 'eth') === 'token' && f.token) {
    const bal = BigInt(f.tokenBalance ?? '0');
    const token = f.token;
    const gasLimit = await bestEffort(
      async () => (BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to: token, data: `0xa9059cbb${to.slice(2).toLowerCase().padStart(64, '0')}${bal.toString(16).padStart(64, '0')}` }])) * 6n) / 5n,
      TOKEN_TRANSFER_GAS_FALLBACK,
    );
    const plan = planToken(f.token, to, bal, eth, gasPrice, gasLimit);
    if (!plan.ok) return plan.needWei ? `${plan.reason} Needed: ${formatEth(plan.needWei)}.` : plan.reason;
    if (plan.kind !== 'token') return 'Unexpected plan.';
    p.review = { kind: 'token', txTo: plan.txTo, value: '0', data: plan.data, gasLimit: plan.gasLimit.toString(), gasPrice: gasPrice.toString(), fee: plan.fee.toString(), amountText: `${formatUnits(bal, f.tokenDecimals ?? 18)} ${f.tokenSymbol ?? 'tokens'}`, checks };
    return null;
  }
  const gasLimit = await bestEffort(async () => {
    const code = await rpc('eth_getCode', [to, 'latest']);
    if (!code || code === '0x') return ETH_TRANSFER_GAS; // plain address
    return (BigInt(await rpc('eth_estimateGas', [{ from: f.stealthAddress, to, value: '0x1' }])) * 6n) / 5n;
  }, ETH_TRANSFER_GAS);
  const plan = planEth(eth, gasPrice, gasLimit);
  if (!plan.ok) return plan.needWei ? `${plan.reason} Needed: ${formatEth(plan.needWei)} more.` : plan.reason;
  if (plan.kind !== 'eth') return 'Unexpected plan.';
  p.review = { kind: 'eth', txTo: to, value: plan.value.toString(), data: '0x', gasLimit: plan.gasLimit.toString(), gasPrice: gasPrice.toString(), fee: plan.fee.toString(), amountText: formatEth(plan.value), checks };
  return null;
}

/** Derive the one-time key, check it controls the address, sign and broadcast. The key never leaves this function. */
async function sendWithdrawal(f: Found, p: Pending) {
  const r = p.review!;
  if (r.checks.some((c) => c.level === 'block')) throw new Error('Blocked by a safety check.');
  const chainId = BigInt(await rpc('eth_chainId'));
  if (chainId !== 1n) throw new Error('Switch MetaMask to Ethereum mainnet.');
  const nonce = BigInt(await rpc('eth_getTransactionCount', [f.stealthAddress, 'pending']));
  const gasPrice = BigInt(r.gasPrice);
  const keys = await loadKeys();
  if (!keys) throw new LockedError();
  const priv = stealthPrivateKey(keys, f.ephemeralPublicKey);
  let raw: string;
  try {
    const addr = pointToAddress(secp256k1.ProjectivePoint.fromHex(secp256k1.getPublicKey(priv, false)));
    if (addr.toLowerCase() !== f.stealthAddress.toLowerCase()) throw new Error('Key check failed, nothing was sent.');
    raw = signTx1559({ chainId, nonce, maxPriorityFeePerGas: gasPrice, maxFeePerGas: gasPrice, gasLimit: BigInt(r.gasLimit), to: r.txTo, value: BigInt(r.value), data: r.data }, priv);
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

function homeUi(meta: string, state: State, note?: string) {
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
      <Button name="scan">Scan for payments</Button>
      {note ? <Text>{note}</Text> : null}
      {state.found.length === 0 ? (
        <Text>No payments found yet.</Text>
      ) : (
        <Box>
          {state.found.map((f, i) => (
            <Box>
              <Row label={rowLabel(f)}>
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
  if (event.type === UserInputEventType.ButtonClickEvent && event.name?.startsWith('wd')) {
    const state = await getState();
    const name = event.name;
    if (/^wd-\d+$/u.test(name)) {
      const index = Number(name.slice(3));
      const f = state.found[index];
      if (!f) return;
      state.pending = { index };
      await refreshBalances(f);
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
  if (event.type === UserInputEventType.ButtonClickEvent && event.name === 'scan') {
    let note: string;
    try {
      const r = await scan();
      note = `Checked ${r.checked} announcements up to block ${r.upToBlock}.${r.done ? '' : ' More blocks left, press Scan again.'}`;
    } catch (e) {
      note = `Scan failed: ${(e as Error).message}`;
    }
    await snap.request({ method: 'snap_updateInterface', params: { id, ui: homeUi(keys.meta, await getState(), note) } });
    return;
  }
  if (event.type === UserInputEventType.FormSubmitEvent && event.name === 'link-form') {
    const v = (event.value ?? {}) as { amount?: string; note?: string };
    const amount = String(v.amount ?? '').trim();
    const state = await getState();
    let note: string | undefined;
    if (amount && !/^\d{1,6}(\.\d{1,18})?$/u.test(amount)) {
      note = 'Amount must be a number like 0.05';
    } else {
      state.link = payLink(keys.meta, { amount: amount || undefined, note: String(v.note ?? '').trim() || undefined });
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
      const p = (request.params ?? {}) as { amount?: string; note?: string };
      const amount = p.amount && /^\d{1,6}(\.\d{1,18})?$/u.test(String(p.amount)) ? String(p.amount) : undefined;
      const note = p.note ? String(p.note).slice(0, 140) : undefined;
      const out: Json = { schemeId: 1, metaAddress: metaUri(keys.meta), link: payLink(keys.meta, { amount, note }) };
      return out;
    }
    default:
      throw new MethodNotFoundError() as unknown as Error;
  }
};
