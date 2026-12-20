/**
 * Networks the snap scans and withdraws on. Same keys and ids as the eph.money /r chain picker (c=rh|arb|base, absent = Ethereum).
 * The ERC-5564 Announcer 0x55649E01... has the same bytecode on all four (checked on-chain 27 Nov 2026).
 * All reads go through MetaMask's own provider (endowment:ethereum-provider) after wallet_switchEthereumChain,
 * which only changes this snap's network, so no extra manifest permission or RPC URL is needed.
 */
export type FeeModel = 'l1' | 'arbitrum' | 'op';
export type ChainKey = 'eth' | 'rh' | 'arb' | 'base' | 'sepolia';
export type TokenInfo = { symbol: string; decimals: number };

export type ChainCfg = {
  key: ChainKey;
  id: number;
  hex: string;
  name: string;
  explorer: string;
  explorerName: string;
  /** first eth_getLogs block span to try (halved automatically when the RPC refuses it) */
  logRange: number;
  /** blocks scanned back from the head on the first scan of this chain */
  lookback: number;
  /** first block worth scanning (just before the first Announcement on this chain), or null */
  fromBlock: number | null;
  /** pause between getLogs pages, for rate-limited RPCs */
  pauseMs: number;
  fee: FeeModel;
  /** New-account state gas is live (EIP-8037 style; Sepolia: about 207k for ETH to a never-used address): plain transfers must be estimated. */
  stateGas?: boolean;
  /**
   * First block with EIP-7708 ETH transfer logs (Glamsterdam). From there every ETH transfer is a log, so the withdraw review
   * can list who sent ETH to a one-time address (H2 funder, H5 gas source). Missing = not active on this network yet.
   */
  ethTransferLogsFrom?: number;
  knownTokens: Record<string, TokenInfo>;
};

/** Inclusive eth_getLogs block-range ceiling (safely under Alchemy PAYG's 10,000-block cap). */
export const MAX_LOG_RANGE = 9_999;

export const CHAINS: readonly ChainCfg[] = Object.freeze([
  {
    key: 'eth', id: 1, hex: '0x1', name: 'Ethereum', explorer: 'https://etherscan.io', explorerName: 'Etherscan',
    logRange: 5_000, lookback: 50_000, fromBlock: null, pauseMs: 0, fee: 'l1',
    // Glamsterdam (mainnet not before mid-Jan 2027): ETH to a never-used address is about 204,600 gas. Estimate, do not hardcode 21,000. Safe today: estimate to a used EOA is still 21,000.
    stateGas: true,
    knownTokens: {
      '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', decimals: 6 },
      '0xdac17f958d2ee523a2206206994597c13d831ec7': { symbol: 'USDT', decimals: 6 },
    },
  },
  {
    // Arbitrum Orbit chain (ArbSys and ArbGasInfo precompiles answer), ETH for gas. First Announcement at block 16,159,684.
    key: 'rh', id: 4663, hex: '0x1237', name: 'Robinhood Chain', explorer: 'https://robinhoodchain.blockscout.com', explorerName: 'Blockscout',
    logRange: MAX_LOG_RANGE, lookback: 0, fromBlock: 16_159_000, pauseMs: 300, fee: 'arbitrum',
    knownTokens: {},
  },
  {
    key: 'arb', id: 42161, hex: '0xa4b1', name: 'Arbitrum One', explorer: 'https://arbiscan.io', explorerName: 'Arbiscan',
    logRange: MAX_LOG_RANGE, lookback: 14 * 345_600, fromBlock: null, pauseMs: 0, fee: 'arbitrum',
    knownTokens: {
      '0xaf88d065e77c8cc2239327c5edb3a432268e5831': { symbol: 'USDC', decimals: 6 },
      '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': { symbol: 'USDT0', decimals: 6 },
    },
  },
  {
    key: 'base', id: 8453, hex: '0x2105', name: 'Base', explorer: 'https://basescan.org', explorerName: 'Basescan',
    logRange: MAX_LOG_RANGE, lookback: 14 * 43_200, fromBlock: null, pauseMs: 0, fee: 'op',
    knownTokens: {
      '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': { symbol: 'USDC', decimals: 6 },
    },
  },
] as ChainCfg[]);

