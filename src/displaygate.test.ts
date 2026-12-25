import { describe, expect, it } from '@jest/globals';
import { bytesToHex } from '@noble/hashes/utils';
import { preparePqPayment } from '@ephmoney/stealth-receive/pq';

import { SEPOLIA } from './chains';
import { gateAddressDisplay, type DeploymentConfig } from './displaygate';
import { INJECTIONS, withIoSentinel } from './iosentinel';
import { PQ_SCHEME_ID, pqKeysFromMaster, publicPqInfo, registerPqKeysRequest } from './pq';
import { keysMessage, keysV3FromSignatureAndPin } from './sigkeys';
import { ANNOUNCER, REGISTRY, encodeMetaAddress, generateStealthAddress, metaUri, parseMetaAddress, payLink } from './stealth';
import { TEST_PIN, TEST_PRIV, signPersonal } from './testkit';

/**
 * A-437 (rule adopted from z0r0z/tacit PR 494): deriving or showing a stealth meta-address or a receive
 * address makes 0 outbound calls and 0 writes (fetch, XMLHttpRequest, sendBeacon, WebSocket,
 * localStorage, sessionStorage, IndexedDB, clipboard, snap.request incl. snap_manageState, and
 * ethereum.request), and the address is shown only when the chain id and the deployment config
 * (announcer, registry, scheme ids) are verified. Scheme 1 and ERC-8441 scheme 3.
 */

const ETH: DeploymentConfig = { chainId: 1, announcer: ANNOUNCER, registry: REGISTRY, schemeIds: [1, 3] };
const SEP: DeploymentConfig = { ...ETH, chainId: SEPOLIA.id };
const ZERO_IO = { fetch: 0, xhr: 0, beacon: 0, websocket: 0, storageWrites: 0, indexedDB: 0, clipboard: 0, snapRequest: 0, ethereumRequest: 0 };
// Signature made outside the sentinel: signing is the wallet's job, not part of derivation.
const SIG = signPersonal(TEST_PRIV, keysMessage());

describe('no-IO display gate (A-437)', () => {
  it('sentinel self-test: every injected call or write is counted, so the zero assertions can fail', async () => {
    for (const [name, inject] of INJECTIONS) {
      const run = await withIoSentinel(() => gateAddressDisplay({ observedChainId: 1, config: ETH, schemeId: 1, derive: () => (inject(), '0xabc') }));
      expect([name, run.total]).toEqual([name, name === 'snap_manageState' ? 2 : 1]);
    }
  });

  it('scheme 1 and scheme 3: unlock keys, meta-addresses, pay link and one-time addresses make 0 calls and 0 writes', async () => {
    const run = await withIoSentinel(() => {
      const { keys, pqMaster } = keysV3FromSignatureAndPin(SIG, TEST_PIN);
      const meta1 = encodeMetaAddress(keys.PSpend, keys.PView);
      parseMetaAddress(meta1);
      const uri1 = metaUri(meta1);
      const link = payLink(meta1);
      const pay1 = generateStealthAddress(meta1);
      const pq = pqKeysFromMaster(bytesToHex(pqMaster));
      const info = publicPqInfo(pq);
      const reg = registerPqKeysRequest(pq);
      const pay3 = preparePqPayment({ metaAddress: pq.metaAddress, amountWei: 1n });
      return {
        uri1,
        link,
        pay1,
        info,
        reg,
        pay3,
        shown1: gateAddressDisplay({ observedChainId: '0x1', config: ETH, schemeId: 1, derive: () => uri1 }),
        shownPay1: gateAddressDisplay({ observedChainId: 1n, config: ETH, schemeId: 1, derive: () => pay1.stealthAddress }),
        shown3: gateAddressDisplay({ observedChainId: SEPOLIA.hex, config: SEP, schemeId: PQ_SCHEME_ID, derive: () => info.metaUri }),
        shownPay3: gateAddressDisplay({ observedChainId: SEPOLIA.id, config: SEP, schemeId: PQ_SCHEME_ID, derive: () => pay3.stealthAddress }),
      };
    });
    expect(run.counts).toEqual(ZERO_IO);
    const r = run.result;
    expect(r.shown1).toMatchObject({ status: 'verified', chainId: 1, address: r.uri1 });
    expect(r.shownPay1.address).toBe(r.pay1.stealthAddress);
    expect(r.shown3).toMatchObject({ status: 'verified', chainId: SEPOLIA.id, address: r.info.metaUri });
    expect(r.shownPay3.address).toBe(r.pay3.stealthAddress);
    expect(r.reg.metaAddress).toBe(r.info.metaUri);
    expect(r.link).toContain(r.uri1.replace(/^st:eth:/u, '').slice(0, 20));
  });

  const UNVERIFIED: ReadonlyArray<readonly [string, unknown, unknown, number, RegExp]> = [
    ['no chain id from the wallet', null, ETH, 1, /Chain id not verified/u],
    ['garbage chain id', '0xzz', ETH, 3, /Chain id not verified/u],
    ['wallet on another chain', 8453, ETH, 3, /Chain id mismatch/u],
    ['chain without a verified deployment', 705632405, { ...ETH, chainId: 705632405 }, 3, /No verified deployment/u],
    ['swapped announcer', 1, { ...ETH, announcer: `0x${'12'.repeat(20)}` }, 1, /Announcer/u],
    ['swapped registry', SEPOLIA.id, { ...SEP, registry: `0x${'34'.repeat(20)}` }, 3, /Registry/u],
    ['scheme 3 not in config', 1, { ...ETH, schemeIds: [1] }, 3, /Scheme id 3/u],
    ['scheme 1 not in config', 1, { ...ETH, schemeIds: [3] }, 1, /Scheme id 1/u],
    ['unknown extra scheme id', 1, { ...ETH, schemeIds: [1, 2, 3] }, 1, /Scheme id 2/u],
    ['config missing', 1, null, 3, /config missing/u],
    ['malformed announcer', 1, { ...ETH, announcer: 42 }, 3, /announcer/u],
    ['no scheme ids', 1, { ...ETH, schemeIds: undefined }, 1, /scheme ids/u],
  ];

  it.each(UNVERIFIED)('unverified (%s) hides the address, shows an error, never derives, 0 calls and 0 writes', async (_name, observedChainId, config, schemeId, error) => {
    let derived = 0;
    const run = await withIoSentinel(() =>
      gateAddressDisplay({ observedChainId, config, schemeId, derive: () => ((derived += 1), 'st:eth:0xshould-not-show') }),
    );
    expect(run.counts).toEqual(ZERO_IO);
    expect(derived).toBe(0);
    expect(run.result.status).toBe('unverified');
    expect(run.result.address).toBeNull();
    expect(run.result.error).toMatch(error);
    expect(JSON.stringify(run.result)).not.toContain('should-not-show');
  });

  it('a derive that throws (malformed meta-address) hides the address and shows an error', async () => {
    const run = await withIoSentinel(() =>
      gateAddressDisplay({ observedChainId: 1, config: ETH, schemeId: 1, derive: () => generateStealthAddress('0x1234').stealthAddress }),
    );
    expect(run.counts).toEqual(ZERO_IO);
    expect(run.result.address).toBeNull();
    expect(run.result.error).toMatch(/Address not derived/u);
  });
});
