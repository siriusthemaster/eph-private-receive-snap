/**
 * Withdraw planning: amounts, gas and the receive-side safety checks (Kohaku issue #324, H1 to H5).
 * Pure functions, no network. index.tsx feeds them chain data and signs inside the snap.
 */
export const ERC20_TRANSFER = 'a9059cbb';
export const ERC20_BALANCE_OF = '70a08231';
export const ERC20_DECIMALS = '313ce567';
export const ETH_TRANSFER_GAS = 21_000n;
/** Fallback when eth_estimateGas fails on a stateGas chain (Ethereum after Glamsterdam, Sepolia now). Above the measured 204,600 for ETH to a never-used address. */
export const ETH_STATE_GAS_FALLBACK = 210_000n;
/** Fallback when eth_estimateGas fails for an ERC-20 transfer. Above the measured 151,868 for a first USDC transfer to a new holder after Glamsterdam. Was 65,000, which would revert. */
export const TOKEN_TRANSFER_GAS_FALLBACK = 160_000n;
export const GLAMSTERDAM_FEE_NOTE =
  "The first payment or withdraw to a never-used address may cost more after Ethereum's Glamsterdam upgrade (about 10x for ETH, about 2.4x for a first USDC transfer). Transfers to an address that already has a balance stay at today's cost. This is a network change, not a product fee.";
export const KNOWN_TOKENS: Record<string, { symbol: string; decimals: number }> = {
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', decimals: 6 },
  '0xdac17f958d2ee523a2206206994597c13d831ec7': { symbol: 'USDT', decimals: 6 },
};

const pad32 = (h: string) => h.replace(/^0x/iu, '').toLowerCase().padStart(64, '0');
export const isAddress = (a: string) => /^0x[0-9a-fA-F]{40}$/u.test(String(a ?? '').trim());

export function encodeTransfer(to: string, amount: bigint) {
  return `0x${ERC20_TRANSFER}${pad32(to)}${pad32(amount.toString(16))}`;
}
export function encodeBalanceOf(owner: string) {
  return `0x${ERC20_BALANCE_OF}${pad32(owner)}`;
}

/** One gas price for both fee fields: the effective price is exactly this, so an ETH sweep leaves no dust. */
export function pickGasPrice(baseFee: bigint, priority: bigint) {
  const tip = priority > 0n ? priority : 10n ** 8n; // 0.1 gwei floor
  return (baseFee * 5n) / 4n + tip; // 25% headroom over the current base fee, standard tip (H4: no custom fingerprint)
}

export type Check = { level: 'block' | 'warn'; code: string; text: string };

export function safetyChecks(p: {
  to: string;
  payer: string | null; // Announcer caller / payer of this payment
  ownStealthAddresses: string[];
  pastDestinations: string[];
  receivedSecondsAgo: number | null;
}): Check[] {
  const to = p.to.toLowerCase();
  const out: Check[] = [];
  if (p.payer && to === p.payer.toLowerCase()) out.push({ level: 'block', code: 'H2', text: 'This is the address that paid you. Sending back links the payment to you.' });
  if (p.ownStealthAddresses.some((a) => a.toLowerCase() === to)) out.push({ level: 'block', code: 'H3', text: 'This is another of your one-time addresses. Collecting them in one place links them.' });
  if (p.pastDestinations.some((a) => a.toLowerCase() === to)) out.push({ level: 'warn', code: 'H3', text: 'You already withdrew to this address. Each reuse links more payments together.' });
  if (p.receivedSecondsAgo !== null && p.receivedSecondsAgo < 3600) out.push({ level: 'warn', code: 'T1', text: 'Received less than an hour ago. Waiting longer makes timing links weaker.' });
  out.push({ level: 'warn', code: 'H1', text: 'Do not withdraw to your main wallet or any wallet people know is yours.' });
  return out;
}

export type Plan =
  | { ok: true; kind: 'eth'; value: bigint; gasLimit: bigint; gasPrice: bigint; fee: bigint; data: '0x'; txTo: string }
  | { ok: true; kind: 'token'; token: string; amount: bigint; gasLimit: bigint; gasPrice: bigint; fee: bigint; data: string; txTo: string; value: 0n }
  | { ok: false; reason: string; needWei?: bigint };

