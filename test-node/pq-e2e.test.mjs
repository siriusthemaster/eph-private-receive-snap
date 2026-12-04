// End-to-end ERC-8441 scheme 3 with the snap's own code (src/pq.ts, src/sigkeys.ts, src/tx.ts):
//  1. fresh anvil (chain id 11155111, Sepolia Announcer + commitments sketch installed from their live bytecode):
//     unlock-equivalent key derivation from a viem signature + PIN, commitKeys sent from the wallet, a sender resolves the
//     meta-address from the commitment and pays + announces with the SDK, the snap scans, derives the one-time key and sweeps.
//  2. live Sepolia, read only: the public demo recipient of bench.ephemeral.money/commit is found by the snap scanner.
//     SKIP_LIVE=1 skips it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createWalletClient, http, keccak256, toHex, parseEther, sha256, stringToBytes, concat } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const out = join(mkdtempSync(join(tmpdir(), 'pq-')), 'pq.mjs');
await build({ entryPoints: ['test-node/pq-entry.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const P = await import(out);

const SEPOLIA_ID = 11155111;
const PIN = 'correct-horse-42';
const DEST = '0x3333333333333333333333333333333333333333';
const fx = JSON.parse(readFileSync('test-fixtures/sepolia-contracts.json', 'utf8'));
const hexToBytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));

function findAnvil() {
  for (const p of [process.env.ANVIL, join(homedir(), '.foundry/bin/anvil'), '/usr/local/bin/anvil']) if (p && existsSync(p)) return p;
  return null;
}

async function startAnvil() {
  const bin = findAnvil();
  if (!bin) return null;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const proc = spawn(bin, ['--port', String(port), '--chain-id', String(SEPOLIA_ID), '--silent'], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) });
      if (r.ok) return { proc, url };
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error('anvil did not start');
}

test('anvil e2e: derive, commitKeys, resolve, pay + announce (SDK sender), scan + sweep (snap)', { skip: findAnvil() ? false : 'anvil not installed' }, async () => {
  const a = await startAnvil();
  try {
    const rpcRaw = async (method, params = []) => {
      const r = await (await fetch(a.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
      if (r.error) throw new Error(`${method}: ${r.error.message}`);
      return r.result;
    };
    for (const c of [fx.announcer, fx.commitments]) await rpcRaw('anvil_setCode', [c.address, c.code]);
    const chain = { id: SEPOLIA_ID, name: 'anvil-sepolia', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [a.url] } } };
    const pub = createPublicClient({ chain, transport: http(a.url) });
    // Throwaway keys from public labels, local chain only.
    const user = privateKeyToAccount(keccak256(stringToBytes('eph snap pq e2e user')));
    const payer = privateKeyToAccount(keccak256(stringToBytes('eph snap pq e2e payer')));
    for (const x of [user, payer]) await rpcRaw('anvil_setBalance', [x.address, toHex(parseEther('10'))]);
    const userW = createWalletClient({ account: user, chain, transport: http(a.url) });
    const payerW = createWalletClient({ account: payer, chain, transport: http(a.url) });

    // 1. Unlock equivalent: the wallet signs the fixed PIN-free message; scheme 1 and scheme 3 keys come from it + the PIN.
    const msg = P.keysMessage();
    assert.ok(!msg.includes(PIN));
    const sig = await user.signMessage({ message: msg });
    assert.equal(await user.signMessage({ message: msg }), sig, 'deterministic signature');
    const k = P.pqKeysFromMaster(toHex(P.pqMasterFromSignatureAndPin(sig, PIN)));
    assert.equal(hexToBytes(k.metaAddress).length, 1250);
    assert.equal(k.commitment, keccak256(k.metaAddress));

    // 2. commitKeys prepared by the snap, sent by the dapp from the user account.
    const req = P.commitKeysRequest(k);
    assert.equal(Number(req.chainId), SEPOLIA_ID);
    const ctx = await userW.sendTransaction({ to: req.tx.to, data: req.tx.data, value: 0n });
    const crc = await pub.waitForTransactionReceipt({ hash: ctx });
    assert.equal(crc.status, 'success');
    console.log(`commitKeys gas on anvil: ${crc.gasUsed}`);
    const rpc = { request: ({ method, params }) => rpcRaw(method, params) };
    assert.equal(await P.readCommitment(rpc, { registry: req.registry, registrant: user.address, schemeId: 3 }), k.commitment);

    // 3. Sender: resolve the meta-address from the commitment (log bytes checked against keccak), pay and announce.
    const resolved = await P.resolveCommittedMetaAddress(rpc, { registry: req.registry, registrant: user.address });
    assert.equal(resolved.metaAddress.toLowerCase(), k.metaAddress.toLowerCase());
    const amount = parseEther('0.0015');
    const pay = P.preparePqPayment({ metaAddress: resolved.metaAddress, amountWei: amount });
    await pub.waitForTransactionReceipt({ hash: await payerW.sendTransaction({ to: pay.sendTx.to, value: amount }) });
    const arc = await pub.waitForTransactionReceipt({ hash: await payerW.sendTransaction({ to: pay.announceTx.to, data: pay.announceTx.data, value: 0n }) });
    assert.equal(arc.status, 'success');

    // a payment to somebody else, which must not match
    const other = P.pqKeysFromMaster(toHex(new Uint8Array(32).fill(7)));
    const pay2 = P.preparePqPayment({ metaAddress: other.metaAddress, amountWei: 1n });
    await pub.waitForTransactionReceipt({ hash: await payerW.sendTransaction({ to: pay2.announceTx.to, data: pay2.announceTx.data, value: 0n }) });

    // 4. Snap scan: its own log filter (schemeId 3 topic), its own scanner.
    const head = Number(await rpcRaw('eth_blockNumber'));
    const logs = await rpcRaw('eth_getLogs', [P.pqLogFilter(0, head)]);
    assert.equal(logs.length, 2);
    const r = P.scanPq(k, logs);
    assert.equal(r.checked, 2);
    assert.equal(r.found.length, 1);
    const f = r.found[0];
    assert.equal(f.stealthAddress.toLowerCase(), pay.stealthAddress.toLowerCase());
    assert.equal(f.amountWei, amount.toString());
    assert.equal(f.caller.toLowerCase(), payer.address.toLowerCase());
    assert.equal(BigInt(await rpcRaw('eth_getBalance', [f.stealthAddress, 'latest'])), amount);

    // 5. Withdraw: gas as the snap computes it (estimate; a never-used address costs far more than 21000 with new-account state
    // gas), one-time key inside the snap code, signed by the snap's own EIP-1559 signer, broadcast.
    const est = BigInt(await rpcRaw('eth_estimateGas', [{ from: f.stealthAddress, to: DEST, value: '0x1' }]));
    console.log(`ETH transfer to a never-used address on anvil (${process.env.ANVIL_HARDFORK ?? 'latest'}): ${est} gas`);
    const gas = est <= 21_000n ? 21_000n : (est * 6n) / 5n;
    const fee = 2_000_000_000n;
    const priv = P.pqStealthPrivateKey(k, f.pqLog, f.stealthAddress);
    const raw = P.signTx1559({ chainId: BigInt(SEPOLIA_ID), nonce: 0n, maxPriorityFeePerGas: fee, maxFeePerGas: fee, gasLimit: gas, to: DEST, value: amount - gas * fee, data: '0x' }, priv);
    priv.fill(0);
    const whash = await rpcRaw('eth_sendRawTransaction', [raw]);
    const wrc = await pub.waitForTransactionReceipt({ hash: whash });
    assert.equal(wrc.status, 'success');
    assert.equal(wrc.from.toLowerCase(), f.stealthAddress.toLowerCase());
    assert.equal(BigInt(await rpcRaw('eth_getBalance', [DEST, 'latest'])), amount - gas * fee);
    assert.ok(BigInt(await rpcRaw('eth_getBalance', [f.stealthAddress, 'latest'])) <= gas * fee); // unused gas stays as dust

    // the stranger cannot open it
    assert.equal(P.scanPq(other, logs).found.length, 1); // its own payment only
    assert.notEqual(P.scanPq(other, logs).found[0].stealthAddress.toLowerCase(), f.stealthAddress.toLowerCase());
  } finally {
    a.proc.kill();
  }
});

