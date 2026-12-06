// Allowlist pre-checks: forbidden key-management APIs, exact permission set, no console/TODO, shasum.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const fail = [];
const bundle = readFileSync('dist/bundle.js', 'utf8');
const manifest = JSON.parse(readFileSync('snap.manifest.json', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

for (const bad of ['snap_getEntropy', 'snap_getBip32Entropy', 'snap_getBip32PublicKey', 'snap_getBip44Entropy', 'snap_manageAccounts', 'snap_getClientStatus', 'endowment:keyring', 'endowment:network-access', 'eth_sendTransaction', 'fetch(']) {
  if (bundle.includes(bad)) fail.push(`bundle contains ${bad}`);
}
const src = ['src/index.tsx', 'src/sigkeys.ts', 'src/stealth.ts', 'src/tx.ts', 'src/withdraw.ts', 'src/chains.ts'].map((f) => [f, readFileSync(f, 'utf8')]);
for (const [f, s] of src) {
  if (/console\./u.test(s)) fail.push(`${f} has console.*`);
  if (/TODO|FIXME|XXX/u.test(s)) fail.push(`${f} has a to-do comment`);
  for (const bad of ['snap_getEntropy', 'getBip32', 'getBip44', 'manageAccounts']) if (s.includes(`'${bad}`) || s.includes(`"${bad}`)) fail.push(`${f} calls ${bad}`);
}
// 0.6.0: open permissions only (no endowment:rpc, usable without allowlisting)
const expected = ['endowment:page-home', 'endowment:lifecycle-hooks', 'endowment:ethereum-provider', 'snap_dialog', 'snap_manageState'].sort();
const got = Object.keys(manifest.initialPermissions).sort();
if (JSON.stringify(got) !== JSON.stringify(expected)) fail.push(`permissions ${got} != ${expected}`);
if ('endowment:rpc' in manifest.initialPermissions) fail.push('endowment:rpc must not be requested');
if (/onRpcRequest/u.test(bundle)) fail.push('bundle exports onRpcRequest');
if (manifest.version !== pkg.version) fail.push('version mismatch package.json vs manifest');
if (manifest.source.location.npm.packageName !== pkg.name) fail.push('packageName mismatch');
if (manifest.repository.url !== pkg.repository.url) fail.push('repository url mismatch');
if (/metamask|snap|meta|mask/iu.test(manifest.proposedName)) fail.push('proposedName uses a forbidden word');
if (manifest.description.length > 280) fail.push('description too long');
// sha256 of bundle exists in manifest shasum computation (mm-snap manifest checks the full shasum)
const bundleSha = createHash('sha256').update(bundle).digest('base64');
console.log(JSON.stringify({ bundleBytes: bundle.length, bundleSha256: bundleSha, manifestShasum: manifest.source.shasum, permissions: got }, null, 2));
const srcSig = readFileSync('src/sigkeys.ts', 'utf8');
if (/PIN:\s*\$\{/u.test(srcSig) || /PIN:\s*\$\{/u.test(bundle)) fail.push('signed-message builder interpolates a PIN');
if (!srcSig.includes('unlock my private receive keys (v2)')) fail.push('keys message is not v2');

if (fail.length) {
  console.error(`FAIL\n- ${fail.join('\n- ')}`);
  process.exit(1);
}
console.log('verify-bundle: OK');
