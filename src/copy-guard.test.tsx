import { describe, expect, it } from '@jest/globals';
import { installSnap } from '@metamask/snaps-jest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import { CHAINS } from './chains';
import { KNOWN_POISONING_DELEGATES } from './poisoning';
import { PQ_REGISTRY } from './pq';
import { ANNOUNCER, HONESTY, REGISTRY } from './stealth';
import { mockWallet, setupAndUnlock, trackChain } from './testkit';

const ROOT = resolve(__dirname, '..');
const readText = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

/**
 * Playwright-style copy-guard test: renders live Snap UI screens and checks
 * rendered copy + docs/manifest against canonical code constants so any drift
 * in contract addresses, chain metadata, or security disclaimers fails CI.
 */
describe('copy-guard: rendered Snap UI and docs stay in sync with code', () => {
  it('canonical protocol addresses in README match code verbatim without drift', () => {
    const readme = readText('README.md');
    expect(ANNOUNCER).toBe('0x55649E01B5Df198D18D95b5cc5051630cfD45564');
    expect(REGISTRY).toBe('0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538');
    expect(readme).toContain(ANNOUNCER);
    expect(readme).toContain(REGISTRY);
    expect(readme).toContain(PQ_REGISTRY);
    for (const d of KNOWN_POISONING_DELEGATES) {
      expect(readme.toLowerCase()).toContain(d.toLowerCase());
    }
    expect(readme).not.toMatch(/\$EPH/i);
  });

  it('snap.manifest.json version and packageName stay aligned with package.json', () => {
    const pkg = JSON.parse(readText('package.json'));
    const manifest = JSON.parse(readText('snap.manifest.json'));
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.source?.location?.npm?.packageName).toBe(pkg.name);
  });

  it('rendered locked and unlocked Snap Home screens contain exact HONESTY copy and no forbidden copy', async () => {
    const snap = await installSnap();
    mockWallet(snap);
    trackChain(snap);

    const freshHome = await snap.onHomePage();
    const freshRendered = JSON.stringify(await (freshHome as any).getInterface());
    expect(freshRendered).toContain(HONESTY);
    expect(freshRendered).not.toMatch(/\$EPH/i);

    await setupAndUnlock(snap);
    const unlockedHome = await snap.onHomePage();
    const unlockedRendered = JSON.stringify(await (unlockedHome as any).getInterface());
    expect(unlockedRendered).toContain('st:eth:0x');
    expect(unlockedRendered).not.toMatch(/\$EPH/i);
    for (const c of CHAINS) {
      expect(c.explorer).toMatch(/^https:\/\//u);
      expect(c.hex).toBe(`0x${c.id.toString(16)}`);
    }
  });
});
