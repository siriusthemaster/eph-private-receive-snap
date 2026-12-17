// Tests for scripts/check-node-modules.mjs (the build preflight). Each case builds a small
// project in a temporary directory; nothing touches the real node_modules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-node-modules.mjs');

function run(root, env = {}) {
  const r = spawnSync(process.execPath, [script, root], {
    encoding: 'utf8',
    env: { ...process.env, SNAP_PREFLIGHT_WARN_ONLY: '', ...env },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

// A project with one dependency; withModules puts its own node_modules next to it.
function project(base, name, withModules) {
  const root = join(base, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name, dependencies: { dep: '1.0.0' } }));
  if (withModules) installDep(join(root, 'node_modules'));
  return root;
}

function installDep(nm) {
  mkdirSync(join(nm, 'dep'), { recursive: true });
  writeFileSync(join(nm, 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
}

function withTmp(fn) {
  const base = mkdtempSync(join(tmpdir(), 'preflight-'));
  try {
    fn(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test('passes when node_modules is the project own directory', () =>
  withTmp((base) => {
    const r = run(project(base, 'own', true));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /own directory/);
  }));

test('fails when node_modules is a symlink', () =>
  withTmp((base) => {
    const donor = project(base, 'donor', true);
    const root = project(base, 'linked', false);
    symlinkSync(join(donor, 'node_modules'), join(root, 'node_modules'), 'dir');
    const r = run(root);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /is a symlink/);
  }));

test('fails when node_modules is missing and a parent has one', () =>
  withTmp((base) => {
    const parent = project(base, 'parent', true);
    const root = project(parent, 'inner', false);
    const r = run(root);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /is missing/);
  }));

test('fails when a dependency is not in the own node_modules', () =>
  withTmp((base) => {
    const root = project(base, 'partial', false);
    mkdirSync(join(root, 'node_modules'));
    const r = run(root);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /dep is not installed/);
  }));

test('SNAP_PREFLIGHT_WARN_ONLY=1 turns the failure into a warning', () =>
  withTmp((base) => {
    const donor = project(base, 'donor', true);
    const root = project(base, 'linked', false);
    symlinkSync(join(donor, 'node_modules'), join(root, 'node_modules'), 'dir');
    const r = run(root, { SNAP_PREFLIGHT_WARN_ONLY: '1' });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /preflight warning: .*is a symlink/);
  }));
