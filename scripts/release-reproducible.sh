#!/usr/bin/env bash
# Reproducible local release build, following the z0r0z/tacit ceremony2-v1.0.0 release:
# build from one exact commit, record that commit, ship the artifacts with SHA256SUMS.
#
#   scripts/release-reproducible.sh [commit] [--out DIR] [--verify]
#
#   commit     any git revision (default HEAD); resolved to a full hash and recorded
#   --out DIR  where the artifacts go (default release-artifacts/<short hash>, gitignored)
#   --verify   build twice in two clean directories and fail if SHA256SUMS differ
#
# Local only: never publishes to npm, never creates a GitHub release, never creates or pushes a tag.
# The source is exported with "git archive <commit>", so uncommitted or untracked files never enter
# the build. Dependencies come from the committed lockfile via "npm ci". Each build runs in a fresh
# temporary directory that is removed afterwards. SOURCE_DATE_EPOCH is the commit time, and archive
# mtimes and owners are normalized so the same commit gives the same bytes.
set -euo pipefail

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

rev=HEAD
out=""
verify=0
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out=$2; shift 2 ;;
    --verify) verify=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) rev=$1; shift ;;
  esac
done

commit=$(git rev-parse --verify "$rev^{commit}")
short=$(git rev-parse --short=12 "$commit")
epoch=$(git show -s --format=%ct "$commit")
[ -n "$out" ] || out="$repo_root/release-artifacts/$short"
pkg_name=$(git show "$commit:package.json" | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).name")
pkg_version=$(git show "$commit:package.json" | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).version")
git cat-file -e "$commit:package-lock.json" 2>/dev/null || { echo "release: no package-lock.json at $commit" >&2; exit 1; }

# Build one time into $1 (an empty directory).
build_once() {
  local dest=$1 work
  work=$(mktemp -d)
  git archive --format=tar "$commit" | tar -x -C "$work"
  (
    cd "$work"
    export SOURCE_DATE_EPOCH=$epoch TZ=UTC LC_ALL=C
    npm ci --no-audit --no-fund >/dev/null
    npm run build >/dev/null
    if [ -f snap.manifest.json ]; then
      # Snap: the bundle and the manifest that pins its shasum.
      npx mm-snap manifest >/dev/null
      cp dist/bundle.js "$dest/${pkg_name}-${pkg_version}-bundle.js"
      cp snap.manifest.json "$dest/${pkg_name}-${pkg_version}-snap.manifest.json"
    fi
    # npm tarball, as npm publish would upload it, but never uploaded.
    npm pack --ignore-scripts --silent --pack-destination "$dest" >/dev/null
  )
  # Normalize the tarball: fixed mtime, owner and order, gzip without a timestamp.
  local tgz tmpn
  tgz=$(ls "$dest"/*.tgz | head -1)
  tmpn=$(mktemp -d)
  tar -xzf "$tgz" -C "$tmpn"
  tar --sort=name --mtime="@$epoch" --owner=0 --group=0 --numeric-owner -cf - -C "$tmpn" package | gzip -n -9 > "$tmpn/out.tgz"
  mv "$tmpn/out.tgz" "$tgz"
  rm -rf "$tmpn" "$work"
  printf '%s\n' "$commit" > "$dest/COMMIT"
  ( cd "$dest" && ls | grep -v '^SHA256SUMS$' | sort | xargs sha256sum > SHA256SUMS )
}

a=$(mktemp -d)
build_once "$a"
if [ "$verify" = 1 ]; then
  b=$(mktemp -d)
  build_once "$b"
  if ! cmp -s "$a/SHA256SUMS" "$b/SHA256SUMS"; then
    echo "release: NOT reproducible for $commit" >&2
    diff "$a/SHA256SUMS" "$b/SHA256SUMS" >&2 || true
    rm -rf "$a" "$b"
    exit 1
  fi
  rm -rf "$b"
  echo "release: two clean builds of $commit are identical"
fi

mkdir -p "$out"
find "$out" -mindepth 1 -maxdepth 1 -type f -delete
cp "$a"/* "$out"/
rm -rf "$a"
echo "release: built $pkg_name@$pkg_version from commit $commit"
echo "release: artifacts in $out"
cat "$out/SHA256SUMS"
echo "release: nothing published, no tag created"
