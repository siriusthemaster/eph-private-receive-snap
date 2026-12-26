/**
 * Regression tests (26 Dec 2026): odd-length hex, BigInt strings without 0x, failure propagation in
 * the batched account-facts reads, and await on the Lock button. Offline.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';

import { readPqAccountFacts } from './accountfacts';
import { RpcNullResponseError, requireBlockNumber, requireHexCode, requireHexQuantity } from './rpcguard';
import { keysFromStored } from './sigkeys';
import { parseMetaAddress } from './stealth';
import { mockWallet, setupAndUnlock } from './testkit';
import { decodeSignedTx1559, signTx1559 } from './tx';

const PRIV = new Uint8Array(32).fill(7);
const KEY_HEX = '0x' + '11'.repeat(32);

describe('odd-length hex is rejected, never padded or truncated', () => {
  it('requireHexCode rejects odd-length bytecode', () => {
    expect(requireHexCode('0x6000')).toBe('0x6000');
    for (const bad of ['0x0', '0x600', '0xabc']) expect(() => requireHexCode(bad)).toThrow(RpcNullResponseError);
  });

  it('keysFromStored rejects stored key material that lost a nibble', () => {
    expect(() => keysFromStored(KEY_HEX, KEY_HEX)).not.toThrow();
    expect(() => keysFromStored(KEY_HEX.slice(0, -1), KEY_HEX)).toThrow();
    expect(() => keysFromStored(KEY_HEX, KEY_HEX + 'a')).toThrow();
  });

  it('parseMetaAddress rejects a meta-address with an odd number of hex digits', () => {
    const meta = '0x' + '02' + '11'.repeat(32) + '03' + '22'.repeat(32);
    expect(() => parseMetaAddress(meta.slice(0, -1))).toThrow(/66 bytes/);
  });

  it('decodeSignedTx1559 rejects an odd-length raw transaction', () => {
    const raw = signTx1559(
      { chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 21000n, to: '0x' + '33'.repeat(20), value: 5n, data: '0x' },
      PRIV,
    );
    expect(decodeSignedTx1559(raw).tx.value).toBe(5n);
    expect(() => decodeSignedTx1559(raw.slice(0, -1))).toThrow();
  });

  it('signTx1559 rejects an odd-length recipient or calldata instead of padding it', () => {
    const base = { chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 21000n, value: 5n, data: '0x' };
    expect(() => signTx1559({ ...base, to: '0x' + '33'.repeat(19) + '3' }, PRIV)).toThrow();
    expect(() => signTx1559({ ...base, to: '0x' + '33'.repeat(20), data: '0xabc' }, PRIV)).toThrow();
  });
});

describe('BigInt strings without 0x are rejected by the RPC guards', () => {
  it.each(['10', 'ff', '16', ''])('requireHexQuantity(%j) and requireBlockNumber(%j) throw', (s) => {
    expect(() => requireHexQuantity(s)).toThrow(RpcNullResponseError);
    expect(() => requireBlockNumber(s)).toThrow(RpcNullResponseError);
  });

  it('0x-prefixed quantities decode as hex', () => {
    expect(requireHexQuantity('0x10')).toBe(16n);
    expect(requireBlockNumber('0x10')).toBe(16);
  });
});

type Entry = { method: string; params: unknown[]; result: unknown };
const V = JSON.parse(readFileSync(join(__dirname, '..', 'test-fixtures', 'account-facts-anvil.json'), 'utf8')) as {
  accounts: Record<string, string>;
  log: Entry[];
};

function replay(failSelector?: string) {
  return {
    async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
      const hit = V.log.find((e) => e.method === method && JSON.stringify(e.params).toLowerCase() === JSON.stringify(params).toLowerCase());
      if (!hit) throw new Error(`no recorded answer for ${method}`);
      if (method === 'eth_call' && failSelector && String((params[0] as { data: string }).data).toLowerCase().startsWith(failSelector)) {
        throw new Error('execution reverted');
      }
      if (hit.result && typeof hit.result === 'object' && 'error' in (hit.result as object)) throw new Error(String((hit.result as { error: unknown }).error));
      return hit.result;
    },
  };
}

describe('a failed leg of the batched account-facts reads is never reported as stated facts', () => {
  it('baseline: the recorded pqOnly account is post-quantum-only with facts', async () => {
    const r = await readPqAccountFacts(replay(), V.accounts.pqOnly!);
    expect(r.label).toBe('post-quantum-only');
    expect(r.facts).not.toBeNull();
  });

  it.each(['0x77a63be1', '0x928e4ecc', '0x8fa2cb94', '0xe0e48eac', '0xc071fd56', '0xa2dd0fff'])(
    'fact call %s failing drops the facts and never yields post-quantum-only',
    async (selector) => {
      const r = await readPqAccountFacts(replay(selector), V.accounts.pqOnly!);
      expect(r.facts).toBeNull();
      expect(r.label).not.toBe('post-quantum-only');
      expect(r.spendingPostQuantum).toBe(false);
    },
  );
});

describe('Lock is awaited before the locked screen is shown', () => {
  const text = (x: unknown) => JSON.stringify(x).toLowerCase();

  it('the Lock handler awaits lock() before rendering the locked screen', () => {
    const src = readFileSync(join(__dirname, 'index.tsx'), 'utf8');
    const at = src.indexOf("event.name === 'lock'");
    expect(at).toBeGreaterThan(0);
    const body = src.slice(at, at + 200);
    expect(body).toMatch(/await lock\(\)/);
    expect(body.indexOf('await lock()')).toBeLessThan(body.indexOf('lockedUi()'));
  });

  it('after Lock returns, a fresh home page is locked and stays locked', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    await setupAndUnlock(snap);
    const home = await snap.onHomePage();
    expect(text(home.getInterface().content)).toContain('lock');
    await home.getInterface().clickElement('lock');
    expect(text(home.getInterface().content)).toContain('locked');
    const again = await snap.onHomePage();
    const t = text(again.getInterface().content);
    expect(t).toContain('unlock');
    expect(t).not.toContain('"name":"scan"');
  });
});
