// A-438, rule adopted from z0r0z/tacit PR 495: recovery from empty local state, with the snap's own code.
//
// On a local anvil mainnet fork a sender pays a receiver and a decoy (scheme 1 and scheme 3) over 2000+ blocks,
// through the canonical Announcer that already exists on mainnet. Then, with no snap state (no stored keys, no
// found list, no cursor), the receiver does what unlock does: the wallet signs keysMessage() with personal_sign,
// the PIN is typed again, and keysV3FromSignatureAndPin restores the generation 3 keys. The snap scanners
// (checkAnnouncement for scheme 1, scanPq for scheme 3) read every Announcer log from the fork block on and must
// recover every payment it was sent and nothing else. A foreign wallet (another account) recovers 0.
//
// Run: npm run test:fork  (needs anvil; FORK_URL overrides the public mainnet RPC; SKIP_LIVE=1 skips it).
// Everything is sent to 127.0.0.1. The fork URL is only read for state at the fork block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { privateKeyToAccount } from 'viem/accounts';

const MIN_BLOCKS = 2000;
const PIN = 'a438-recovery-pin';
const FORK_URL = process.env.FORK_URL || 'https://ethereum-rpc.publicnode.com';
// Anvil default dev accounts (public test mnemonic), unlocked inside anvil.
const [SENDER, RECEIVER, FOREIGN, DECOY] = [
  '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
  '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
];
const skip = process.env.SKIP_LIVE === '1' ? 'SKIP_LIVE=1' : spawnSync('anvil', ['--version']).status === 0 ? false : 'anvil not installed';

