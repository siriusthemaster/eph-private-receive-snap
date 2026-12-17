// Proves that test-node/net-guard.mjs refuses outside connections and fails the process,
// while loopback stays allowed. Runs child processes with the guard preloaded; no network is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(new URL('./net-guard.mjs', import.meta.url));

function runGuarded(code) {
  return spawnSync(process.execPath, ['--import', guard, '--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '' },
    timeout: 30000,
  });
}

test('fetch to an outside host is refused and the process exits non zero', () => {
  const r = runGuarded(
    "try { await fetch('https://mainnet.infura.io/v3/x', { method: 'POST', body: '{}' }); console.log('REACHED'); } catch (e) { console.log('REFUSED', e.cause?.code ?? e.code); }",
  );
  assert.match(r.stdout, /REFUSED ENETGUARD/);
  assert.doesNotMatch(r.stdout, /REACHED/);
  assert.match(r.stderr, /BLOCKED outside connection: mainnet\.infura\.io:443/);
  assert.equal(r.status, 1);
});

test('https.request and a raw socket to an outside IP are refused', () => {
  const r = runGuarded(
    "import https from 'node:https'; import net from 'node:net';" +
      "await new Promise((res) => { const q = https.request('https://cloudflare-eth.com/', (s) => { console.log('REACHED'); s.resume(); res(); }); q.on('error', (e) => { console.log('HTTPS', e.code); res(); }); q.end(); });" +
      "await new Promise((res) => { const s = net.connect(443, '1.1.1.1'); s.on('connect', () => { console.log('REACHED'); res(); }); s.on('error', (e) => { console.log('NET', e.code); res(); }); });",
  );
  assert.match(r.stdout, /HTTPS ENETGUARD/);
  assert.match(r.stdout, /NET ENETGUARD/);
  assert.doesNotMatch(r.stdout, /REACHED/);
  assert.equal(r.status, 1);
});

test('loopback stays allowed and a clean run exits zero', () => {
  const r = runGuarded(
    "import http from 'node:http';" +
      "const srv = http.createServer((q, s) => s.end('ok')); await new Promise((res) => srv.listen(0, '127.0.0.1', res));" +
      "const { port } = srv.address(); const body = await (await fetch(`http://localhost:${port}/`)).text(); console.log('BODY', body); srv.close();",
  );
  assert.match(r.stdout, /BODY ok/);
  assert.equal(r.status, 0, r.stderr);
});
