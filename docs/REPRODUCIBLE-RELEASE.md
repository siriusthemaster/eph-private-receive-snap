# Reproducible release build

`scripts/release-reproducible.sh` builds release artifacts from one exact commit, the way the
[z0r0z/tacit ceremony2-v1.0.0 release](https://github.com/z0r0z/tacit/releases/tag/ceremony2-v1.0.0)
names the commit it was built from and ships `SHA256SUMS`.

```
scripts/release-reproducible.sh                 # HEAD
scripts/release-reproducible.sh v0.8.1 --verify # a tag or any revision, built twice and compared
scripts/release-reproducible.sh <commit> --out /tmp/rel
```

What it does:

1. Resolves the revision to a full commit hash and exports exactly that commit with `git archive`, so uncommitted or untracked files never enter the build.
2. Installs dependencies from the committed `package-lock.json` with `npm ci` in a fresh temporary directory, then builds.
3. Writes the artifacts to `release-artifacts/<short hash>/` (gitignored): the npm tarball (normalized: sorted entries, mtime = commit time, no owner names, gzip without timestamp), the Snap bundle `dist/bundle.js` and `snap.manifest.json`, plus a `COMMIT` file with the full hash.
4. Writes `SHA256SUMS` over all artifacts and `COMMIT`.
5. With `--verify`, builds a second time in another clean directory and exits non-zero if `SHA256SUMS` differ.

To check a download:

```
sha256sum -c SHA256SUMS
cat COMMIT
```

The script is local only. It never runs `npm publish`, never creates a GitHub release and never creates or pushes a tag. Publishing stays a separate, manual step.