const hex = (b) => `0x${Buffer.from(b).toString('hex')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function post(url, body) {
  return (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
}

/**
 * Speed only: each block mined on a fork makes anvil fetch the EIP-2935 and EIP-4788 ring slot it overwrites from the
 * remote RPC (about 0.3 s per block). Set every ring slot locally first, in batched calls to 127.0.0.1. The fork then
 * answers 0 for block hashes and beacon roots older than the fork, which this test never reads.
 */
async function warmSystemContracts(url) {
  const zero = `0x${'0'.repeat(64)}`;
  const slot = (n) => `0x${n.toString(16).padStart(64, '0')}`;
  const calls = [];
  for (let i = 0; i < 8191; i++) calls.push(['0x0000F90827F1C53a10cb7A02335B175320002935', slot(i), zero]);
  for (let i = 0; i < 2 * 8191; i++) calls.push(['0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02', slot(i), zero]);
  for (let a = 0; a < calls.length; a += 2000) {
    const out = await post(url, calls.slice(a, a + 2000).map((params, k) => ({ jsonrpc: '2.0', id: a + k, method: 'anvil_setStorageAt', params })));
    const bad = out.find((r) => r.error);
    if (bad) throw new Error(`anvil_setStorageAt: ${bad.error.message}`);
  }
}

async function startFork() {
  const port = await freePort();
  const proc = spawn('anvil', ['--fork-url', FORK_URL, '--port', String(port), '--host', '127.0.0.1', '--silent', '--no-storage-caching'], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  let id = 0;
  const rpc = async (method, params = []) => {
    const r = await post(url, { jsonrpc: '2.0', id: ++id, method, params });
    if (r.error) throw new Error(`${method}: ${r.error.message}`);
    return r.result;
  };
  const stop = () => proc.exitCode === null && proc.kill('SIGTERM');
  for (let i = 0; i < 240; i++) {
    if (proc.exitCode !== null) throw new Error(`anvil exited with code ${proc.exitCode}`);
    try {
      const chainId = Number(await rpc('eth_chainId'));
      const forkBlock = Number(await rpc('eth_blockNumber'));
      await warmSystemContracts(url);
      return { rpc, chainId, forkBlock, stop };
    } catch {
      await sleep(250);
    }
  }
  stop();
  throw new Error('anvil fork did not come up within 60 s');
}

async function send(rpc, tx) {
  const hash = await rpc('eth_sendTransaction', [{ value: '0x0', data: '0x', ...tx }]);
  for (let i = 0; i < 100; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]);
    if (r) {
      if (r.status !== '0x1') throw new Error(`tx ${hash} reverted`);
      return r;
    }
    await sleep(100);
  }
  throw new Error(`no receipt for ${hash}`);
}

async function getLogsPaged(rpc, filter, from, to, page = 500) {
  const logs = [];
  let pages = 0;
  for (let a = from; a <= to; a += page) {
    const b = Math.min(a + page - 1, to);
    logs.push(...(await rpc('eth_getLogs', [{ ...filter, fromBlock: `0x${a.toString(16)}`, toBlock: `0x${b.toString(16)}` }])));
    pages++;
  }
  return { logs, pages };
}

function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const out = join(mkdtempSync(join(tmpdir(), 'a438-')), 'fork.mjs');
await build({ entryPoints: ['test-node/fork-entry.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const P = await import(out);

test('A-438 snap recovery from empty state on an anvil mainnet fork after 2000+ blocks', { skip, timeout: 600_000 }, async () => {
  const fork = await startFork();
  try {
    const { rpc, chainId, forkBlock } = fork;
    assert.equal(chainId, 1, 'fork must be Ethereum mainnet');
    assert.notEqual(await rpc('eth_getCode', [P.ANNOUNCER, 'latest']), '0x', 'canonical Announcer exists at the fork block');

    // Unlock, as the snap does it: personal_sign of the fixed message by the wallet, then the PIN.
    const unlock = async (account) => {
      const msg = `0x${Buffer.from(P.keysMessage(), 'utf8').toString('hex')}`;
      const sig = await rpc('personal_sign', [msg, account]);
      assert.equal(await rpc('personal_sign', [msg, account]), sig, 'wallet signs deterministically');
      const { keys, pqMaster } = P.keysV3FromSignatureAndPin(sig, PIN);
      return { keys, pq: P.pqKeysFromMaster(hex(pqMaster)) };
    };

    // Sender side: only the public meta-addresses. These objects are not used again.
    const pub = {};
    for (const [who, acct] of [['receiver', RECEIVER], ['decoy', DECOY]]) {
      const u = await unlock(acct);
      pub[who] = { meta1: u.keys.meta, meta3: u.pq.metaAddress };
    }
    const plan = [];
    for (let i = 0; i < 5; i++) plan.push({ who: 'receiver', scheme: 1 }, { who: 'receiver', scheme: 3 });
    for (let i = 0; i < 4; i++) plan.push({ who: 'decoy', scheme: 1 }, { who: 'decoy', scheme: 3 });
    const rand = prng(5564);
    plan.sort(() => rand() - 0.5);

    const expected = new Map();
    for (const [i, p] of plan.entries()) {
      await rpc('anvil_mine', [`0x${(90 + Math.floor(rand() * 40)).toString(16)}`]);
      const amount = 10n ** 15n * BigInt(i + 1);
      const prepared = p.scheme === 1
        ? P.preparePayment({ metaAddress: pub[p.who].meta1, amountWei: amount })
        : P.preparePqPayment({ metaAddress: pub[p.who].meta3, amountWei: amount });
      await send(rpc, { from: SENDER, ...prepared.sendTx });
      const r = await send(rpc, { from: SENDER, ...prepared.announceTx });
      if (p.who === 'receiver') expected.set(prepared.stealthAddress.toLowerCase(), { scheme: p.scheme, amount, block: Number(r.blockNumber) });
    }
    const head0 = Number(await rpc('eth_blockNumber'));
    await rpc('anvil_mine', [`0x${(Math.max(0, forkBlock + MIN_BLOCKS + 1 - head0) + 50).toString(16)}`]);
    const head = Number(await rpc('eth_blockNumber'));
    const from = forkBlock + 1;
    assert.ok(head - from + 1 >= MIN_BLOCKS, `range ${from}..${head} spans ${MIN_BLOCKS}+ blocks`);

    // Receiver side, empty snap state: unlock again, then the snap's own scanners over every page.
    const recover = async (account) => {
      const { keys, pq } = await unlock(account);
      const s1 = await getLogsPaged(rpc, { address: P.ANNOUNCER, topics: [P.ANNOUNCEMENT_TOPIC, P.SCHEME_TOPIC] }, from, head);
      const s3 = await getLogsPaged(rpc, { address: P.ANNOUNCER, topics: [P.ANNOUNCEMENT_TOPIC, P.PQ_SCHEME_TOPIC] }, from, head);
      const found = [];
      for (const log of s1.logs) {
        const a = P.decodeAnnouncementLog(log);
        if (!a || !P.checkAnnouncement(keys, a.ephemeralPublicKey, a.viewTag, a.stealthAddress)) continue;
        const priv = P.stealthPrivateKey(keys, a.ephemeralPublicKey);
        found.push({ scheme: 1, addr: a.stealthAddress.toLowerCase(), amount: BigInt(`0x${a.metadata.slice(2 + 50, 2 + 114)}`), priv });
      }
      for (const f of P.scanPq(pq, s3.logs).found) {
        const priv = P.pqStealthPrivateKey(pq, f.pqLog, f.stealthAddress);
        found.push({ scheme: 3, addr: f.stealthAddress.toLowerCase(), amount: BigInt(f.amountWei), priv });
      }
      return { s1, s3, found };
    };

    const own = await recover(RECEIVER);
    assert.equal(own.s1.logs.length + own.s3.logs.length, plan.length, 'every announcement in range is read');
    assert.equal(own.found.length, expected.size, 'recovers every payment, no more');
    for (const f of own.found) {
      const e = expected.get(f.addr);
      assert.ok(e, `unexpected match ${f.addr}`);
      assert.equal(f.scheme, e.scheme);
      assert.equal(f.amount, e.amount, 'announced amount');
      assert.equal(BigInt(await rpc('eth_getBalance', [f.addr, 'latest'])), e.amount, 'funds at the stealth address');
      assert.equal(privateKeyToAccount(hex(f.priv)).address.toLowerCase(), f.addr, 'recovered key controls the stealth address');
    }

    const foreign = await recover(FOREIGN);
    assert.equal(foreign.found.length, 0, 'foreign wallet keys recover 0 payments');

    const blocks = [...expected.values()].map((e) => e.block);
    console.log(
      `A-438 RESULT ${JSON.stringify({
        repo: 'eph-private-receive-snap',
        chainId,
        forkBlock,
        scanRange: [from, head],
        blocksScanned: head - from + 1,
        announcements: own.s1.logs.length + own.s3.logs.length,
        scheme1Announcements: own.s1.logs.length,
        scheme3Announcements: own.s3.logs.length,
        getLogsPages: own.s1.pages + own.s3.pages,
        sentToReceiver: expected.size,
        recovered: own.found.length,
        recoveredScheme1: own.found.filter((f) => f.scheme === 1).length,
        recoveredScheme3: own.found.filter((f) => f.scheme === 3).length,
        receiverPaymentBlocks: [Math.min(...blocks), Math.max(...blocks)],
        foreignRecovered: foreign.found.length,
      })}`,
    );
  } finally {
    fork.stop();
  }
});
