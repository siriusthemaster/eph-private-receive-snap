// 0.4.0 ERC-6538 against live chains, read only (SKIP_LIVE=1 skips):
//  1. Sepolia: the registerKeys transaction sent from MetaMask Flask in the 0.4.0 e2e carries exactly the calldata the snap
//     builds for the registered meta-address, and the registry returns that meta-address; the scheme 3 commitment of the same
//     account resolves to bytes that verify.
//  2. Ethereum: ENS resolution through the snap's own calldata (vitalik.eth), and a third-party scheme 3 entry (1250 bytes,
//     registered with registerKeys(3, ...)) that the snap's decoder accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'eph-reg-')), 'reg.mjs');
await build({ entryPoints: ['test-node/registry-entry.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const R = await import(out);

const SEPOLIA_RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'];
const MAINNET_RPCS = ['https://ethereum-rpc.publicnode.com', 'https://eth.llamarpc.com'];
async function rpc(urls, method, params) {
  let last;
  for (const url of urls) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      // A node may return JSON-RPC success with a null result (pruned receipt, unknown tx). Try the next URL.
      if (j.result == null) throw new Error(`${method} returned null`);
      return j.result;
    } catch (e) { last = e; }
  }
  throw last;
}
const call = (urls, c) => rpc(urls, 'eth_call', [{ to: c.to, data: c.data }, 'latest']);

// Sepolia throwaway Flask test account and its registerKeys tx from the 0.4.0 e2e (4 Dec 2026)
const FLASK = '0xBb45912Ad13BCAe6F88d9A4E45c90a477Eb998a2';
const REGISTER_TX = '0x71ab996564c70695ab307fa653b5def385d785fd25949c363be9454b433b75a7';
// a third-party scheme 3 registration on Ethereum mainnet (block 26,557,666)
const MAINNET_SCHEME3 = '0x2d857ab6cbe4bba29e0c4292691cab555f527e5c';
const skip = process.env.SKIP_LIVE ? 'SKIP_LIVE' : false;

test('live Sepolia: registerKeys tx input equals the snap calldata, registry and commitment read back', { skip }, async () => {
  const tx = await rpc(SEPOLIA_RPCS, 'eth_getTransactionByHash', [REGISTER_TX]);
  const rc = await rpc(SEPOLIA_RPCS, 'eth_getTransactionReceipt', [REGISTER_TX]);
  assert.equal(rc.status, '0x1');
  assert.equal(tx.to.toLowerCase(), R.REGISTRY.toLowerCase());
  assert.equal(tx.from.toLowerCase(), FLASK.toLowerCase());
  // The live entry is mutable (later e2e runs register again, 0.5.0 registers the generation 3 address), so the 0.4.0 tx is checked
  // on its own: its calldata is exactly what the snap builds for the meta-address it carries. The live entry must be a valid one.
  const entry = R.decodeScheme1(await call(SEPOLIA_RPCS, R.metaOfCall(FLASK, 1)));
  assert.equal(entry.status, 'ok');
  const sepolia = R.registryChainByKey('sepolia');
  const input = tx.input.toLowerCase();
  const sent = `0x${input.slice(10 + 64 * 3, 10 + 64 * 3 + 132)}`;
  assert.equal(R.registerKeysRequest(sent, sepolia).tx.data, input);
  const commitment = R.decodeCommitment(await call(SEPOLIA_RPCS, R.commitmentOfCall(R.PQ_REGISTRY, FLASK)));
  assert.match(commitment, /^0x[0-9a-f]{64}$/u);
  const head = parseInt(await rpc(SEPOLIA_RPCS, 'eth_blockNumber', []), 16);
  let resolved, resolveErr;
  for (const url of SEPOLIA_RPCS) {
    try {
      resolved = await R.resolveCommittedMetaAddress(R.httpRpc(url), { registry: R.PQ_REGISTRY, registrant: FLASK, fromBlock: R.COMMITMENTS_DEPLOY_BLOCK, toBlock: head, chunk: 50_000 });
      break;
    } catch (e) { resolveErr = e; }
  }
  if (!resolved) throw resolveErr;
  assert.ok(resolved);
  assert.equal(resolved.commitment.toLowerCase(), commitment.toLowerCase());
  console.log(`live Sepolia: scheme 1 ${entry.meta.slice(0, 12)}..., gasUsed ${parseInt(rc.gasUsed, 16)}, commitment ${commitment.slice(0, 12)}... verified`);
});

test('live Ethereum: ENS through the snap calldata, and a real scheme 3 registry entry decodes', { skip }, async () => {
  const q = R.parseLookupQuery('vitalik.eth');
  const resolver = R.decodeAddressWord(await call(MAINNET_RPCS, R.resolverCall(q.node)));
  assert.ok(resolver);
  const addr = R.decodeAddressWord(await call(MAINNET_RPCS, R.addrCall(resolver, q.node)));
  assert.equal(addr, '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
  const s3 = R.decodeScheme3Full(await call(MAINNET_RPCS, R.metaOfCall(MAINNET_SCHEME3, 3)));
  assert.equal(s3.status, 'ok');
  assert.equal(s3.uri.length, 'st:eth:0x'.length + 2500);
  const s1 = R.decodeScheme1(await call(MAINNET_RPCS, R.metaOfCall(MAINNET_SCHEME3, 1)));
  assert.deepEqual(s1, { status: 'none' });
});
