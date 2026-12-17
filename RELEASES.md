# Releases

Every version of this Snap published on npm, with the sha256 of the tarball that the npm registry serves and the sha256 of the Snap bundle `dist/bundle.js` inside it. Use them to check that a download, or what a wallet installed, is the published code.

| Version | Published (UTC) | npm tarball sha256 | dist/bundle.js sha256 | Git tag |
| --- | --- | --- | --- | --- |
| 0.8.2 | 2026-12-16 19:54 | `419216dac39de3716654ff6b0ee4fc5b2bbf9edfd42bc296407e9219f3b43499` | `1543a7af5ed0f6f57cb6bb1c7f2f1bbe8f490f2aecdbfe3f1bd6d01b47ab6a7a` | none |
| 0.8.1 | 2026-12-11 11:54 | `bfa2a7605d9333b18fd081d555717ef60b0319be62b139e6461553c2706081ea` | `e3ba9e63c85f673e21962be81935bf939f33e7de84309321caf18b45e07fc78c` | v0.8.1 |
| 0.8.0 | 2026-12-09 13:19 | `596da3be2db9cfa646ef0b434ff5e47f1ff2295327a36c6cbe9bca34f40761dc` | `4e89546cd80d21575b09d7b9277aaa8463c412fa06b528ae57ce1aac2ffc102b` | v0.8.0 |
| 0.7.1 | 2026-12-07 15:43 | `be910fa8c53519f537fb8f3b34fb64a23df752e9384969ef7357946bdbf00631` | `b5a1a8a53f2b6df17cc71d11e6a9c9c05d530d5767f76fa8824fb26205651100` | v0.7.1 |
| 0.6.0 | 2026-12-06 13:53 | `daa2400beb1f7e0bee214010bd6ed6a1509cd58db61365cab10f0456386f2eed` | `92b48b2c770c5180def66fc74a8f2172e377f2a3a7226e4e656ddca60cb02e5f` | none |
| 0.5.0 | 2026-12-05 15:30 | `b7cd6a01723bfd9b9d7fb51cab03ac04d060648c7ed5317414ebadf7bbf7212f` | `059943b46bec95c75ca9df7a837a73cd0c543a92ab404fa97b427ebaca1466fa` | none |
| 0.3.0 | 2026-12-04 19:12 | `06f6a9ddd8a53778769f47eba33ca49dcc9d027bc9bd712bc9071c9d38921495` | `27a4422d886a08de9689c1917782e9be424667b2d41ff870f21573af20ebd26a` | none |
| 0.2.2 | 2026-11-26 15:17 | `4555064a366c45550ec27c43c02bc0f50f08fa6081d12411c08280851e507582` | `6053982821104736c9fc97bc534671d031b0ee7832ce9e198b4c0d42a6055ebd` | v0.2.2 |
| 0.0.0-stage | 2026-11-26 15:15 | `8804af84a3e2971cb8ab9bb2a6e75946106a48c58e37f72c6f48fe6686b5f069` | no bundle | none |

0.0.0-stage is the placeholder published when the package name was reserved. It contains only a README and package.json.

The 0.8.1 bundle hash equals the one pinned in [pins.json](pins.json).

## How the hashes were made

On 17 Dec 2026 each tarball was downloaded from `https://registry.npmjs.org/` (the `dist.tarball` URL of that version) and hashed with `sha256sum`. The sha1 of every download matched the `dist.shasum` the registry reports for that version. The bundle hash is `sha256sum` of `package/dist/bundle.js` extracted from that tarball.

To check a version yourself:

```
npm pack eph-private-receive-snap@0.8.2
sha256sum eph-private-receive-snap-0.8.2.tgz
tar xzf eph-private-receive-snap-0.8.2.tgz && sha256sum package/dist/bundle.js
```

The results must equal the row above. Note that `npm pack` of a local checkout rebuilds the tarball, and a rebuilt tarball can differ byte for byte from the published one even when the contents are the same. Compare the published file, as above. For a build from an exact commit, see [docs/REPRODUCIBLE-RELEASE.md](docs/REPRODUCIBLE-RELEASE.md).

## IPFS

No IPFS CID is recorded for any release of this Snap, so none is listed here. If a release is pinned later, its CID goes in this file next to the tarball hash.
