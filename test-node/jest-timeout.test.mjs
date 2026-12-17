// Unit test for test-node/jest-timeout.cjs (no jest, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { testTimeoutMs } = createRequire(import.meta.url)('./jest-timeout.cjs');

test('quiet machine keeps 60 s', () => {
  assert.equal(testTimeoutMs({}, 0.5, 8), 60_000);
  assert.equal(testTimeoutMs({}, 8, 8), 60_000);
});

test('load above the CPU count scales the timeout, capped at 4x', () => {
  assert.equal(testTimeoutMs({}, 9, 8), 120_000);
  assert.equal(testTimeoutMs({}, 25, 8), 240_000);
  assert.equal(testTimeoutMs({}, 400, 8), 240_000);
});

test('JEST_TEST_TIMEOUT wins; junk values are ignored', () => {
  assert.equal(testTimeoutMs({ JEST_TEST_TIMEOUT: '90000' }, 40, 8), 90_000);
  assert.equal(testTimeoutMs({ JEST_TEST_TIMEOUT: 'abc' }, 0, 8), 60_000);
  assert.equal(testTimeoutMs({ JEST_TEST_TIMEOUT: '0' }, 0, 8), 60_000);
});
