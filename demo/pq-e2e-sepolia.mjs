// ERC-8441 scheme 3 (ML-KEM-768 + secp256k1) stealth payment, end to end on Sepolia, with the snap's own code (src/pq.ts,
// src/sigkeys.ts, src/tx.ts, src/registry.ts) and the canonical ERC-5564 Announcer and ERC-6538 registry.
//   1. register: the recipient wallet signs the snap's PIN-free key message, keys = snap generation 3 KDF (signature + PIN),
//      registerKeys(3, 1250 bytes) from the recipient wallet.
//   2. pay: the sender reads stealthMetaAddressOf(recipient, 3), validates the bytes, pays a fresh one-time address and announces.
//   3. scan: the recipient scans schemeId 3 Announcer logs with the tracking key only.
//   4. spend: the one-time key is derived from the announcement, checked against the address, and signs an exact sweep.
// Then cleanup returns the leftovers to the funder (labelled cleanup, not part of the flow).
//
// Env: SEPOLIA_RPC_URL, SEPOLIA_PRIVATE_KEY (a funded Sepolia test key: it funds the recipient and is the sender).
// Optional: DEMO_AMOUNT_ETH (default 0.001), DEMO_RUN (label). Refuses any chain other than Sepolia (11155111).
// Throwaway keys go to demo/.demo-keys/<run>.json (mode 0600, gitignored) so dust can be recovered. No key is ever printed.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createPublicClient, createWalletClient, http, parseEther, formatEther, toHex, keccak256 } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { sepolia } from 'viem/chains';