/** extraFee: fee paid outside gasLimit * gasPrice (OP-stack L1 data fee reserve). 0 on Ethereum and Arbitrum chains. */
export function planEth(balanceWei: bigint, gasPrice: bigint, gasLimit = ETH_TRANSFER_GAS, extraFee = 0n): Plan {
  const fee = gasLimit * gasPrice + extraFee;
  if (balanceWei <= fee) return { ok: false, reason: 'Not enough ETH on this address to pay the network fee.', needWei: fee - balanceWei };
  return { ok: true, kind: 'eth', value: balanceWei - fee, gasLimit, gasPrice, fee, data: '0x', txTo: '' };
}

export function planToken(token: string, to: string, tokenBalance: bigint, ethBalance: bigint, gasPrice: bigint, gasLimit = TOKEN_TRANSFER_GAS_FALLBACK, extraFee = 0n): Plan {
  if (tokenBalance <= 0n) return { ok: false, reason: 'No token balance on this address.' };
  const fee = gasLimit * gasPrice + extraFee;
  if (ethBalance < fee) {
    return {
      ok: false,
      needWei: fee - ethBalance,
      reason: 'This address has no ETH for the network fee. Do not top it up from a wallet linked to you (H5). Send the fee from a fresh wallet or another exchange withdrawal, then try again.',
    };
  }
  return { ok: true, kind: 'token', token, amount: tokenBalance, gasLimit, gasPrice, fee, data: encodeTransfer(to, tokenBalance), txTo: token, value: 0n };
}

/** Largest token decimals() value the snap trusts. Real ERC-20s use at most 36; anything else is a broken or hostile token. */
export const MAX_TOKEN_DECIMALS = 36;

/** True for a decimals() value that is safe to store and to pass to formatUnits (an integer from 0 to 36). */
export function isSaneDecimals(d: unknown): d is number {
  return typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= MAX_TOKEN_DECIMALS;
}

export function formatUnits(v: bigint, decimals: number, maxFrac = 6) {
  // Never throw on a hostile decimals value: show the raw base units instead (the home page renders every stored payment).
  if (!isSaneDecimals(decimals)) return `${v} (raw units)`;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/u, '');
  return `${whole}${frac ? `.${frac}` : ''}`;
}

/** Fee caps per network fee model. */
export type FeeCaps = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };
export function feeCaps(model: 'l1' | 'arbitrum' | 'op', baseFee: bigint, priority: bigint): FeeCaps {
  if (model === 'arbitrum') {
    // Arbitrum chains ignore the tip and charge the base fee. 2x headroom so a base fee rise does not strand the tx; the unused part stays as dust.
    const b = baseFee > 0n ? baseFee : 10n ** 7n; // 0.01 gwei floor (Arbitrum minimum base fee)
    return { maxFeePerGas: b * 2n, maxPriorityFeePerGas: 0n };
  }
  const p = pickGasPrice(baseFee, priority);
  return { maxFeePerGas: p, maxPriorityFeePerGas: p }; // fee == tip cap: effective price is exactly p, the ETH sweep leaves no dust
}

/** Gas limit from an estimate: a plain 21000 transfer stays at 21000; anything else gets 20% headroom. Do not use this on stateGas chains (use the estimate as is, or ETH_STATE_GAS_FALLBACK). */
export function gasFromEstimate(estimate: bigint) {
  return estimate === ETH_TRANSFER_GAS ? estimate : (estimate * 6n) / 5n;
}

/** OP-stack GasPriceOracle (Base). */
export const OP_GAS_ORACLE = '0x420000000000000000000000000000000000000F';
/** getL1FeeUpperBound(uint256 unsignedTxSize), Fjord and later. */
export function encodeL1FeeUpperBound(unsignedTxSize: number) {
  return `0xf1c7a58b${pad32(unsignedTxSize.toString(16))}`;
}
export const L1_FEE_FALLBACK = 10n ** 13n; // 0.00001 ETH if the oracle cannot be read
/** L1 data fee reserve: 2x the oracle bound plus 1 gwei, same rule as eph.money /r-scan. */
export const l1Reserve = (l1Fee: bigint) => l1Fee * 2n + 10n ** 9n;

