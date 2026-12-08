import { describe, expect, it } from '@jest/globals';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

import { DEFAULT_PQ_VERIFIER_FLAGS, localPqVerifier, precompilePqVerifier, selectPqVerifier, SNAP_EIP8288_PRECOMPILE, type PqVerifyInput } from './pqverifier';

const kp = ml_dsa44.keygen(new Uint8Array(32).fill(3));
const message = new TextEncoder().encode('ephemeral sweep 1');
const good: PqVerifyInput = { scheme: 'ML-DSA-44', publicKey: kp.publicKey, message, signature: ml_dsa44.sign(message, kp.secretKey) };
const bad: PqVerifyInput = { ...good, message: new TextEncoder().encode('other') };
const ADDR = '0x0000000000000000000000000000000000000012';
const word = (v: number) => `0x${v.toString(16).padStart(64, '0')}`;
const provider = (answer: () => unknown) => {
  const calls: string[] = [];
  return { calls, request: async ({ method }: { method: string }) => { calls.push(method); if (method === 'eth_getCode') return '0x'; const a = answer(); if (a instanceof Error) throw a; return a; } };
};

describe('snap PQ verifier (EIP-8288 / leanPCS ready, flag off)', () => {
  it('flags are off in this build', () => {
    expect(SNAP_EIP8288_PRECOMPILE).toBe(false);
    expect(DEFAULT_PQ_VERIFIER_FLAGS.eip8288Precompile).toBe(false);
    expect(selectPqVerifier({ precompile: { provider: provider(() => word(1)), address: ADDR, schemes: ['ML-DSA-44'] } })).toBe(localPqVerifier);
  });

  it('local path', async () => {
    expect((await localPqVerifier.verify(good)).valid).toBe(true);
    expect((await localPqVerifier.verify(bad)).valid).toBe(false);
  });

  it('flag on: precompile answers, falls back on revert, throws on disagreement', async () => {
    const ok = precompilePqVerifier({ provider: provider(() => word(1)), address: ADDR, schemes: ['ML-DSA-44'] }, { flags: { eip8288Precompile: true } });
    expect(await ok.verify(good)).toEqual({ valid: true, path: 'precompile' });
    await expect(ok.verify(bad)).rejects.toThrow(/disagreement/);
    const reverting = precompilePqVerifier({ provider: provider(() => new Error('revert')), address: ADDR, schemes: ['ML-DSA-44'] }, { flags: { eip8288Precompile: true } });
    expect(await reverting.verify(good)).toEqual({ valid: true, path: 'local', fallbackReason: 'call-failed' });
  });

  it('flag off never touches the provider', async () => {
    const p = provider(() => word(1));
    const v = precompilePqVerifier({ provider: p, address: ADDR, schemes: ['ML-DSA-44'] });
    expect((await v.verify(good)).fallbackReason).toBe('flag-off');
    expect(p.calls).toEqual([]);
  });
});