const here = dirname(fileURLToPath(import.meta.url));
const outFile = join(mkdtempSync(join(tmpdir(), 'pqdemo-')), 'demo.mjs');
await build({ entryPoints: [join(here, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: outFile, logLevel: 'error' });
const S = await import(outFile);

const SEPOLIA_ID = 11155111;
const EXPLORER = 'https://sepolia.etherscan.io/tx/';
const run = process.env.DEMO_RUN ?? `run-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const amount = parseEther(process.env.DEMO_AMOUNT_ETH ?? '0.001');
const rpcUrl = process.env.SEPOLIA_RPC_URL;
const fk = process.env.SEPOLIA_PRIVATE_KEY;
if (!rpcUrl || !fk) throw new Error('Set SEPOLIA_RPC_URL and SEPOLIA_PRIVATE_KEY (a funded Sepolia test key).');

const transport = http(rpcUrl);
const pub = createPublicClient({ chain: sepolia, transport });
const chainId = await pub.getChainId();
if (chainId !== SEPOLIA_ID) throw new Error(`Refusing chain ${chainId}: this demo runs on Sepolia only.`);
const funder = privateKeyToAccount(fk.startsWith('0x') ? fk : `0x${fk}`);
const fw = createWalletClient({ account: funder, chain: sepolia, transport });

// Throwaway recipient wallet, PIN and destination, saved before any transaction so funds can always be recovered.
const keyDir = join(here, '.demo-keys');
mkdirSync(keyDir, { recursive: true, mode: 0o700 });
const recipientKey = generatePrivateKey();
const destKey = generatePrivateKey();
const pin = `demo-${randomBytes(12).toString('hex')}`;
const keyFile = join(keyDir, `${run}.json`);
writeFileSync(keyFile, JSON.stringify({ recipientKey, destKey, pin, note: 'Sepolia demo throwaway keys. Never use on mainnet.' }));
chmodSync(keyFile, 0o600);
const recipient = privateKeyToAccount(recipientKey);
const dest = privateKeyToAccount(destKey);
const rw = createWalletClient({ account: recipient, chain: sepolia, transport });

const out = { run, chainId, startedAt: new Date().toISOString(), funder: funder.address, recipient: recipient.address, destination: dest.address, amountWei: amount.toString(), steps: {}, cleanup: {}, sizes: {} };
const log = (...a) => console.log(...a);
const ok = (cond, msg) => { if (!cond) throw new Error(`CHECK FAILED: ${msg}`); log(`  ok  ${msg}`); };
const resultFile = join(here, 'runs', `${run}.json`);
mkdirSync(join(here, 'runs'), { recursive: true });
const save = () => writeFileSync(resultFile, `${JSON.stringify(out, null, 2)}\n`);

async function fees() {
  const b = await pub.getBlock({ blockTag: 'latest' });
  const tip = 2_000_000n; // 0.002 gwei, Sepolia tips are tiny
  return { maxFeePerGas: b.baseFeePerGas * 3n + tip, maxPriorityFeePerGas: tip, base: b.baseFeePerGas };
}
async function mined(label, hash, bucket = out.steps) {
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 300_000 });
  ok(r.status === 'success', `${label} mined in block ${r.blockNumber}, gas ${r.gasUsed} (${hash})`);
  const tx = await pub.getTransaction({ hash });
  bucket[label] = { hash, link: `${EXPLORER}${hash}`, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed), calldataBytes: (tx.input.length - 2) / 2, from: tx.from, to: tx.to, valueWei: tx.value.toString() };
  save();
  return r;
}

log(`run ${run} on Sepolia, funder ${funder.address}, balance ${formatEther(await pub.getBalance({ address: funder.address }))} ETH`);
log(`throwaway recipient ${recipient.address}, destination ${dest.address} (keys in ${keyFile}, 0600)`);
const startBlock = await pub.getBlockNumber();
out.startBlock = Number(startBlock);

// 0. fund the recipient wallet for its registry transaction (setup, not part of the flow)
{
  const f = await fees();
  const hash = await fw.sendTransaction({ to: recipient.address, value: parseEther('0.0005'), ...f });
  await mined('setup-fund-recipient', hash, out.cleanup);
}

// 1. REGISTER: snap key derivation from a wallet signature + PIN, then registerKeys(3, 1250 bytes)
log('1. register');
const message = S.keysMessage();
const sig1 = await recipient.signMessage({ message });
const sig2 = await recipient.signMessage({ message });
ok(sig1 === sig2, 'the wallet signs the PIN-free key message deterministically (the snap asks twice and compares)');
ok(!message.includes(pin), 'the signed message does not contain the PIN');
const t0 = Date.now();
const v3 = S.keysV3FromSignatureAndPin(sig1, pin);
const k = S.pqKeysFromMaster(toHex(v3.pqMaster));
out.sizes.keyDerivationMs = Date.now() - t0;
v3.pqMaster.fill(0);
ok((k.metaAddress.length - 2) / 2 === 1250, 'scheme 3 meta-address is 1250 bytes (33 + 33 + 1184 ML-KEM-768 ek)');
const reg = S.registerPqKeysRequest(k);
ok(reg.tx.to.toLowerCase() === S.REGISTRY.toLowerCase() && reg.tx.data.startsWith('0x042c7aa3'), 'registerKeys(3, meta) for the canonical ERC-6538 registry 0x6538...6538');
out.metaUri = k.metaUri.slice(0, 30) + '...';
out.commitment = k.commitment;
{
  const f = await fees();
  const gas = await pub.estimateGas({ account: recipient.address, to: reg.tx.to, data: reg.tx.data });
  const hash = await rw.sendTransaction({ to: reg.tx.to, data: reg.tx.data, value: 0n, gas: (gas * 11n) / 10n, ...f });
  out.registerBlock = Number((await mined('1-register', hash)).blockNumber);
}

// 2. PAY: the sender only knows the recipient's address. Lookup, validate, pay, announce.
log('2. pay');
const call = S.metaOfCall(recipient.address, 3);
// A load-balanced RPC can answer from a node that has not seen the registration block yet: read at that block, retry briefly.
let ret;
let entry = { status: 'none' };
for (let i = 0; i < 10 && entry.status === 'none'; i++) {
  if (i) await new Promise((r) => setTimeout(r, 3000));
  ret = await pub.call({ to: call.to, data: call.data, blockNumber: BigInt(out.registerBlock) }).catch(() => ({ data: '0x' }));
  entry = S.decodeScheme3Full(ret.data ?? '0x');
}
ok(entry.status === 'ok', 'stealthMetaAddressOf(recipient, 3) returns a valid scheme 3 meta-address (length, both points, FIPS 203 ek check)');
const metaBytes = S.decodeStealthMetaAddressResult(ret.data);
const metaHex = toHex(S.encodePqMetaAddress(metaBytes));
ok(metaHex.toLowerCase() === k.metaAddress.toLowerCase(), 'the looked-up bytes equal what the recipient registered');
ok(keccak256(metaHex) === k.commitment, 'keccak256 of the looked-up bytes equals the recipient commitment');
const pay = S.preparePqPayment({ metaAddress: metaHex, amountWei: amount });
out.stealthAddress = pay.stealthAddress;
out.sizes.ephemeralPubKeyBytes = (pay.ephemeralPubKey.length - 2) / 2;
out.sizes.metadataBytes = (pay.metadata.length - 2) / 2;
out.sizes.announceCalldataBytes = (pay.announceTx.data.length - 2) / 2;
ok(out.sizes.ephemeralPubKeyBytes === 1121, 'ephemeral key is 1121 bytes (33 epk + 1088 ML-KEM-768 ciphertext)');
log(`  one-time address ${pay.stealthAddress}, view tag ${pay.viewTag}`);
{
  const f = await fees();
  const h1 = await fw.sendTransaction({ to: pay.sendTx.to, value: amount, ...f });
  await mined('2a-pay', h1);
  const gas = await pub.estimateGas({ account: funder.address, to: pay.announceTx.to, data: pay.announceTx.data });
  const h2 = await fw.sendTransaction({ to: pay.announceTx.to, data: pay.announceTx.data, value: 0n, gas: (gas * 11n) / 10n, ...f });
  out.announceBlock = Number((await mined('2b-announce', h2)).blockNumber);
}

// 3. SCAN: tracking key only, the snap's scanner over raw Announcer logs from the chain
log('3. scan');
const head = BigInt(out.announceBlock);
const filter = S.pqLogFilter(Number(startBlock), Number(head));
let logs = [];
let scan = { checked: 0, found: [] };
for (let i = 0; i < 10 && scan.found.length === 0; i++) {
  if (i) await new Promise((r) => setTimeout(r, 3000));
  logs = await pub.request({ method: 'eth_getLogs', params: [filter] }).catch(() => []);
  scan = S.scanPq(k, logs);
}
out.steps['3-scan'] = { fromBlock: Number(startBlock), toBlock: Number(head), schemeId3Announcements: scan.checked, found: scan.found.length };
log(`  checked ${scan.checked} scheme 3 announcements in blocks ${startBlock}..${head}`);
const hit = scan.found.find((x) => x.stealthAddress.toLowerCase() === pay.stealthAddress.toLowerCase());
ok(hit, 'the payment is found with the tracking key only');
ok(hit.amountWei === amount.toString(), `announced amount ${formatEther(amount)} ETH read from the metadata`);
ok(S.scanPq(S.pqKeysFromMaster(toHex(randomBytes(32))), logs).found.length === 0, 'a random key set finds nothing in the same logs');
save();

// 4. SPEND: derive the one-time key in the recipient, prove it controls the address, sign an exact sweep, broadcast
log('4. spend');
const priv = S.pqStealthPrivateKey(k, hit.pqLog, hit.stealthAddress);
try {
  ok(privateKeyToAccount(toHex(priv)).address.toLowerCase() === pay.stealthAddress.toLowerCase(), 'derived one-time key controls the one-time address');
  let bal = await pub.getBalance({ address: pay.stealthAddress });
  for (let i = 0; i < 10 && bal === 0n; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    bal = await pub.getBalance({ address: pay.stealthAddress });
  }
  ok(bal === amount, 'one-time address holds the payment');
  const est = await pub.estimateGas({ account: pay.stealthAddress, to: dest.address, value: 1n });
  const gasLimit = est < 21000n ? 21000n : est;
  const { base } = await fees();
  const price = base * 2n + 2_000_000n; // fee cap == tip cap, so the sweep is exact (no dust left behind)
  const value = bal - gasLimit * price;
  ok(value > 0n, `sweep value ${formatEther(value)} ETH after max fee ${formatEther(gasLimit * price)} ETH`);
  const nonce = await pub.getTransactionCount({ address: pay.stealthAddress });
  const raw = S.signTx1559({ chainId: BigInt(SEPOLIA_ID), nonce: BigInt(nonce), maxPriorityFeePerGas: price, maxFeePerGas: price, gasLimit, to: dest.address, value, data: '0x' }, priv);
  const dec = S.decodeSignedTx1559(raw);
  ok(dec.from.toLowerCase() === pay.stealthAddress.toLowerCase() && dec.tx.chainId === BigInt(SEPOLIA_ID), 'signed by the one-time address for chain 11155111');
  const hash = await pub.request({ method: 'eth_sendRawTransaction', params: [raw] });
  await mined('4-spend', hash);
} finally {
  priv.fill(0);
}
const left = await pub.getBalance({ address: pay.stealthAddress });
out.steps['4-spend'].leftOnOneTimeAddressWei = left.toString();
log(`  left on the one-time address: ${left} wei`);

// cleanup: send what is left on the throwaway recipient and destination back to the funder
log('cleanup');
for (const [label, acct] of [['return-destination', dest], ['return-recipient', recipient]]) {
  let bal = await pub.getBalance({ address: acct.address });
  // a load-balanced RPC can answer from a node a block behind: re-read the destination until the sweep shows up
  for (let i = 0; i < 10 && label === 'return-destination' && bal === 0n; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    bal = await pub.getBalance({ address: acct.address });
  }
  const { base } = await fees();
  const price = base * 2n + 2_000_000n;
  const fee = 21000n * price;
  if (bal <= fee) continue;
  const w = createWalletClient({ account: acct, chain: sepolia, transport });
  const hash = await w.sendTransaction({ to: funder.address, value: bal - fee, gas: 21000n, maxFeePerGas: price, maxPriorityFeePerGas: price });
  await mined(label, hash, out.cleanup);
}
out.endedAt = new Date().toISOString();
save();
log(`\nresults: ${resultFile}`);
for (const [kk, v] of Object.entries(out.steps)) if (v.hash) log(`${kk.padEnd(12)} gas ${String(v.gasUsed).padStart(8)}  calldata ${String(v.calldataBytes).padStart(5)} B  ${v.link}`);
log(`announce calldata ${out.sizes.announceCalldataBytes} B (ephemeral key ${out.sizes.ephemeralPubKeyBytes} B, metadata ${out.sizes.metadataBytes} B)`);
