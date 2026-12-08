import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';

import { PQ_ACCOUNT_INTERFACE_ID, readPqAccountFacts } from './accountfacts';
import { honestPqLabel, PQ_LABEL_TEXT, pqWithdrawLabel, REVIEWED_PQ_ACCOUNT_CODE_HASHES } from './pqlabel';

const V = JSON.parse(readFileSync(join(__dirname, '..', 'test-fixtures', 'account-facts-anvil.json'), 'utf8'));
const replay = {
  async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
    const hit = V.log.find((e: { method: string; params: unknown[] }) => e.method === method && JSON.stringify(e.params) === JSON.stringify(params));
    if (!hit) throw new Error(`no recorded answer for ${method}`);
    if (hit.result && typeof hit.result === 'object' && 'error' in hit.result) throw new Error(hit.result.error);
    return hit.result;
  },
};

describe('honest PQ label in the withdraw review', () => {
  it('same reader and interface id as erc8441-ts', () => {
    expect(PQ_ACCOUNT_INTERFACE_ID).toBe('0xe8c2c2bc');
  });

  it('scheme 3 to our 7702 delegate account: hybrid discovery, ECDSA spending, says why', async () => {
    const l = await pqWithdrawLabel(replay, 3, V.accounts.delegated7702);
    expect(l.discovery).toBe('post-quantum-hybrid');
    expect(l.spending).toBe('ecdsa');
    expect(l.lines).toEqual([PQ_LABEL_TEXT.discoveryHybrid, PQ_LABEL_TEXT.spendingEcdsa, PQ_LABEL_TEXT.destinationNotPq('classical')]);
  });

  it('a PQ-only destination is not trusted while the snap has reviewed no code', async () => {
    expect(REVIEWED_PQ_ACCOUNT_CODE_HASHES).toEqual([]);
    const l = await pqWithdrawLabel(replay, 3, V.accounts.pqOnly);
    expect(l.spending).toBe('ecdsa');
    const reviewed = honestPqLabel(3, await readPqAccountFacts(replay, V.accounts.pqOnly, { reviewedCodeHashes: [(await readPqAccountFacts(replay, V.accounts.pqOnly)).codeHash!] }));
    expect(reviewed.spending).toBe('post-quantum-after-sweep');
  });

  it('scheme 1 is classical discovery; RPC failure keeps the plain label', async () => {
    const failing = { request: async () => { throw new Error('offline'); } };
    const l = await pqWithdrawLabel(failing, 1, V.accounts.plainEoa);
    expect(l.discovery).toBe('classical');
    expect(l.lines).toEqual([PQ_LABEL_TEXT.discoveryClassical, PQ_LABEL_TEXT.spendingEcdsa]);
  });
});
