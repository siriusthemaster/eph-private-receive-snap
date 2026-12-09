// 0.6.0-pq demo run on Sepolia (demo/runs/run3.json, 5 Dec 2026), read only (SKIP_LIVE=1 skips):
//  the registerKeys(3, ...) input equals the calldata the snap builds for the bytes now in the registry, those bytes pass the
//  SDK checks and hash to the recorded commitment, the announcement is a schemeId 3 log for the one-time address with a
//  1121-byte ephemeral key, and the spend is a transaction sent by that one-time address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'eph-demo-')), 'demo.mjs');
await build({ entryPoints: ['demo/entry.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const S = await import(out);
const RUN = JSON.parse(readFileSync('demo/runs/run3.json', 'utf8'));
const RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'];
async function rpc(method, params) {
  let last;
  for (const url of RPCS) {
    try {
      const j = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
      if (j.error) throw new Error(j.error.message);
      if (j.result === null || j.result === undefined) throw new Error(`${method}: empty answer`);
      return j.result;
    } catch (e) { last = e; }
  }
  throw last;
}
const skip = process.env.SKIP_LIVE ? 'SKIP_LIVE' : false;

test('live Sepolia: the 0.6.0-pq demo run (register, announce, spend) matches the snap code', { skip }, async () => {
  const c = S.metaOfCall(RUN.recipient, 3);
  const ret = await rpc('eth_call', [{ to: c.to, data: c.data }, 'latest']);
  assert.equal(S.decodeScheme3Full(ret).status, 'ok');
  const metaHex = `0x${Buffer.from(S.encodePqMetaAddress(S.decodeStealthMetaAddressResult(ret))).toString('hex')}`;
  assert.equal((metaHex.length - 2) / 2, 1250);
  const reg = S.registerPqKeysRequest({ metaAddress: metaHex, metaUri: `st:eth:${metaHex}`, commitment: RUN.commitment });
  const tx = await rpc('eth_getTransactionByHash', [RUN.steps['1-register'].hash]);
  assert.equal(tx.from.toLowerCase(), RUN.recipient.toLowerCase());
  assert.equal(tx.to.toLowerCase(), S.REGISTRY.toLowerCase());
  assert.equal(tx.input, reg.tx.data);
  const { keccak_256 } = await import('@noble/hashes/sha3');
  assert.equal(`0x${Buffer.from(keccak_256(Buffer.from(metaHex.slice(2), 'hex'))).toString('hex')}`, RUN.commitment);

  const rc = await rpc('eth_getTransactionReceipt', [RUN.steps['2b-announce'].hash]);
  assert.equal(rc.status, '0x1');
  const log = rc.logs.find((l) => l.address.toLowerCase() === S.ANNOUNCER.toLowerCase());
  assert.ok(log, 'Announcement log');
  assert.equal(log.topics[1], `0x${'0'.repeat(63)}3`);
  assert.equal(log.topics[2], `0x${'0'.repeat(24)}${RUN.stealthAddress.slice(2).toLowerCase()}`);
  const d = log.data.slice(2);
  const epkLen = parseInt(d.slice(parseInt(d.slice(0, 64), 16) * 2, parseInt(d.slice(0, 64), 16) * 2 + 64), 16);
  assert.equal(epkLen, 1121);

  const spend = await rpc('eth_getTransactionByHash', [RUN.steps['4-spend'].hash]);
  assert.equal(spend.from.toLowerCase(), RUN.stealthAddress.toLowerCase());
  assert.equal(Number(spend.chainId), 11155111);
  const sr = await rpc('eth_getTransactionReceipt', [RUN.steps['4-spend'].hash]);
  assert.equal(sr.status, '0x1');
});
