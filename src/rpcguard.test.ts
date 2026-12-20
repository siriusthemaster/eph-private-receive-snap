import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';

import { readPqAccountFacts } from './accountfacts';
import {
  RpcNullResponseError,
  requireBlockNumber,
  requireHexCode,
  requireHexQuantity,
  requireLogsArray,
} from './rpcguard';
import { mockWallet, setupAndUnlock, trackChain } from './testkit';

describe('fail-closed RPC null guard (z0r0z/tacit#453 pattern)', () => {
  it('requireLogsArray rejects null, undefined, and non-arrays', () => {
    expect(requireLogsArray([])).toEqual([]);
    expect(() => requireLogsArray(null)).toThrow(RpcNullResponseError);
    expect(() => requireLogsArray(undefined)).toThrow(RpcNullResponseError);
    expect(() => requireLogsArray({})).toThrow(RpcNullResponseError);
    expect(() => requireLogsArray('0x')).toThrow(RpcNullResponseError);
  });

  it('requireBlockNumber rejects null, undefined, empty hex, and non-hex', () => {
    expect(requireBlockNumber('0x0')).toBe(0);
    expect(requireBlockNumber('0x10')).toBe(16);
    expect(() => requireBlockNumber(null)).toThrow(RpcNullResponseError);
    expect(() => requireBlockNumber(undefined)).toThrow(RpcNullResponseError);
    expect(() => requireBlockNumber('0x')).toThrow(RpcNullResponseError);
    expect(() => requireBlockNumber('not-hex')).toThrow(RpcNullResponseError);
  });

  it('requireHexCode rejects null and undefined instead of coercing to EOA 0x', () => {
    expect(requireHexCode('0x')).toBe('0x');
    expect(requireHexCode('0x6000')).toBe('0x6000');
    expect(() => requireHexCode(null)).toThrow(RpcNullResponseError);
    expect(() => requireHexCode(undefined)).toThrow(RpcNullResponseError);
    expect(() => requireHexCode('0xabc')).toThrow(RpcNullResponseError);
  });

  it('requireHexQuantity rejects null and non-hex', () => {
    expect(requireHexQuantity('0x0')).toBe(0n);
    expect(requireHexQuantity('0xde0b6b3a7640000')).toBe(1000000000000000000n);
    expect(() => requireHexQuantity(null)).toThrow(RpcNullResponseError);
    expect(() => requireHexQuantity(undefined)).toThrow(RpcNullResponseError);
    expect(() => requireHexQuantity('0x')).toThrow(RpcNullResponseError);
  });

  it('readPqAccountFacts fails closed when eth_getCode returns null', async () => {
    const provider = {
      request: async () => null,
    };
    await expect(
      readPqAccountFacts(provider, '0x1111111111111111111111111111111111111111'),
    ).rejects.toThrow(RpcNullResponseError);
  });

  it('Snap UI scan fails closed on null eth_getLogs: surfaces error instead of silently claiming up to date', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    trackChain(snap);
    snap.mockJsonRpc((req: any) => {
      if (req.method === 'eth_blockNumber') return '0x10000';
      if (req.method === 'eth_getLogs') return null;
      return undefined;
    });
    await setupAndUnlock(snap);
    const home = await snap.onHomePage();
    const ui = (home as any).getInterface();
    await ui.clickElement('scan');
    const rendered = JSON.stringify(await (home as any).getInterface());
    expect(rendered).toMatch(/null RPC response/i);
  });
});
