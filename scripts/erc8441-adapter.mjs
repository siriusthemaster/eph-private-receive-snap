/**
 * ERC-8441 scheme 3 conformance adapter for this snap (erc8441-ts conformance suite, 19 cases).
 *
 *   node <erc8441-ts>/conformance/run.ts scripts/erc8441-adapter.mjs
 *
 * It drives @ephmoney/stealth-receive/pq as installed here, the exact version this snap pins and bundles,
 * through the calls the snap makes: generateKeys (scheme 3 keys from the master), generateStealthAddress,
 * createScanner and scanAnnouncement (behind scanPq), computeStealthKey (behind pqStealthPrivateKey).
 * src/pq.ts itself is not imported: it is TypeScript for the snap bundler and needs a metaAddress where
 * the suite hands over only the tracking key and spending public key.
 */
import { createRequire } from 'node:module';
import { computeStealthKey, createScanner, generateKeys, generateStealthAddress, scanAnnouncement } from '@ephmoney/stealth-receive/pq';

const version = createRequire(import.meta.url)('@ephmoney/stealth-receive/package.json').version;

const fromHex = (h) => {
  const s = h.startsWith('0x') ? h.slice(2) : h;
  if (s.length % 2 !== 0 || /[^0-9a-f]/iu.test(s)) throw new Error('bad hex');

  return Uint8Array.from(s.match(/../gu) ?? [], (b) => parseInt(b, 16));
};
const toHex = (b) => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;

export default {
  name: `eph-private-receive-snap (@ephmoney/stealth-receive ${version})`,
  keygen(seed) {
    const k = generateKeys(fromHex(seed));

    return { metaAddress: toHex(k.metaAddress), trackingKey: toHex(k.trackingKey), spendingKey: toHex(k.masterKey) };
  },
  send(meta, { esk, m }) {
    const g = generateStealthAddress(fromHex(meta), { ephemeralSecretKey: fromHex(esk), encapsulationRandomness: fromHex(m) });

    return { stealthAddress: g.stealthAddress, ephemeralPubKey: toHex(g.ephemeralPubKey), viewTag: g.viewTag };
  },
  scan(keys, a) {
    const scanner = createScanner(fromHex(keys.trackingKey), fromHex(keys.spendingPublicKey));

    return scanAnnouncement(scanner, { stealthAddress: a.stealthAddress, ephemeralPubKey: fromHex(a.ephemeralPubKey), metadata: fromHex(a.metadata) }) != null;
  },
  stealthKey(keys, a) {
    return toHex(computeStealthKey(a.stealthAddress, fromHex(a.ephemeralPubKey), fromHex(keys.trackingKey), fromHex(keys.spendingKey)));
  },
};
