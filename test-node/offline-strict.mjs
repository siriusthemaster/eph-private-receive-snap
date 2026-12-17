// `npm run test:offline:strict`: runs `npm run test:offline` (or the command after `--`) inside an
// OS sandbox that denies every outbound connection except loopback. This closes the gap that
// test-node/offline.mjs documents: a program that is not node and ignores the proxy variables.
//
// - macOS: sandbox-exec with the profile below (outbound only to localhost and local unix sockets;
//   the mDNSResponder socket is denied, so DNS lookups fail too).
// - Linux: a new network namespace with only `lo` up, through `unshare -rn` (unprivileged user
//   namespace) or, where that is not allowed, `sudo -n unshare --net` and back to the calling user.
// - Elsewhere, or when neither works: prints SKIP and exits 0. Set OFFLINE_STRICT_REQUIRED=1 to
//   make a skip fail instead.
//
// Before the suite, a raw socket probe runs inside the same sandbox: a node process without the
// guard (NODE_OPTIONS cleared, no proxy variables) tries a TCP connect to 1.1.1.1:443 and a DNS
// lookup of example.com. If either succeeds, the sandbox is not denying the network and the run
// fails before any test starts.
//
// Usage: node test-node/offline-strict.mjs [--probe-only] [-- command args...]
import { spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const sep = args.indexOf('--');
const probeOnly = args.includes('--probe-only');
const offline = fileURLToPath(new URL('./offline.mjs', import.meta.url));
const inner = sep >= 0 ? args.slice(sep + 1) : [];
const suite = [process.execPath, offline, ...(inner.length ? ['--', ...inner] : [])];

const MACOS_PROFILE = `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket))
(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
(deny network-outbound (remote unix-socket (path-literal "/var/run/mDNSResponder")))
`;

// Exits 0 only if both the connect and the lookup fail.
const PROBE = `
const net = require('node:net'), dns = require('node:dns');
const out = [];
const tcp = new Promise((res) => {
  const s = net.connect({ host: '1.1.1.1', port: 443, timeout: 5000 });
  s.on('connect', () => { s.destroy(); res('CONNECTED'); });
  s.on('timeout', () => { s.destroy(); res('blocked (timeout)'); });
  s.on('error', (e) => res('blocked (' + e.code + ')'));
});
const look = new Promise((res) => dns.lookup('example.com', (e, a) => res(e ? 'blocked (' + e.code + ')' : 'RESOLVED ' + a)));
Promise.all([tcp, look]).then(([t, l]) => {
  console.log('[offline:strict] probe tcp 1.1.1.1:443: ' + t);
  console.log('[offline:strict] probe dns example.com: ' + l);
  process.exit(t.startsWith('blocked') && l.startsWith('blocked') ? 0 : 1);
});
`;
const probe = [process.execPath, '-e', PROBE];

function ok(cmd, extra = {}) {
  const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'ignore', ...extra });
  return r.status === 0;
}

const user = userInfo().username;
function wrapper() {
  if (process.platform === 'darwin') {
    if (ok(['/usr/bin/sandbox-exec', '-p', MACOS_PROFILE, '/usr/bin/true'])) {
      return { name: 'sandbox-exec', wrap: (cmd) => ['/usr/bin/sandbox-exec', '-p', MACOS_PROFILE, ...cmd] };
    }
    return { skip: 'sandbox-exec is missing or refused the profile' };
  }
  if (process.platform === 'linux') {
    const upLo = 'ip link set lo up 2>/dev/null || busybox ip link set lo up';
    if (ok(['unshare', '-rn', 'sh', '-c', upLo])) {
      return { name: 'unshare -rn', wrap: (cmd) => ['unshare', '-rn', 'sh', '-c', `${upLo} && exec "$@"`, 'sh', ...cmd] };
    }
    if (ok(['sudo', '-n', 'unshare', '--net', 'sh', '-c', upLo])) {
      // Root only for the namespace and `lo`; the command runs as the calling user. sudo resets the
      // environment (and may refuse -E), so the environment goes through `env -i K=V ...` instead.
      return {
        name: 'sudo unshare --net',
        wrap: (cmd, e) => [
          'sudo', '-n', 'unshare', '--net', 'sh', '-c', `${upLo} && exec sudo -n -u "$0" "$@"`, user,
          'env', '-i', ...Object.entries(e).map(([k, v]) => `${k}=${v}`), ...cmd,
        ],
      };
    }
    return { skip: 'no unprivileged user namespace and no passwordless sudo for unshare' };
  }
  return { skip: `no OS network sandbox wired for ${process.platform}` };
}

const w = wrapper();
if (w.skip) {
  const required = process.env.OFFLINE_STRICT_REQUIRED === '1';
  process.stderr.write(`[offline:strict] ${required ? 'FAIL' : 'SKIP'}: ${w.skip}. Run npm run test:offline for the guard without the OS sandbox.\n`);
  process.exit(required ? 1 : 0);
}

const probeEnv = { ...process.env, NODE_OPTIONS: '' };
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete probeEnv[k];
process.stderr.write(`[offline:strict] sandbox: ${w.name}\n`);
const p = w.wrap(probe, probeEnv);
const pr = spawnSync(p[0], p.slice(1), { stdio: 'inherit', env: probeEnv });
if (pr.status !== 0) {
  process.stderr.write('[offline:strict] FAIL: the raw socket probe was not blocked; the sandbox does not deny the network\n');
  process.exit(1);
}
if (probeOnly) process.exit(0);

const suiteEnv = { ...process.env, EPH_OFFLINE_STRICT: w.name };
const s = w.wrap(suite, suiteEnv);
const r = spawnSync(s[0], s.slice(1), { stdio: 'inherit', env: suiteEnv });
process.exit(r.status ?? 1);
