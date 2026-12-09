#!/usr/bin/env bash
# Verify the Snap against pins.json.
#   scripts/pins-check.sh          check dist/bundle.js and snap.manifest.json (run after `mm-snap build`)
#   scripts/pins-check.sh --npm    also download the pinned npm version and check its bundle and manifest
# Exits non-zero on any mismatch. Read-only apart from a temp dir.
set -euo pipefail
cd "$(dirname "$0")/.."

node - "$@" <<'NODE'
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const pins = JSON.parse(readFileSync('pins.json', 'utf8'));
const fail = [];
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function check(label, dir) {
  const bundle = readFileSync(join(dir, pins.bundle.path));
  const manifest = JSON.parse(readFileSync(join(dir, pins.manifest.path), 'utf8'));
  const got = { bytes: bundle.length, sha256: sha256(bundle), shasum: manifest.source.shasum, version: manifest.version };
  if (got.sha256 !== pins.bundle.sha256) fail.push(`${label}: bundle sha256 ${got.sha256} != pinned ${pins.bundle.sha256}`);
  if (got.bytes !== pins.bundle.bytes) fail.push(`${label}: bundle bytes ${got.bytes} != pinned ${pins.bundle.bytes}`);
  if (got.shasum !== pins.manifest.shasum) fail.push(`${label}: manifest shasum ${got.shasum} != pinned ${pins.manifest.shasum}`);
  if (got.version !== pins.version) fail.push(`${label}: manifest version ${got.version} != pinned ${pins.version}`);
  console.log(`${label}: ${JSON.stringify(got)}`);
}

check('local build', '.');

if (process.argv.includes('--npm')) {
  const tmp = mkdtempSync(join(tmpdir(), 'pins-'));
  try {
    const spec = `${pins.npm.package}@${pins.npm.version}`;
    const file = execFileSync('npm', ['pack', spec, '--silent', '--pack-destination', tmp], { encoding: 'utf8' }).trim().split('\n').pop();
    execFileSync('tar', ['-xzf', join(tmp, file), '-C', tmp]);
    check(`npm ${spec}`, join(tmp, 'package'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (fail.length) {
  console.error(`pins-check: FAIL\n- ${fail.join('\n- ')}`);
  process.exit(1);
}
console.log('pins-check: OK');
NODE
