/* global require, module, process */
/* eslint-disable @typescript-eslint/no-require-imports -- jest.config.js is CommonJS and loads this file */
// Per-test timeout for jest (jest.config.js). The snap suites run the bundle in a simulated
// execution environment and wait on timers, so on a machine that is busy with other work a test
// that needs 20 s alone can pass 60 s. Measured runs: reports C-026 and C-063 in eph-hq.
//   JEST_TEST_TIMEOUT=<ms>  fixed value, wins over everything
//   otherwise               60 s times the 1-minute load per CPU, rounded up, between 1 and 4
// A quiet machine and CI keep 60 s, so a real hang still fails quickly there.
const os = require('node:os');

const BASE_MS = 60_000;
const MAX_FACTOR = 4;

function testTimeoutMs(env = process.env, load1 = os.loadavg()[0], cpus = os.cpus().length || 1) {
  const fixed = Number(env.JEST_TEST_TIMEOUT);
  if (Number.isFinite(fixed) && fixed > 0) return Math.round(fixed);
  const factor = Math.min(MAX_FACTOR, Math.max(1, Math.ceil(load1 / cpus)));
  return BASE_MS * factor;
}

module.exports = { testTimeoutMs, BASE_MS, MAX_FACTOR };
