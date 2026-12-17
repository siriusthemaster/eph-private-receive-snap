# Why a local build can change the manifest shasum

`mm-snap build` recomputes `source.shasum` in `snap.manifest.json` from the bundle, the manifest
(without the shasum) and the icon, and rewrites the file when the value differs. The published
0.8.2 bundle rebuilds byte for byte from `aa78e5a` (see `RELEASES.md` on main), so a changed
shasum after a build means the local bundle differs from the published one.

## Cause found: where `node_modules` sits

Webpack in production mode gives every module a numeric id derived from a hash of the module path
relative to the project directory. A CommonJS dependency that stays a separate module in the bundle
(`fast-safe-stringify`, pulled in by the snaps SDK) keeps that id in the output. When `node_modules`
is not a real directory inside the project, the relative path changes, the id changes, and so do
the bundle and the shasum. The bundle length stays the same.

Measured on release/0.8.2 (`aa78e5a`), Node 22.23.2, `@metamask/snaps-cli` 8.4.1, webpack 5.113.0:

| Build setup | bundle sha256 | manifest shasum |
| --- | --- | --- |
| fresh clone, `npm ci`, `npm run build` | `1543a7af...6a7a` (equals npm 0.8.2) | unchanged, `Q7IgyAnO...9so=` |
| same, with Node 24.14.0 | `1543a7af...6a7a` | unchanged |
| release/0.8.2 merged with the test-only branch `claude/c-C-026-network-guard` | `1543a7af...6a7a` | unchanged |
| `git worktree` outside the clone, `node_modules` a symlink to the clone's | `21ea2a23...6dc5` | changed to `m+mNzf92...884s=` |
| `git worktree` inside the clone, no own `node_modules` (resolved from the parent) | `65516078...d7be` | changed to `hfBmq9iJ...dpg=` |

In both changed builds the only difference in the bundle is the id of that one module
(`463` in the published bundle, `392` and `763` in the others), in its definition and its one
`require` call.

## How to build so the shasum stays put

- Build in a directory that has its own `node_modules`, installed with `npm ci` from the
  committed lockfile. No symlinked or shared `node_modules`, no worktree that borrows the parent's.
- `scripts/release-reproducible.sh` already does this (`git archive` into a temporary directory,
  then `npm ci`), and so do the CI jobs (fresh checkout, `npm ci`).
- `npm run build`, `npm run build:clean`, `npm start` and `prepublishOnly` run a preflight first
  (`npm run preflight`, `scripts/check-node-modules.mjs`). It stops the build when `node_modules`
  is missing, a symlink, not the project's own directory, lacks a package from `package.json`, or
  when `fast-safe-stringify` resolves from outside it. `SNAP_PREFLIGHT_WARN_ONLY=1` turns the stop
  into a warning; a manifest from such a build is not for committing. Calling `npx mm-snap build`
  directly (as the CI jobs do, after a fresh `npm ci`) skips the preflight.
- If `git status` shows `snap.manifest.json` modified after a build, do not commit it. Check where
  `node_modules` comes from first (`ls -ld node_modules`, `node -p "require.resolve('fast-safe-stringify')"`).

Node version (22 or 24) and the merge with test-only changes did not change the bundle in these runs.
