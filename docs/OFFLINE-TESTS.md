# Offline tests: what the network guard covers

`npm run test:offline` runs `npm test` through `test-node/offline.mjs` with three layers:

| Process | How an outside connection is stopped | How the run fails |
| --- | --- | --- |
| node, including jest workers and `node --test` children | `test-node/net-guard.mjs`, preloaded through `NODE_OPTIONS`, refuses non-loopback sockets and DNS lookups (`ENETGUARD`) | jest: the test fails (`test-node/jest-net-guard.mjs`); any node process exits 1; every attempt is also written to a shared log |
| node grandchild whose exit code nobody checks | same guard, inherited through `NODE_OPTIONS` | the shared log is not empty, so `offline.mjs` exits 1 |
| other programs that honor `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` (curl, git, most Rust and Go HTTP clients) | the proxy variables point at the trap proxy in `test-node/net-trap.mjs`, which answers 403 and forwards nothing | the trap writes the target to the shared log, so `offline.mjs` exits 1 |

Loopback stays direct (`NO_PROXY=localhost,127.0.0.1,::1`), so the local snap server and anvil keep working.

## Not covered

- A program that is not node and ignores the proxy variables (raw sockets, its own DNS resolver,
  native addons that open sockets outside `net.Socket`).
- A node child started with an environment that drops `NODE_OPTIONS` (for example `env: { PATH }`).
  It runs without the guard. None of the current tests does this.
- UDP and DNS from non-node programs.

The test suite today starts one program that is not node: `anvil` in `test-node/pq-e2e.test.mjs`,
on loopback and without `--fork-url`, so it opens no outside connection.

For a hard guarantee use the strict mode below.

## Strict mode: `npm run test:offline:strict`

`test-node/offline-strict.mjs` runs `npm run test:offline` (all three layers above stay on) inside
an OS sandbox that denies every outbound connection except loopback:

| Platform | Sandbox |
| --- | --- |
| macOS | `sandbox-exec` with an inline profile: `network-outbound` denied except `localhost` and local unix sockets; the mDNSResponder socket is denied, so DNS fails as well |
| Linux | a new network namespace with only `lo` up: `unshare -rn` (unprivileged user namespace), or `sudo -n unshare --net` and back to the calling user with its environment where unprivileged namespaces are off (Ubuntu 24.04 default, GitHub runners) |
| other, or neither works | prints `SKIP` and exits 0; `OFFLINE_STRICT_REQUIRED=1` turns the skip into a failure |

Before the suite starts, the same sandbox runs a raw socket probe: a node process without the guard
and without proxy variables tries a TCP connect to 1.1.1.1:443 and a DNS lookup of example.com.
Both must fail, otherwise the run stops with `the raw socket probe was not blocked`. So a strict
run that passes has shown, in that run, that a program ignoring the proxy variables could not get
out. `node test-node/offline-strict.mjs --probe-only` runs only the probe;
`node test-node/offline-strict.mjs -- <cmd>` runs any command this way.

Limits: `sandbox-exec` is marked deprecated by Apple (it still works on macOS 14). If a later macOS
removes it, strict mode skips on macOS and `test:offline` keeps its current coverage. On Linux the
namespace blocks the whole network stack for every process in it, including UDP and raw sockets.