/* ---------------------------------------------------------------------------------------------------------------------
 * Bug bounty 9 Dec 2026: destination checks, H2 against the funder, and H5 (where the ETH for gas came from).
 * Same rules as the beta web client (ephemeral-client src/lib/guards.ts), fed by what the snap can read through
 * MetaMask's own provider.
 * ------------------------------------------------------------------------------------------------------------------- */

/** ERC-20 / EIP-7708 Transfer(address,address,uint256). */
export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
/** EIP-7708: every ETH transfer with a value is logged as a Transfer emitted by this address. A contract cannot emit from it. */
export const SYSTEM_ADDRESS = '0xfffffffffffffffffffffffffffffffffffffffe';

const ALIAS_OFFSET = 0x1111000000000000000000000000000000001111n;
const U160 = 1n << 160n;
/** The L1 address behind an OP-stack / Arbitrum L2 alias (address minus 0x1111...1111). */
export const l1Of = (a: string): string => `0x${((BigInt(a) - ALIAS_OFFSET + U160) % U160).toString(16).padStart(40, '0')}`;

/** Destinations nothing ever comes back from (same list as the web client). Lowercase keys. */
export const UNSPENDABLE: ReadonlyMap<string, string> = new Map([
  ['0x0000000000000000000000000000000000000000', 'the zero address'],
  ['0x000000000000000000000000000000000000dead', 'the 0x...dEaD burn address'],
  ['0x55649e01b5df198d18d95b5cc5051630cfd45564', 'the ERC-5564 Announcer contract'],
  ['0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538', 'the ERC-6538 Registry contract'],
  ...Array.from({ length: 0x11 }, (_, i): [string, string] => {
    const n = (i + 1).toString(16).padStart(2, '0');
    return [`0x${'0'.repeat(38)}${n}`, `the precompile 0x...${n}`];
  }),
  ['0x0000000000000000000000000000000000000100', 'the P256VERIFY precompile 0x...0100'],
  ['0xfffffffffffffffffffffffffffffffffffffffe', 'the system address 0xff...fe'],
  ['0x000f3df6d732807ef1319fb7b8bb8522d0beac02', 'the EIP-4788 beacon roots contract'],
  ['0x0000f90827f1c53a10cb7a02335b175320002935', 'the EIP-2935 block hash history contract'],
]);

/** Why a destination is one nothing comes back from (the list above or the L2 alias of an entry), or undefined. */
export function unspendableName(a: string): string | undefined {
  const k = String(a ?? '').trim().toLowerCase();
  const plain = UNSPENDABLE.get(k);
  if (plain || !/^0x[0-9a-f]{40}$/u.test(k)) return plain;
  const of = UNSPENDABLE.get(l1Of(k));
  return of ? `the L2 alias of ${of}` : undefined;
}

/**
 * Destination check before any review: a burn address, a precompile, a system contract, or (for a token withdrawal) the token
 * contract itself. Returns the message to show, or null when the destination is fine. Nothing is signed when this returns text.
 */
export function destinationBlock(to: string, tokenWithdrawn: string | null): string | null {
  const name = unspendableName(to);
  if (name) return `That is ${name}. Funds sent there are lost for good. Nothing was sent.`;
  if (tokenWithdrawn && String(to).trim().toLowerCase() === tokenWithdrawn.toLowerCase()) {
    return 'That is the token contract itself. Tokens sent there are stuck for good. Nothing was sent.';
  }
  return null;
}

const sameAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** True when a and b are the same address, also when one is the L2 alias of the other. */
export function linkedAddr(a: string, b: string): boolean {
  if (!/^0x[0-9a-fA-F]{40}$/u.test(a) || !/^0x[0-9a-fA-F]{40}$/u.test(b)) return false;
  return sameAddr(a, b) || sameAddr(l1Of(a), b) || sameAddr(a, l1Of(b));
}

