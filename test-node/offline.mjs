// `npm run test:offline`: runs a command (default `npm test`) with the network guard on.
// - every node process loads test-node/net-guard.mjs through NODE_OPTIONS (jest workers and
//   node --test children included) and appends refused attempts to a shared log;
// - every proxy-aware child that is not node goes to the trap proxy of test-node/net-trap.mjs;
// - the run fails if the command fails or if the shared log is not empty at the end.
// Usage: node test-node/offline.mjs [-- command args...]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTrap, trapEnv } from './net-trap.mjs';

const sep = process.argv.indexOf('--');
const cmd = sep >= 0 ? process.argv.slice(sep + 1) : ['npm', 'test'];
const guard = fileURLToPath(new URL('./net-guard.mjs', import.meta.url));

const dir = mkdtempSync(join(tmpdir(), 'net-guard-'));
const log = join(dir, 'blocked.log');
writeFileSync(log, '');
const trap = await startTrap(log);

const env = {
  ...process.env,
  ...trapEnv(trap.url),
  SKIP_LIVE: '1',
  EPH_NET_GUARD_LOG: log,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${JSON.stringify(guard)}`.trim(),
};

const child = spawn(cmd[0], cmd.slice(1), { stdio: 'inherit', env });
const code = await new Promise((res) => {
  child.on('error', (e) => {
    process.stderr.write(`test:offline: cannot start ${cmd[0]}: ${e.message}\n`);
    res(127);
  });
  child.on('exit', (c, sig) => res(c ?? (sig ? 1 : 0)));
});
await trap.close();

const entries = readFileSync(log, 'utf8').split('\n').filter(Boolean);
rmSync(dir, { recursive: true, force: true });
if (entries.length > 0) {
  process.stderr.write(`[net-guard] ${entries.length} outside connection(s) refused in this run:\n`);
  for (const e of entries.slice(0, 50)) process.stderr.write(`  ${e}\n`);
  process.exit(code === 0 ? 1 : code);
}
process.exit(code);
