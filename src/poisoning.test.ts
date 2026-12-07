import { describe, expect, it } from '@jest/globals';

import { KNOWN_POISONING_DELEGATES, POISONING_WARNING, checkRecipientPoisoning, classifyRecipientCode, getCodeFromProvider, parseDelegation } from './poisoning';
import { CLASSICAL_ONLY_NOTE, DEFAULT_SCHEME_ID, PQ_SCHEME_ID, discoveryPrivacy } from './pq';
import { CHAINS, PQ_CHAINS, SEPOLIA } from './chains';

const R = '0x1111111111111111111111111111111111111111';

describe('EIP-7702 address poisoning (pure)', () => {
  it('has the two delegates from the Magicians report', () => {
    expect(KNOWN_POISONING_DELEGATES.map((a) => a.toLowerCase())).toEqual([
      '0x7bafbc8c81159fddf5e1b825d7ba88de0007e40a',
      '0x0bcbff74764ca86325f0a3acfc3ded47f2e7f9be',
    ]);
  });
  it('parses only 0xef0100 || 20 bytes', () => {
    expect(parseDelegation('0x')).toBeNull();
    expect(parseDelegation('0xef01007bafbc8c81159fddf5e1b825d7ba88de0007e40a')).toBe('0x7bafbc8c81159fddf5e1b825d7ba88de0007e40a');
    expect(parseDelegation('0xef01007bafbc8c81159fddf5e1b825d7ba88de0007e40a00')).toBeNull();
    expect(parseDelegation('0x6080604052')).toBeNull();
  });
  it('warns for a listed delegate, not for an unlisted one', async () => {
    const r = await checkRecipientPoisoning(R, getCodeFromProvider({ request: async () => '0xEF01000BCBFF74764CA86325F0A3ACFC3DED47F2E7F9BE' }));
    expect(r.knownPoisoning).toBe(true);
    expect(r.warning).toBe(POISONING_WARNING);
    expect(classifyRecipientCode(R, '0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b').knownPoisoning).toBe(false);
  });
});

describe('scheme 3 is the default', () => {
  it('default scheme id is 3 and scheme 1 carries the classical-only note', () => {
    expect(DEFAULT_SCHEME_ID).toBe(PQ_SCHEME_ID);
    expect(discoveryPrivacy(3)).toEqual({ schemeId: 3, discovery: 'hybrid', spendingPostQuantum: false, note: null });
    expect(discoveryPrivacy(1).note).toBe('classical-only discovery privacy');
    expect(CLASSICAL_ONLY_NOTE).toBe('classical-only discovery privacy');
    expect(() => discoveryPrivacy(2)).toThrow();
  });
  it('scheme 3 is scanned on every supported network plus Sepolia', () => {
    expect(PQ_CHAINS.map((c) => c.id)).toEqual([...CHAINS.map((c) => c.id), SEPOLIA.id]);
  });
});
