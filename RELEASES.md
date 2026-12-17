# Release records

One section per published npm version of `eph-private-receive-snap`: the exact bytes that npm serves, the Snap bundle inside them, and the commit they were built from. `pins.json` holds the expected bundle hash for the version on `main`; this file keeps the record for every release, including ones not yet merged to `main`.

Maintainer: Sirius (@siriusthemaster)

## 0.8.2 (npm `latest`)

| | |
|---|---|
| Package | `eph-private-receive-snap@0.8.2` |
| Tarball | `eph-private-receive-snap-0.8.2.tgz` |
| Tarball SHA256 | `419216dac39de3716654ff6b0ee4fc5b2bbf9edfd42bc296407e9219f3b43499` |
| npm integrity | `sha512-qlxV9tWUXePA0SrepNYQjiozBsIUxuGsd6DqKNDSQODSL+eMNr0lAjkbO0/TryhwWHELfVuOyQXBGUKRANTijw==` |
| npm shasum (SHA1) | `790182488f03833d0781e85888f711368ec3a3c1` |
| `dist/bundle.js` | 183622 bytes, SHA256 `1543a7af5ed0f6f57cb6bb1c7f2f1bbe8f490f2aecdbfe3f1bd6d01b47ab6a7a` |
| `snap.manifest.json` shasum | `Q7IgyAnOQfA/NATJdbNE0X9xzedRWDyNrHtyz8co9so=` |
| Source commit | `aa78e5a58b74196ff5ea2d94f4b59fec8bfb05ab` (npm `gitHead`, branch `release/0.8.2`) |
| Published | 2026-12-16T19:54:56Z (npm `time`) |

Notes: there is no `v0.8.2` tag, and commit `aa78e5a` is not on `main` yet (`main` is at 0.8.1). `pins.json` on `main` still pins 0.8.1.

### How this record was made (17 Dec 2026)

1. `npm pack eph-private-receive-snap@0.8.2` into an empty directory, then `shasum -a 256` and `openssl dgst -sha512 -binary | base64` on the tarball. The SHA512 and SHA1 equal `dist.integrity` and `dist.shasum` from `npm view`.
2. A second download after `npm cache clean --force` gave the same tarball SHA256, SHA512 and bundle SHA256.
3. Rebuild from source: `git archive aa78e5a`, `npm ci`, `npm run build` (`mm-snap build`), `npx mm-snap manifest` (Node 22, `SOURCE_DATE_EPOCH` = commit time, `TZ=UTC`). The rebuilt `dist/bundle.js` is byte-identical to the one in the npm tarball, and the manifest shasum equals both the published manifest and the manifest committed at `aa78e5a`.

## 0.8.1

| | |
|---|---|
| Package | `eph-private-receive-snap@0.8.1` |
| Tarball SHA256 | `bfa2a7605d9333b18fd081d555717ef60b0319be62b139e6461553c2706081ea` |
| npm integrity | `sha512-FKbdKtwuoelX1sWhNa59+TbFYeYcoYRxsxc5Scfbyj8tgVq7AFSmYgCEDdRAvJWl3TvRMR6kEHldvnO1Jlj51w==` |
| npm shasum (SHA1) | `f145fced8c6263faf0e3646effa0c32aef81d67d` |
| `dist/bundle.js` | 179505 bytes, SHA256 `e3ba9e63c85f673e21962be81935bf939f33e7de84309321caf18b45e07fc78c` (equals `pins.json`) |
| `snap.manifest.json` shasum | `5zzvfwfuMQ1fYkJMNqiHPn777wm+5GT8+PzbdJHB9xE=` (equals `pins.json`) |
| Source commit | npm `gitHead` and tag `v0.8.1`: `5a517ef74ba7ae2704640cba9436e5d213a31e45`; `pins.json` names `73cca48e6a9931c3545374c71edc29fce1939616` (the release commit; `5a517ef` only adds that pin) |
| Published | 2026-12-11T11:54:36Z (npm `time`) |

Obtained the same way as 0.8.2, steps 1 and 2. Not rebuilt for this record; `scripts/pins-check.sh` and its CI job compare a fresh build of `main` with these pins.

## What these records do not prove

- The tarball SHA256 was not reproduced from source. `npm pack` writes its own timestamps and order, so a local pack gives other tarball bytes. The match from source is on `dist/bundle.js` and the manifest shasum, the parts MetaMask runs and checks.
- The `gitHead` field is written by the publishing machine. The rebuild shows that the commit produces the same bundle; it does not show who published it or on which machine.
- No review of the code is implied. This is an integrity record, not an audit.

## Check a download

```bash
npm pack eph-private-receive-snap@0.8.2
shasum -a 256 eph-private-receive-snap-0.8.2.tgz
# 419216dac39de3716654ff6b0ee4fc5b2bbf9edfd42bc296407e9219f3b43499
tar -xzf eph-private-receive-snap-0.8.2.tgz
shasum -a 256 package/dist/bundle.js
# 1543a7af5ed0f6f57cb6bb1c7f2f1bbe8f490f2aecdbfe3f1bd6d01b47ab6a7a
```

For a build from an exact commit with `COMMIT` and `SHA256SUMS`, see [docs/REPRODUCIBLE-RELEASE.md](docs/REPRODUCIBLE-RELEASE.md). That script needs GNU `tar` and `sha256sum`; it was not used for these records.
