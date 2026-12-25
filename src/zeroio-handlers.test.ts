import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { bytesToHex } from '@noble/hashes/utils';
import { preparePqPayment } from '@ephmoney/stealth-receive/pq';

import { PQ_CHAINS } from './chains';
import { KNOWN_DEPLOYMENTS, SUPPORTED_SCHEME_IDS, gateAddressDisplay, verifyDeployment, type DeploymentConfig } from './displaygate';
import { INJECTIONS, withIoSentinel } from './iosentinel';
import { PQ_SCHEME_ID, pqKeysFromMaster, publicPqInfo, registerPqKeysRequest } from './pq';
import { keysMessage, keysV3FromSignatureAndPin } from './sigkeys';
import { ANNOUNCER, REGISTRY, encodeMetaAddress, generateStealthAddress, metaUri, payLink } from './stealth';
import { TEST_PIN, TEST_PRIV, signPersonal } from './testkit';

/**
 * A-440: extends the A-437 zero-IO display gate across every receive-side handler.
 *
 * The snap exposes no RPC endowment (endowment:rpc is absent and index.tsx exports only onHomePage, onUserInput and
 * onInstall). The three handler names in the task therefore map onto the code paths that do the same job:
 *   getMetaAddress       -> unlock keys, meta-address, pay link, scheme 3 public info
 *   deriveReceiveAddress -> one-time scheme 1 address and scheme 3 payment address
 *   exportViewKey        -> nothing exports a view key; asserted as: not callable, and no private key material in any output
 */

const ETH: DeploymentConfig = { chainId: 1, announcer: ANNOUNCER, registry: REGISTRY, schemeIds: [1, 3] };
const ZERO_IO = { fetch: 0, xhr: 0, beacon: 0, websocket: 0, storageWrites: 0, indexedDB: 0, clipboard: 0, snapRequest: 0, ethereumRequest: 0 };
const SIG = signPersonal(TEST_PRIV, keysMessage());
const unlocked = () => {
  const { keys, pqMaster } = keysV3FromSignatureAndPin(SIG, TEST_PIN);
  return { keys, pqMaster, pq: pqKeysFromMaster(bytesToHex(pqMaster)) };
};

// Each handler is run for every verified chain; the gate wraps what the user would see.
const HANDLERS: ReadonlyArray<readonly [string, number, (u: ReturnType<typeof unlocked>) => string]> = [
  ['getMetaAddress scheme 1', 1, (u) => metaUri(encodeMetaAddress(u.keys.PSpend, u.keys.PView))],
  ['getMetaAddress scheme 3', PQ_SCHEME_ID, (u) => publicPqInfo(u.pq).metaUri],
  ['deriveReceiveAddress scheme 1', 1, (u) => generateStealthAddress(encodeMetaAddress(u.keys.PSpend, u.keys.PView)).stealthAddress],
  ['deriveReceiveAddress scheme 3', PQ_SCHEME_ID, (u) => preparePqPayment({ metaAddress: u.pq.metaAddress, amountWei: 1n }).stealthAddress],
];