export const DEFAULT_CHAIN = CHAINS[0] as ChainCfg;

/**
 * Sepolia, for ERC-8441 scheme 3 tests. Not in CHAINS, so the scheme 1 scan, the pay link picker and
 * chainByKey are unchanged. Same Announcer 0x55649E01... MetaMask ships Sepolia as a built-in test network.
 */
export const SEPOLIA: ChainCfg = Object.freeze({
  key: 'sepolia', id: 11155111, hex: '0xaa36a7', name: 'Sepolia', explorer: 'https://sepolia.etherscan.io', explorerName: 'Etherscan',
  logRange: MAX_LOG_RANGE, lookback: 30 * 7_200, fromBlock: null, pauseMs: 0, fee: 'l1', stateGas: true,
  ethTransferLogsFrom: 11_856_337, // Glamsterdam on Sepolia, 6 Oct 2026 (EIP-7773)
  knownTokens: {},
}) as ChainCfg;
/**
 * Networks scanned for schemeId 3 announcements. Since 0.7.0 scheme 3 is the default receive address, so it is scanned on
 * every network the snap supports (same canonical Announcer), plus Sepolia for tests.
 */
export const PQ_CHAINS: readonly ChainCfg[] = Object.freeze([...CHAINS, SEPOLIA]);
export const MIN_LOG_RANGE = 500;

/**
 * Blocks in about one day, per network. The H2/H5 funding search looks this far either side of an announcement. A fixed 7,200
 * blocks is a day on Ethereum but only 4 hours on Base and 30 minutes on Arbitrum (report 0xbrian111, 15 Dec 2026).
 */
export const BLOCKS_PER_DAY: Readonly<Record<string, number>> = Object.freeze({ eth: 7_200, sepolia: 7_200, base: 43_200, arb: 345_600, rh: 345_600 });
export function paymentWindowBlocks(c: { key: string }): number {
  return BLOCKS_PER_DAY[c.key] ?? 7_200;
}

export function chainById(id: number | bigint | null | undefined): ChainCfg | undefined {
  if (id === null || id === undefined) return undefined;
  return [...CHAINS, ...PQ_CHAINS].find((c) => BigInt(c.id) === BigInt(id));
}

/** Same aliases as eph.money /r: rh, robinhood, 4663; arb, arbitrum, 42161; base, 8453; eth, ethereum, 1. Unknown -> undefined. */
export function chainByKey(k: unknown): ChainCfg | undefined {
  const s = String(k ?? '').trim().toLowerCase();
  const alias: Record<string, ChainKey> = { eth: 'eth', ethereum: 'eth', '1': 'eth', rh: 'rh', robinhood: 'rh', '4663': 'rh', arb: 'arb', arbitrum: 'arb', '42161': 'arb', base: 'base', '8453': 'base' };
  const key = alias[s];
  return key ? CHAINS.find((c) => c.key === key) : undefined;
}

/** Payments stored before 0.3 have no chainId: they were all on Ethereum. */
export const chainOf = (f: { chainId?: number }) => chainById(f.chainId ?? 1) ?? DEFAULT_CHAIN;

export const txUrl = (c: ChainCfg, hash: string) => `${c.explorer}/tx/${hash}`;

/** First block of a fresh scan on this chain. */
export function startBlock(c: ChainCfg, head: number) {
  const byLookback = c.lookback > 0 ? Math.max(0, head - c.lookback) : 0;
  return Math.max(c.fromBlock ?? 0, byLookback);
}

/** Errors from eth_getLogs that mean "ask for a smaller block range". */
export function isRangeError(e: unknown) {
  const m = String((e as { message?: unknown })?.message ?? e).toLowerCase();
  return /range|too many|limit|exceed|10000|response size|query returned more|timeout|timed out/u.test(m) && !isRateLimit(e);
}
export function isRateLimit(e: unknown) {
  const err = e as { code?: unknown; message?: unknown };
  const m = String(err?.message ?? e).toLowerCase();
  return err?.code === 429 || /429|rate limit|too many requests|rate-limit/u.test(m);
}
