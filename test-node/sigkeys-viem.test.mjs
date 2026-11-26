// Independent cross-check: viem signs the snap's fixed key message (like MetaMask personal_sign) and the snap code
// verifies it, hashes it identically, and derives the same keys as from our own signer plus PIN (PIN stays local).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashMessage, bytesToHex, recoverMessageAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const out = join(mkdtempSync(join(tmpdir(), 'sk-')), 'sk.mjs');
await build({ entryPoints: ['src/sigkeys.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const S = await import(out);

const PK = '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
const acct = privateKeyToAccount(PK);
const message = S.keysMessage();
assert.equal(S.keysMessage.length, 0, 'keysMessage takes no arguments');
assert.equal(message, S.keysMessage());
assert.doesNotMatch(message, /PIN:\s/);

const cases = ['correct-horse-42', 'Zx9!long pin with spaces inside', '~`!@#$%^&*()_+-={}[]|:;<>?,./'];
for (const [i, pin] of cases.entries()) {
  test(`viem signature -> same keys, verified signer (case ${i + 1})`, async () => {
    assert.ok(!message.includes(pin), 'fixed signed message must not contain the PIN');
    assert.equal(bytesToHex(S.personalHash(message)), hashMessage(message));
    const sig = await acct.signMessage({ message });
    const sig2 = await acct.signMessage({ message });
    assert.equal(sig, sig2, 'viem is RFC 6979 deterministic');
    assert.equal((await recoverMessageAddress({ message, signature: sig })).toLowerCase(), acct.address.toLowerCase());
    S.verifyEoaSignature(message, sig, acct.address);
    const { keys, signature } = await S.deriveWithChecks(async (m) => acct.signMessage({ message: m }), acct.address, pin);
    assert.equal(signature, sig);
    assert.equal(keys.meta, S.keysFromSignatureAndPin(sig, pin).meta);
    assert.match(keys.meta, /^0x[0-9a-f]{132}$/);
  });
}
