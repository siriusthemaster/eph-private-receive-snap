// Proves that test-node/net-guard.mjs refuses outside connections and fails the process,
// while loopback stays allowed, and that test-node/offline.mjs also catches child processes.
// Runs child processes with the guard preloaded; no network is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(new URL('./net-guard.mjs', import.meta.url));
const offline = fileURLToPath(new URL('./offline.mjs', import.meta.url));
// These children refuse connections on purpose: keep them out of the log of an outer test:offline run.
const quiet = { EPH_NET_GUARD_LOG: '' };

function runGuarded(code) {
  return spawnSync(process.execPath, ['--import', guard, '--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: { ...process.env, ...quiet, NODE_OPTIONS: '' },
    timeout: 30000,
  });
}

// Runs a command under test-node/offline.mjs (its own log and trap proxy).
function runOffline(...cmd) {
  return spawnSync(process.execPath, [offline, '--', ...cmd], {
    encoding: 'utf8',
    env: { ...process.env, ...quiet, NODE_OPTIONS: '' },
    timeout: 60000,
  });
}

function hasCurl() {
  return spawnSync('curl', ['--version'], { stdio: 'ignore' }).status === 0;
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

test('offline.mjs: a node grandchild whose exit code is ignored still fails the run', () => {
  const grandchild = "fetch('https://mainnet.infura.io/v3/x').then(() => console.log('REACHED'), () => {}).finally(() => process.exit(0))";
  const r = runOffline(
    process.execPath,
    '-e',
    `const r = require('node:child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { encoding: 'utf8' }); console.log('IGNORED', r.status, r.stdout.trim()); process.exit(0);`,
  );
  // The grandchild exits 1 through its own guard, the middle process ignores that and exits 0,
  // the shared log still fails the run.
  assert.match(r.stdout, /IGNORED 1/);
  assert.doesNotMatch(r.stdout, /REACHED/);
  assert.match(r.stderr, /outside connection\(s\) refused in this run/);
  assert.match(r.stderr, /node pid \d+: mainnet\.infura\.io:443/);
  assert.equal(r.status, 1);
});

test('offline.mjs: a proxy-aware non-node child (curl) goes to the trap and fails the run', { skip: hasCurl() ? false : 'curl not installed' }, () => {
  const r = runOffline('curl', '-sS', '-m', '20', '-o', '/dev/null', 'https://example.com/');
  assert.match(r.stderr, /proxy: CONNECT example\.com:443/);
  assert.notEqual(r.status, 0);
});

test('offline.mjs: a clean command passes and a failing one keeps its exit code', () => {
  const ok = runOffline(process.execPath, '-e', "console.log('CLEAN', process.env.SKIP_LIVE, !!process.env.HTTPS_PROXY)");
  assert.match(ok.stdout, /CLEAN 1 true/);
  assert.equal(ok.status, 0, ok.stderr);
  const bad = runOffline(process.execPath, '-e', 'process.exit(3)');
  assert.equal(bad.status, 3);
});
