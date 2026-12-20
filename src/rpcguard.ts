/**
 * Fail-closed JSON-RPC response guards (modeled on z0r0z/tacit#453).
 *
 * Public and wallet-injected RPCs occasionally return `null`, `undefined`, or
 * non-array payloads under load or pruning. Coercing `null` to `[]` or `"0x"`
 * silently skips payments, advances scan cursors, or misclassifies a contract
 * as an EOA. Every reader here throws `RpcNullResponseError` instead.
 */

export class RpcNullResponseError extends Error {
  constructor(
    public readonly method: string,
    detail: string,
  ) {
    super(`${method} returned invalid/null RPC response: ${detail}`);
    this.name = 'RpcNullResponseError';
  }
}

const HEX_RE = /^0x[0-9a-fA-F]*$/u;
const HEX_QTY_RE = /^0x[0-9a-fA-F]+$/u;

/** Require an array result from `eth_getLogs`. Never coerces `null` or `undefined` to `[]`. */
export function requireLogsArray<T = any>(raw: unknown, method = 'eth_getLogs'): T[] {
  if (!Array.isArray(raw)) {
    throw new RpcNullResponseError(method, raw === null ? 'null' : typeof raw);
  }
  return raw as T[];
}

/** Require a valid hex block number from `eth_blockNumber`. Rejects `null`, `undefined`, and `NaN`. */
export function requireBlockNumber(raw: unknown, method = 'eth_blockNumber'): number {
  if (typeof raw !== 'string' || !HEX_QTY_RE.test(raw)) {
    throw new RpcNullResponseError(method, raw === null ? 'null' : String(raw));
  }
  const n = Number.parseInt(raw, 16);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RpcNullResponseError(method, `out-of-range block number ${raw}`);
  }
  return n;
}

/** Require a valid 0x-prefixed even-length hex bytecode string from `eth_getCode`. Never coerces `null` to `"0x"`. */
export function requireHexCode(raw: unknown, method = 'eth_getCode'): string {
  if (typeof raw !== 'string' || !HEX_RE.test(raw) || raw.length % 2 !== 0) {
    throw new RpcNullResponseError(method, raw === null ? 'null' : typeof raw);
  }
  return raw.toLowerCase();
}

/** Require a valid 0x-prefixed hex quantity (balance, call result, etc.). Rejects `null` / `undefined`. */
export function requireHexQuantity(raw: unknown, method = 'eth_call'): bigint {
  if (typeof raw !== 'string' || !HEX_QTY_RE.test(raw)) {
    throw new RpcNullResponseError(method, raw === null ? 'null' : typeof raw);
  }
  return BigInt(raw);
}