/** What the snap read about who paid this payment in and who sent ETH to its one-time address. */
export type FundingEvidence = {
  /** Addresses that put the payment itself there: token Transfer senders, ETH payment senders, and the senders of their transactions. */
  funders: string[];
  /** False when a read needed for the funders failed (RPC error). */
  fundersRead: boolean;
  /** True when the transfer that brought the payment in was found on chain (not only the announcement). */
  funderFound: boolean;
  /** Senders of ETH that is not the payment itself (gas top-ups), with the senders of their transactions. */
  gasFrom: string[];
  /**
   * ok: every ETH transfer to the address was read (EIP-7708 logs). failed: that read failed.
   * unavailable: the network does not log plain ETH transfers yet, so gas senders cannot be listed.
   */
  gasRead: 'ok' | 'failed' | 'unavailable';
  /** unavailable only: ETH on the address that the payment itself does not explain. */
  unexplainedEth?: bigint;
  /** Gas senders that have a stealth meta-address in the ERC-6538 registry; null when that read failed. */
  registeredGasFrom: string[] | null;
};

/** A wallet tied to the user, and why. */
export type Linked = { address: string; why: string };
export const WHY_KEY_WALLET = 'your key wallet';
export const WHY_SHARED_WALLET = 'a wallet you shared with the snap';

export const H1_KEY_WALLET = 'This is your key wallet or a wallet you shared with the snap. Withdrawing there links this payment to you (H1).';
export const H1_REGISTERED = 'This address has registered stealth keys in the ERC-6538 registry, so it is publicly known as yours or as a receiver (H1). Use a fresh address.';
export const H1_REGISTRY_UNREAD = 'Could not read the ERC-6538 registry for this address, so the snap cannot tell whether it is a known receiver (H1). Check it yourself.';

/**
 * H1 against the destination (0.8.2, report saepulambri, 15 Dec 2026): the key wallet and any wallet shared with the snap block,
 * and so does an address that registered stealth keys. An unreadable registry only warns.
 */
export function destinationLinkChecks(p: { to: string; linked: Linked[]; registered: boolean | null }): Check[] {
  const out: Check[] = [];
  if (p.linked.some((l) => (l.why === WHY_KEY_WALLET || l.why === WHY_SHARED_WALLET) && linkedAddr(l.address, p.to))) out.push({ level: 'block', code: 'H1', text: H1_KEY_WALLET });
  if (p.registered === true) out.push({ level: 'block', code: 'H1', text: H1_REGISTERED });
  else if (p.registered === null) out.push({ level: 'warn', code: 'H1', text: H1_REGISTRY_UNREAD });
  return out;
}

export const H2_FUNDER = 'This address paid this payment in (another address announced it). Sending back links the payment to you.';
export const H2_UNREAD = 'Could not read who paid this payment in, so H2 cannot be checked. Nothing was sent, try again.';
export const H2_NOT_FOUND =
  'Only the address that announced this payment is known: the transfer that paid it in was not found. Do not send it back to whoever paid you.';
export const H5_UNREAD = 'Could not read where the ETH for gas on this address came from, so H5 cannot be checked. Nothing was sent, try again.';
export const H5_REGISTRY_UNREAD = 'Could not read the ERC-6538 registry for the wallet that sent the ETH for gas, so H5 cannot be checked. Nothing was sent, try again.';
export const H5_UNKNOWN =
  'This network does not log plain ETH transfers yet, so the snap cannot see where the ETH for gas on this address came from. If it came from a wallet linked to you, withdrawing the token links this payment to that wallet (H5).';

/**
 * Is one of the transfers into a one-time address plausibly the payment itself? A transfer of 1 wei (dust) must not count: it
 * would switch off the "funder not found" warning for whoever sent it (report 0xbrian111, 15 Dec 2026). A transfer counts when it
 * is at least half of what the address holds. With no known balance (0 or missing) any non-zero transfer counts, as before 0.8.2.
 */
export function fundingTransferFound(values: readonly bigint[], balance: bigint | null | undefined): boolean {
  const max = values.reduce((m, v) => (v > m ? v : m), 0n);
  if (max <= 0n) return false;
  if (balance === null || balance === undefined) return true;
  if (balance <= 0n) return false;
  return max * 2n >= balance;
}