// bench.ephemeral.money/commit public demo recipient (keys from a published label, testnet only).
const DEMO_LABEL = 'pq-bench public demo recipient v1 (testnet only)';
const demoSeed = () => hexToBytes(concat(['spend', 'view', 'd', 'z'].map((p) => sha256(stringToBytes(`${DEMO_LABEL}/${p}`)))));
const DEMO = { registrant: '0xdF8500032a476Dd0feA06A5a70F9287295EAC2dA', commitment: '0x1cb0ab0c77aa92f279eff7ff856f339d3139c83ef0429fb36f1699ffa0fb2d4d', announceBlock: 12270644, stealth: '0xD940c746d77e1fA9EC3C47cAdf044B505BeD96F3', wei: 100000000000000n };
const SEPOLIA_RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'];

test('live Sepolia (read only): the snap scanner finds the bench.ephemeral.money/commit demo payment', { skip: process.env.SKIP_LIVE ? 'SKIP_LIVE' : false }, async () => {
  const g = P.generateKeys(demoSeed());
  const k = { metaAddress: toHex(g.metaAddress), trackingKey: toHex(g.trackingKey), masterKey: toHex(g.masterKey), commitment: keccak256(toHex(g.metaAddress)) };
  assert.equal(k.commitment, DEMO.commitment);
  let lastErr;
  for (const url of SEPOLIA_RPCS) {
    try {
      const rpcRaw = async (method, params = []) => {
        const r = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
        if (r.error) throw new Error(`${method}: ${r.error.message}`);
        return r.result;
      };
      assert.equal(Number(await rpcRaw('eth_chainId')), SEPOLIA_ID);
      const rpc = { request: ({ method, params }) => rpcRaw(method, params) };
      assert.equal(await P.readCommitment(rpc, { registry: P.PQ_REGISTRY, registrant: DEMO.registrant, schemeId: 3 }), DEMO.commitment);
      const logs = await rpcRaw('eth_getLogs', [P.pqLogFilter(DEMO.announceBlock - 2000, DEMO.announceBlock + 2000)]);
      const r = P.scanPq(k, logs);
      console.log(`live Sepolia via ${new URL(url).host}: ${r.checked} scheme 3 announcements in blocks ${DEMO.announceBlock - 2000}..${DEMO.announceBlock + 2000}, ${r.found.length} for the demo recipient`);
      const f = r.found.find((x) => x.stealthAddress.toLowerCase() === DEMO.stealth.toLowerCase());
      assert.ok(f, 'demo payment found');
      assert.equal(f.amountWei, DEMO.wei.toString());
      assert.equal(f.blockNumber, DEMO.announceBlock);
      const priv = P.pqStealthPrivateKey(k, f.pqLog, f.stealthAddress);
      assert.equal(privateKeyToAccount(toHex(priv)).address.toLowerCase(), DEMO.stealth.toLowerCase());
      priv.fill(0);
      // a random key set finds nothing in the same range
      assert.equal(P.scanPq(P.pqKeysFromMaster(toHex(new Uint8Array(32).fill(9))), logs).found.length, 0);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
});
