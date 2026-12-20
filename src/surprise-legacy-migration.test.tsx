/**
 * Regression test for Surprise Report 02 (SEC-2026-019):
 * Face 1: scan-then-open skips legacy payments when cursors advance before unlockLegacy().
 * Face 2: fresh-device restore with new PIN cannot open true old pre-0.5 PIN.
 */
import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';

import { keysFromSignatureAndPin, keysMessage } from './sigkeys';
import { ANNOUNCEMENT_TOPIC, encodeAnnouncementData, generateStealthAddress } from './stealth';
import { TEST_PRIV, mockWallet, setupAndUnlock, signPersonal, trackChain } from './testkit';

const PAYER = `0x${'ab'.repeat(20)}`;
const HEAD = 21_008_000;
const NEW_PIN = 'new-pin-948271';
const OLD_PIN = 'old-pin-381924';

function ethLog(meta: string, block: number) {
  const s = generateStealthAddress(meta);
  const md = `0x${s.viewTag.toString(16).padStart(2, '0')}eeeeeeee`;
  return {
    s,
    log: {
      address: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
      topics: [
        ANNOUNCEMENT_TOPIC,
        `0x${'0'.repeat(63)}1`,
        `0x${'0'.repeat(24)}${s.stealthAddress.slice(2).toLowerCase()}`,
        `0x${'0'.repeat(24)}${PAYER.slice(2)}`,
      ],
      data: encodeAnnouncementData(s.ephemeralPublicKey, md),
      blockNumber: `0x${block.toString(16)}`,
      transactionHash: `0x${'ef'.repeat(32)}`,
      logIndex: '0x0',
    },
  };
}

describe('Surprise R02: fresh-device restore + scan-then-open legacy migration', () => {
  it('offers legacy-open on fresh-device restore even when legacySeparatePin is false (Face 2)', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    const sig = signPersonal(TEST_PRIV, keysMessage());
    const oldLegacy = keysFromSignatureAndPin(sig, OLD_PIN);
    const payment = ethLog(oldLegacy.meta, HEAD - 100);

    trackChain(snap);
    snap.mockJsonRpc((req: any) => {
      if (req.method === 'eth_blockNumber') return `0x${HEAD.toString(16)}`;
      if (req.method === 'eth_getLogs') {
        const from = parseInt(req.params[0].fromBlock, 16);
        const to = parseInt(req.params[0].toBlock, 16);
        if (HEAD - 100 >= from && HEAD - 100 <= to) return [payment.log];
        return [];
      }
      if (req.method === 'eth_getBalance') return '0xde0b6b3a7640000';
      return undefined;
    });

    // 1. Fresh device unlock with NEW_PIN (legacySeparatePin = false)
    await setupAndUnlock(snap, NEW_PIN);

    // 2. Scan BEFORE opening old address -> cursor advances past HEAD - 100, payment not found yet
    const home = await snap.onHomePage();
    await home.getInterface().clickElement('scan');
    const afterScan1 = JSON.stringify(home.getInterface().content).toLowerCase();
    expect(afterScan1).not.toContain(payment.s.stealthAddress.toLowerCase().slice(2, 10));

    // 3. Home UI still exposes legacy-open ("Open old address (different PIN)") on fresh-device restore
    expect(afterScan1).toContain('"name":"legacy-open"');
    expect(afterScan1).toContain('open old address (different pin)');

    await snap.close();
  }, 30_000);
});
