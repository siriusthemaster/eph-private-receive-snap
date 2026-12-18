// ERC-8441 scheme 3 conformance suite (erc8441-ts, 19 cases) against scripts/erc8441-adapter.mjs.
// Needs an erc8441-ts checkout: ERC8441_TS_DIR=/path/to/erc8441-ts (node_modules installed there).
// Skipped without it, so test:offline stays offline and unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.ERC8441_TS_DIR;
const runner = dir ? join(dir, 'conformance', 'run.ts') : '';

test('ERC-8441 conformance suite against the snap adapter', { skip: dir && existsSync(runner) ? false : 'set ERC8441_TS_DIR to an erc8441-ts checkout' }, () => {
  const r = spawnSync(process.execPath, [runner, 'scripts/erc8441-adapter.mjs'], { encoding: 'utf8' });

  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /19\/19 cases pass/u);
});