/**
 * H2 against the funder and H5 for a token withdrawal. `linked` are wallets tied to the user (the key wallet, wallets shared
 * with the snap, other one-time addresses, past destinations); the destination itself always counts as linked for H5.
 */
export function fundingChecks(p: { to: string; tokenWithdrawal: boolean; ev: FundingEvidence; linked: Linked[] }): Check[] {
  const out: Check[] = [];
  const { to, ev } = p;
  if (!ev.fundersRead) out.push({ level: 'block', code: 'H2', text: H2_UNREAD });
  else if (ev.funders.some((a) => linkedAddr(a, to))) out.push({ level: 'block', code: 'H2', text: H2_FUNDER });
  else if (!ev.funderFound) out.push({ level: 'warn', code: 'H2', text: H2_NOT_FOUND });
  if (!p.tokenWithdrawal) return out;
  if (ev.gasRead === 'failed') {
    out.push({ level: 'block', code: 'H5', text: H5_UNREAD });
    return out;
  }
  if (ev.gasRead === 'unavailable') {
    if ((ev.unexplainedEth ?? 0n) > 0n) out.push({ level: 'warn', code: 'H5', text: H5_UNKNOWN });
    return out;
  }
  const linked: Linked[] = [...p.linked, { address: to, why: 'the destination itself' }];
  for (const g of ev.gasFrom) {
    const hit = linked.find((l) => linkedAddr(l.address, g));
    if (hit) {
      out.push({ level: 'block', code: 'H5', text: `The ETH for gas on this address came from ${hit.why} (${g}). Withdrawing the token links this payment to that wallet.` });
      return out;
    }
  }
  if (ev.registeredGasFrom === null && ev.gasFrom.length > 0) {
    out.push({ level: 'block', code: 'H5', text: H5_REGISTRY_UNREAD });
    return out;
  }
  const reg = (ev.registeredGasFrom ?? [])[0];
  if (reg) {
    out.push({ level: 'block', code: 'H5', text: `The ETH for gas on this address came from ${reg}, which has a stealth meta-address in the ERC-6538 registry. Withdrawing the token links this payment to that wallet.` });
  }
  return out;
}

/** One EIP-7708 ETH transfer log, or null for any other log. Only logs emitted by SYSTEM_ADDRESS count. */
export function parseEthTransferLog(l: { address?: string; topics?: string[]; data?: string; blockNumber?: string; transactionHash?: string } | null | undefined) {
  if (!l || String(l.address ?? '').toLowerCase() !== SYSTEM_ADDRESS) return null;
  const t = l.topics ?? [];
  if (t.length !== 3 || String(t[0]).toLowerCase() !== TRANSFER_TOPIC) return null;
  if (!/^0x[0-9a-fA-F]{64}$/u.test(String(l.data ?? ''))) return null;
  return { from: `0x${String(t[1]).slice(-40).toLowerCase()}`, value: BigInt(String(l.data)), block: Number(BigInt(String(l.blockNumber ?? '0x0'))), tx: String(l.transactionHash ?? '').toLowerCase() };
}

/** One ERC-20 Transfer log of `token` to `to`, or null. ERC-20 shape only: three topics, emitted by the token. */
export function parseTokenTransferLog(l: { address?: string; topics?: string[]; data?: string; transactionHash?: string } | null | undefined, token: string, to: string) {
  if (!l || String(l.address ?? '').toLowerCase() !== token.toLowerCase()) return null;
  const t = l.topics ?? [];
  if (t.length !== 3 || String(t[0]).toLowerCase() !== TRANSFER_TOPIC) return null;
  if (`0x${String(t[2]).slice(-40)}`.toLowerCase() !== to.toLowerCase()) return null;
  let value = 0n;
  try {
    const d = String(l.data ?? '0x');
    value = d === '0x' ? 0n : BigInt(d);
  } catch {
    value = 0n;
  }
  return { from: `0x${String(t[1]).slice(-40).toLowerCase()}`, tx: String(l.transactionHash ?? '').toLowerCase(), value };
}