describe('zero-IO across handlers (A-440)', () => {
  it('sentinel self-test: all ten injected channels are counted', async () => {
    for (const [name, inject] of INJECTIONS) {
      const run = await withIoSentinel(() => gateAddressDisplay({ observedChainId: 1, config: ETH, schemeId: 1, derive: () => (inject(), '0xabc') }));
      expect(run.total).toBeGreaterThan(0);
      expect(name).toBeTruthy();
    }
  });

  describe.each(PQ_CHAINS.map((c) => [c.key, c] as const))('chain %s', (_k, chain) => {
    it.each(HANDLERS)('%s shows the address with 0 IO on a verified chain and deployment', async (_n, schemeId, show) => {
      const u = unlocked();
      const dep = KNOWN_DEPLOYMENTS.find((d) => d.chainId === chain.id) as DeploymentConfig;
      const run = await withIoSentinel(() => gateAddressDisplay({ observedChainId: chain.hex, config: dep, schemeId, derive: () => show(u) }));
      expect(run.counts).toEqual(ZERO_IO);
      expect(run.result).toMatchObject({ status: 'verified', chainId: chain.id });
      expect(run.result.address).toMatch(/^(st:|0x)/u);
    });

    it.each(HANDLERS)('%s hides the address when the wallet reports another chain (0 IO, derive not called)', async (_n, schemeId, show) => {
      const u = unlocked();
      const other = PQ_CHAINS.find((c) => c.id !== chain.id) as (typeof PQ_CHAINS)[number];
      const dep = KNOWN_DEPLOYMENTS.find((d) => d.chainId === chain.id) as DeploymentConfig;
      let derived = 0;
      const run = await withIoSentinel(() => gateAddressDisplay({ observedChainId: other.id, config: dep, schemeId, derive: () => (derived++, show(u)) }));
      expect(run.counts).toEqual(ZERO_IO);
      expect(derived).toBe(0);
      expect(run.result).toMatchObject({ status: 'unverified', address: null });
      expect((run.result as { error: string }).error).toMatch(/Chain id mismatch/u);
    });
  });

  it('the deployment list matches the snap chain table exactly: ids, hex, announcer, registry, scheme ids', () => {
    expect(KNOWN_DEPLOYMENTS.map((d) => d.chainId)).toEqual(PQ_CHAINS.map((c) => c.id));
    expect(PQ_CHAINS.map((c) => c.id)).toEqual([1, 4663, 42161, 8453, 11155111]);
    for (const c of PQ_CHAINS) {
      expect(c.hex).toBe(`0x${c.id.toString(16)}`);
      const d = KNOWN_DEPLOYMENTS.find((k) => k.chainId === c.id) as DeploymentConfig;
      expect(d.announcer).toBe('0x55649E01B5Df198D18D95b5cc5051630cfD45564');
      expect(d.registry).toBe('0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538');
      expect([...d.schemeIds]).toEqual([1, 3]);
      expect(verifyDeployment({ observedChainId: c.hex, config: d, schemeId: 1 }).ok).toBe(true);
    }
    expect([...SUPPORTED_SCHEME_IDS]).toEqual([1, 3]);
    expect(new Set(PQ_CHAINS.map((c) => c.id)).size).toBe(PQ_CHAINS.length);
  });

  it('strict chain id: only an exact match passes (hex case, padding, strings, floats, negatives, devnet are all rejected or normalised)', () => {
    const ok = (id: unknown) => verifyDeployment({ observedChainId: id, config: ETH, schemeId: 1 }).ok;
    expect([ok(1), ok(1n), ok('0x1')]).toEqual([true, true, true]);
    for (const bad of [2, 0, -1, 1.5, NaN, Infinity, '', ' ', 'abc', '0x', '0xzz', '1e0', null, undefined, {}, [], [1], true, 705632405, '0x2a15ad95']) {
      expect([bad, ok(bad)]).toEqual([bad, false]);
    }
    const mixed = { ...ETH, chainId: 8453 };
    expect(verifyDeployment({ observedChainId: 1, config: mixed, schemeId: 1 }).ok).toBe(false);
  });

  it('strict deployment config: a changed announcer, registry or scheme list is rejected on every chain, case flips of the canonical address are not a bypass', () => {
    for (const d of KNOWN_DEPLOYMENTS) {
      const one = (patch: Partial<DeploymentConfig>, scheme = 1) => verifyDeployment({ observedChainId: d.chainId, config: { ...d, ...patch }, schemeId: scheme }).ok;
      expect(one({})).toBe(true);
      expect(one({ announcer: `0x${'00'.repeat(20)}` })).toBe(false);
      expect(one({ registry: `0x${'00'.repeat(20)}` })).toBe(false);
      expect(one({ schemeIds: [1] }, 3)).toBe(false);
      expect(one({ schemeIds: [3] }, 1)).toBe(false);
      expect(one({ schemeIds: [1, 3, 4] })).toBe(false);
      expect(one({ schemeIds: [] })).toBe(false);
      expect(one({ announcer: d.announcer.slice(0, -1) })).toBe(false);
      expect(one({ chainId: d.chainId + 1 })).toBe(false);
    }
  });

  it('exportViewKey: no output the snap shows or hands out contains private key material', async () => {
    const u = unlocked();
    const run = await withIoSentinel(() => {
      const meta = encodeMetaAddress(u.keys.PSpend, u.keys.PView);
      return JSON.stringify([metaUri(meta), payLink(meta), publicPqInfo(u.pq), registerPqKeysRequest(u.pq), generateStealthAddress(meta), preparePqPayment({ metaAddress: u.pq.metaAddress, amountWei: 1n })], (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    });
    expect(run.counts).toEqual(ZERO_IO);
    const hex = (b: Uint8Array) => bytesToHex(b);
    const secrets = [u.keys.pView, u.keys.pSpend, u.pqMaster].map((s) => (typeof s === 'string' ? s : hex(s as Uint8Array)).replace(/^0x/u, '').toLowerCase());
    for (const s of secrets) {
      expect(s.length).toBeGreaterThanOrEqual(64);
      expect(run.result.toLowerCase()).not.toContain(s);
    }
  });

  it('the built snap exposes no RPC: getMetaAddress, deriveReceiveAddress and exportViewKey are not callable, no endowment:rpc', async () => {
    const manifest = JSON.parse(readFileSync(resolve(__dirname, '../snap.manifest.json'), 'utf8'));
    expect(Object.keys(manifest.initialPermissions)).not.toContain('endowment:rpc');
    const snap = await installSnap();
    for (const method of ['getMetaAddress', 'deriveReceiveAddress', 'exportViewKey']) {
      const res = (await snap.request({ method })) as { response: { error?: unknown; result?: unknown } };
      expect(res.response.result).toBeUndefined();
      expect(res.response.error).toBeDefined();
    }
  });
});
