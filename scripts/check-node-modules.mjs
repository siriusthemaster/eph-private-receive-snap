#!/usr/bin/env node
// Build preflight: refuse to build when node_modules is not the project's own directory.
//
//   node scripts/check-node-modules.mjs [project root]
//
// Webpack (mm-snap build) gives modules ids derived from their path relative to the project.
// When node_modules is a symlink, or missing so that packages resolve from a parent directory,
// one module id in the bundle changes, and with it the bundle hash and the manifest shasum
// (docs/MANIFEST-SHASUM.md). This check runs before `npm run build`, `build:clean` and `start`.
//
// It fails (exit 1) when:
//   - <root>/node_modules is missing, is a symlink, or is not a directory
//   - its real path is not <real root>/node_modules
//   - a package named in package.json (dependencies, devDependencies) is not installed in it
//   - fast-safe-stringify, the module whose id moved, resolves from outside it
// SNAP_PREFLIGHT_WARN_ONLY=1 prints the same problems as a warning and exits 0.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkNodeModules(root) {
  const problems = [];
  const nm = join(root, 'node_modules');
  let stat;
  try {
    stat = lstatSync(nm);
  } catch {
    problems.push(`${nm} is missing, so packages would resolve from a parent directory. Run npm ci in ${root}.`);
    return { problems, checked: 0 };
  }
  if (stat.isSymbolicLink()) {
    problems.push(`${nm} is a symlink to ${realpathSync(nm)}. Remove it and run npm ci in ${root}.`);
    return { problems, checked: 0 };
  }
  if (!stat.isDirectory()) {
    problems.push(`${nm} is not a directory.`);
    return { problems, checked: 0 };
  }
  const realNm = join(realpathSync(root), 'node_modules');
  if (realpathSync(nm) !== realNm) {
    problems.push(`${nm} resolves to ${realpathSync(nm)}, not ${realNm}.`);
  }

  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
  for (const name of names) {
    if (!existsSync(join(nm, name, 'package.json'))) {
      problems.push(`${name} is not installed in ${nm}.`);
    }
  }

  let checked = names.length;
  const sdkPkg = join(nm, '@metamask', 'snaps-sdk', 'package.json');
  if (existsSync(sdkPkg)) {
    checked += 1;
    try {
      const found = realpathSync(createRequire(sdkPkg).resolve('fast-safe-stringify'));
      if (!found.startsWith(realNm + sep)) {
        problems.push(`fast-safe-stringify resolves to ${found}, outside ${realNm}.`);
      }
    } catch {
      problems.push('fast-safe-stringify cannot be resolved from @metamask/snaps-sdk.');
    }
  }
  return { problems, checked };
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(process.argv[2] ?? join(here, '..'));
  const { problems, checked } = checkNodeModules(root);
  if (problems.length === 0) {
    console.log(`preflight: node_modules is the project's own directory (${checked} packages checked)`);
    return 0;
  }
  const warnOnly = process.env.SNAP_PREFLIGHT_WARN_ONLY === '1';
  const label = warnOnly ? 'preflight warning' : 'preflight failed';
  for (const p of problems) console.error(`${label}: ${p}`);
  console.error(
    `${label}: a build here can change the bundle and the manifest shasum (docs/MANIFEST-SHASUM.md).` +
      (warnOnly ? '' : ' Set SNAP_PREFLIGHT_WARN_ONLY=1 to build anyway; do not commit the manifest then.'),
  );
  return warnOnly ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
