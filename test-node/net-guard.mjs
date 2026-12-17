// Network guard for `npm run test:offline` (loaded with `node --import`, see package.json).
// Every outside connection is refused and recorded: TCP, TLS, http, https, fetch and undici
// all open their sockets through net.Socket#connect. Loopback and IPC stay allowed
// (snaps-jest serves the bundle on localhost). A refused connection fails the run:
// jest fails the test through test-node/jest-net-guard.mjs, any other process exits non zero.
//
// Child processes: NODE_OPTIONS is inherited, so node children load this guard too. When
// EPH_NET_GUARD_LOG names a file (test-node/offline.mjs sets it), every refused attempt is also
// appended there, so an attempt in a child whose exit code nobody checks still fails the run.
// Children that are not node (anvil, curl) are covered by the trap proxy in test-node/net-trap.mjs
// only if they honor HTTP_PROXY / HTTPS_PROXY; see docs/OFFLINE-TESTS.md for what stays uncovered.
import net from 'node:net';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1']);

function isLoopback(host) {
  if (host === undefined || host === null || host === '') return true; // node defaults to localhost
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return LOOPBACK.has(h) || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h);
}

if (!net.__ephNetGuard) {
  const guard = { blocked: [], reportedCount: 0 };
  net.__ephNetGuard = guard;

  const record = (what) => {
    guard.blocked.push(what);
    process.stderr.write(`[net-guard] BLOCKED outside connection: ${what}\n`);
    const log = process.env.EPH_NET_GUARD_LOG;
    if (log) {
      try {
        appendFileSync(log, `node pid ${process.pid}: ${what}\n`);
      } catch {
        // the process still fails through its own exit code
      }
    }
  };

  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    let opts = args[0];
    if (Array.isArray(opts)) opts = opts[0]; // internal normalized form
    if (typeof opts === 'number' || (typeof opts === 'string' && /^\d+$/.test(opts))) {
      opts = { port: opts, host: typeof args[1] === 'string' ? args[1] : undefined };
    }
    if (opts && typeof opts === 'object' && !opts.path && !isLoopback(opts.host)) {
      const target = `${opts.host}:${opts.port}`;
      record(target);
      const err = new Error(`net-guard: outside connection to ${target} refused (test:offline)`);
      err.code = 'ENETGUARD';
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return origConnect.apply(this, args);
  };

  // Name resolution for outside hosts is refused as well, so no DNS query leaves the machine.
  const origLookup = dns.lookup;
  dns.lookup = function guardedLookup(hostname, options, callback) {
    if (!isLoopback(hostname)) {
      record(`dns ${hostname}`);
      const cb = typeof options === 'function' ? options : callback;
      const err = new Error(`net-guard: DNS lookup of ${hostname} refused (test:offline)`);
      err.code = 'ENETGUARD';
      process.nextTick(() => cb(err));
      return {};
    }
    return origLookup.call(this, hostname, options, callback);
  };
  const origPromiseLookup = dns.promises.lookup;
  dns.promises.lookup = async function guardedPromiseLookup(hostname, options) {
    if (!isLoopback(hostname)) {
      record(`dns ${hostname}`);
      const err = new Error(`net-guard: DNS lookup of ${hostname} refused (test:offline)`);
      err.code = 'ENETGUARD';
      throw err;
    }
    return origPromiseLookup.call(this, hostname, options);
  };

  process.on('exit', (code) => {
    const unreported = guard.blocked.length - guard.reportedCount;
    if (unreported > 0) {
      process.stderr.write(`[net-guard] ${unreported} outside connection(s) refused, failing this process\n`);
      if (code === 0) process.exitCode = 1;
    }
  });
}
