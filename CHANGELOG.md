# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.2] - 2026-12-16

### Added
- E1 permit detector: before a token withdrawal, the review reads the token's runtime code (and the implementation code of an EIP-1967 proxy) and warns when the token checks permits with ecrecover only and has no ERC-1271 isValidSignature. Once the one-time address retires its ECDSA key (EIP-7851, with EIP-8151), no permit for that token can be signed for it, so a permit-based gasless or relayed withdrawal stops working, while a direct transfer still works. The check is a bytecode heuristic and informational only: it never blocks, and a failed read shows nothing.

### Fixed
- H2 funding search window: it was a fixed 7,200 blocks either side of the announcement, which is a day on Ethereum but 4 hours on Base and 30 minutes on Arbitrum One. It is now about one day on every network, so a payer whose transfer lands late is still found and the hard block no longer downgrades to a warning. Reported by 0xbrian111.
- H2 dust: any token or ETH transfer into the one-time address used to count as the funding transfer. A transfer of 1 wei no longer does: the payment must be at least half of what the address holds. The sender of a dust transfer is still listed as a funder, so sending back to it stays blocked. Reported by 0xbrian111.
- H1 against the destination: withdrawing to the key wallet, to a wallet shared with the snap, or to an address that registered stealth keys in the ERC-6538 registry (scheme 1 or 3) is now blocked, not only warned about. If the registry cannot be read, it warns. (Report of 15 Dec 2026.)
- Later announcements for the same one-time address: the Announcer is permissionless, so a front-run announcement used to win and the real one was dropped. A later announcement now fills a missing token, other tokens and callers it names are kept, a candidate token that holds a balance replaces a primary token that holds none, and a later caller counts as a payer for H2. Limit: the snap still shows one token per address, and an announcement with a view tag only carries no token (ETH only), as the ERC-5564 metadata format says. (Report of 15 Dec 2026.)

## [0.8.1] - 2026-12-11

Bug bounty fixes (reports of 8 and 9 Dec 2026). Permissions are unchanged (still open permissions only, no `endowment:rpc`). The snap still never sends a transaction by itself.

### Fixed
- H5 in the Snap: a token withdrawal is blocked when the ETH for gas came from the key wallet, a wallet shared with the snap, another one-time address, a past destination, the destination itself, or a wallet registered in ERC-6538. The gas senders come from EIP-7708 ETH transfer logs where the network has them; a failed read blocks. Where the network has no such logs yet (Ethereum before Glamsterdam, the L2s), the review warns when the ETH on the address is not explained by the payment.
- H2 in the Snap: the funder of a payment is read from the chain (token Transfer logs and their transaction senders, ETH in the announcement transaction, EIP-7708 ETH logs), so a payment a relayer or router announced is blocked from going back to the wallet that paid it in. A failed read blocks; a payment whose funding transfer was not found gets a warning.
- Withdrawals to an address nothing comes back from are refused before review: the zero address, 0x...dEaD, the precompiles, the Announcer and Registry, the system address, the EIP-4788 and EIP-2935 contracts, their L2 alias forms, and a token sent to its own contract.
- A token whose `decimals()` is outside 0 to 36 no longer breaks the home page; it shows raw units.

### Added
- Scan further back: the first scan on a network covers a limited window (Ethereum: 50,000 blocks, about 7 days). The scan note now shows the scanned block range, and Scan further back checks older blocks one window per press.

### Docs
- README Install example asks for `^0.8.0` (it said `^0.6.0`, which on a 0.x version never reaches 0.7 or later). The scheme 3 section now says that only the ERC-8441 registry commitment preview is Sepolia only; scheme 3 receive, scan and withdraw work on every supported network (Discord report, 10 Dec 2026).

## [0.8.0] - 2026-12-09

Hybrid by default: scheme 3 first, scheme 1 as the fallback. Permissions are unchanged. The snap still never sends a transaction.

### Changed
- The main Scan button covers scheme 3 and scheme 1 on each network in one pass. The scheme 3 only scan moved to "Scan scheme 3 only (advanced)".
- Register shows both schemes for the chosen network ("Register both schemes"): `registerKeys(1, ...)` and `registerKeys(3, ...)` with the full 1250-byte scheme 3 address (about 4.6 million gas), on every registry network, with the note that ERC-8441 is a draft.
- Check my registration reads the full scheme 3 entry on every network and shows what is left to finish the hybrid registration, or that hybrid is complete.
- Look up says which scheme to pay: the scheme 3 address when the recipient has a valid scheme 3 key, otherwise scheme 1 with the reason, or do not pay yet.
- `registerPqKeysRequest` follows the chosen network instead of Sepolia only.

### Added
- `choosePayScheme`, `own3Status` and `hybridRegistrationPlan` in `src/registry.ts`, with tests (`src/hybrid-default.test.tsx`, `registry.test.ts`).

## [0.7.1]

Glamsterdam gas on Ethereum: estimate instead of a flat 21,000, plus a network-fee warning. Permissions are unchanged.

### Changed
- Ethereum now uses `stateGas` (same path as Sepolia). Withdraw calls `eth_estimateGas` instead of a flat 21,000 gas limit, so a transfer to a never-used address will not revert after Glamsterdam (measured 204,600 gas on an anvil fork and on Sepolia). Transfers to an address that already has a balance still estimate at 21,000 today.
- If estimate fails, the snap uses a fallback above the post-fork measurements: 210,000 for ETH and 160,000 for a first ERC-20 transfer (the old 65,000 token fallback would revert).

### Added
- A warning on the home page (when the pay-link network is Ethereum), the withdraw page and the review page: the first payment or withdraw to a never-used address may cost more after Ethereum's Glamsterdam upgrade (about 10x for ETH, about 2.4x for a first USDC transfer). Transfers to an address that already has a balance stay at today's cost. This is a network change, not a product fee.

## [0.7.0]

Scheme 3 by default and an EIP-7702 address poisoning warning. Permissions are unchanged.

### Changed
- ERC-8441 scheme 3 (hybrid ML-KEM-768 and secp256k1) is the default receive address. The home page shows it first, and the scheme 3 scan now covers every supported network (Ethereum, Robinhood Chain, Arbitrum One, Base) plus Sepolia, on the same canonical Announcer.
- Wherever scheme 1 is used (the scheme 1 address, pay links, the install dialog, lookup results with scheme 1 only) the snap shows the note "classical-only discovery privacy". Lookup marks a registered scheme 3 address as the default to pay.
- Spending stays on secp256k1 under both schemes. The snap says so next to the scheme 3 address and does not claim post-quantum spending.

### Added
- EIP-7702 address poisoning warning in the withdrawal review: the snap reads `eth_getCode(destination)` and, when the code is `0xef0100` plus a delegate on the known poisoning list, shows check P1 before you confirm. Initial list: `0x7bafbC8C81159fDdF5e1b825D7BA88de0007E40a` and `0x0BcbfF74764Ca86325F0A3aCfC3deD47F2e7f9BE` (source: the Ethereum Magicians report on unlabeled EIP-7702 address poisoning infrastructure). The helper in `src/poisoning.ts` is the same as in erc8441-ts 0.2.0.
- `DEFAULT_SCHEME_ID`, `CLASSICAL_ONLY_NOTE` and `discoveryPrivacy(schemeId)` in `src/pq.ts`.

## [0.6.0]

Open permissions only, so the snap does not depend on MetaMask allowlisting for `endowment:rpc`. Based on 0.6.0-pq. Not yet tested in stable MetaMask.

### Removed
- `endowment:rpc` and the whole dapp API (`getMetaAddress`, `getPayLink`, `getPqMetaAddress`, `getCommitKeysTx`, `getRegisterKeysTx` incl. `schemeId: 3`, `lookupMetaAddress`, `scanPqPayments`, `withdrawPqPayment`). Websites can no longer call the snap.

### Changed
- After install the snap offers to set up the receive address right away (confirmation, the usual unlock, then the address in a dialog to copy). Skipping is fine: unlock stays on the home page. `endowment:lifecycle-hooks` gets `maxRequestTime: 180000` for this.
- Registration moved to the home page: the registry address and copyable `registerKeys(1, address)` calldata for the chosen network, and `registerKeys(3, 1250 bytes)` calldata for Sepolia in the scheme 3 section. The snap never sends a transaction (snaps cannot call `eth_sendTransaction`); the user sends the data from their account.
- Lookup, scheme 3 scan and withdraw were already on the home page and are unchanged.
- Permissions: `endowment:ethereum-provider`, `endowment:page-home`, `endowment:lifecycle-hooks`, `snap_dialog`, `snap_manageState`.
- `prepublishOnly` now builds the bundle before tests, so a clean checkout can publish (snaps-jest needs `dist/bundle.js`).

## [0.6.0-pq] (unreleased, not published)

ERC-8441 scheme 3 (ML-KEM-768 + secp256k1) end to end over dapp RPC on Sepolia: register the full 1250-byte address in the canonical ERC-6538 registry, scan, and withdraw, plus a demo that ran all four steps on Sepolia (`demo/README.md`). Based on 0.5.0 (hardening). Manifest permissions are unchanged.

### Added
- `getRegisterKeysTx` accepts `schemeId: 3` (Sepolia only, refused elsewhere before any dialog): after a confirmation it returns `registerKeys(3, 1250 bytes)` calldata for `0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`, the URI and the keccak256 commitment. The site sends it from the user's account. Without `schemeId`, or with 1, the method is unchanged. Other scheme ids are refused.
- Dapp RPC `scanPqPayments`: after a confirmation that warns the site will learn which one-time addresses are yours, scans Sepolia schemeId 3 announcements (same cursor as the home page) and returns the results per network and the found scheme 3 payments with public fields only (address, balance, block, announcement tx, withdrawals).
- Dapp RPC `withdrawPqPayment` (`stealthAddress`, `to`): the home page review and safety checks (a blocking check such as H2, back to the paying wallet, refuses before any dialog), then a confirmation with network, from, to, amount and fee. The one-time key is derived, checked against the address, used to sign and wiped inside the snap. Returns the hash, the amounts and the explorer link (the signed transaction only when Manual broadcast is on). No method returns a private key.
- `demo/`: `pq-e2e-sepolia.mjs` runs register, pay and announce, scan and spend on Sepolia with the snap's own modules and prints every transaction; `index.html` drives the same four steps through the snap in MetaMask Flask; `recover.mjs` returns leftovers of a stopped run. Throwaway keys go to `demo/.demo-keys/` (0600, gitignored).

### Measured on Sepolia (5 Dec 2026, two complete runs)
- registerKeys(3, ...): 4,563,557 and 4,563,569 gas (Sepolia state gas for 40 new slots), 1380 bytes calldata.
- announce(3, ...): 105,368 gas, 1412 bytes calldata (1121-byte ephemeral key, 57-byte metadata).
- Pay and spend: 204,600 gas each (new-account state gas on Sepolia).

### Tests
- `src/pq-rpc.test.tsx` (10 snaps-jest tests): calldata equal to the SDK encoder, Sepolia-only, cancel paths, public fields only, exact sweep signed by the one-time address for chain 11155111, H2 block, unknown payment.
- `test-node/pq-demo-live.test.mjs` (read only): the live demo registration input equals the snap calldata for the registered bytes, the commitment matches, the announcement is schemeId 3 with a 1121-byte key, and the spend comes from the one-time address.

## [0.5.0] (unreleased, not published)

Pre-mainnet hardening from the self-audit (SNAP-1 to SNAP-4). Key generation 3 replaces the PIN stretching, the PIN is typed in a masked field, the snap locks itself when idle, and two optional settings reduce what the RPC behind MetaMask can learn. Manifest permissions are unchanged from 0.4.0.

### Security
- **Stronger PIN stretching (SNAP-1).** Key generation 3: scrypt N=2^18, r=8, p=1 over the PIN and the canonical signature, domain `eph-private-receive-snap/keys/v3` (versioned tag), then HKDF-SHA256 with the same domain as salt for the scheme 1 spend key, the scheme 1 view key and the ERC-8441 scheme 3 master. A guess costs about 16 times more work and 16 times more memory than before (about 1.0 s against 0.09 s on the test box, 256 MiB). Argon2id was measured and rejected: the pure JavaScript implementation took 2.3 s at 64 MiB with 3 passes. Test vectors were produced by an independent Python implementation (`test-fixtures/kdf-v3-vectors.json`).
- **Masked PIN (SNAP-4).** The PIN is typed in a custom dialog with a password field (twice for new keys). The old clear-text prompt is gone.
- **Weak PIN warning.** When new keys are created the snap warns about digits only, fewer than 4 different characters, repeated patterns, keyboard or alphabet runs, common passwords and short lowercase only PINs. The user can still continue after a checkbox. Existing PINs are never blocked.
- **Idle auto-lock (SNAP-3).** The session is wiped after 5, 15 (default), 60 or 240 minutes without use. Every use extends it. A stale session is also wiped before any key is used, with a note on the home page.
- **RPC privacy (SNAP-2), two opt-in settings, no new permissions.** "Decoy balance reads" adds up to 3 other people's one-time addresses (taken from public announcements the snap has already seen) to each balance read, in random order. "Manual broadcast" signs a withdrawal and shows the raw transaction and its hash instead of sending it, so it can be sent through a node the user chooses. Fee and nonce reads for a withdrawal still go through MetaMask. This reduces, but does not remove, what the RPC can link. See THREAT_MODEL T33.

### Migration from 0.2.x, 0.3.0 and 0.4.x
- Funds stay reachable. Generation 2 keys (the old address) come from the same signature and PIN as before, are derived at every unlock and are scanned and withdrawn as before. Payments show as "old address". Nothing is deleted.
- The first unlock after the update explains the change and recommends "Choose a new PIN" as the default (it is the primary button). That gives only the new keys a new PIN; the old address then needs the old PIN, through "Open old address" on the home page. "Keep my PIN" stays available and gives the new keys the same PIN. A copied signature plus your old public address still tests PINs at the old speed, and with a kept PIN that also opens the new keys.
- If the unlock gives keys that do not match the stored old address, the existing "Different keys" confirmation is shown first and payments are cleared only if the user agrees.
- Sessions from 0.2.x to 0.4.x are dropped on update with a note (payments, cursors and the registry state are kept).
- You get a new receive address. Share it and register it again (the old registry entry still points at the old address). The registration check shows the old entry as "old address".
- The signed message is unchanged, so one unlock (two signatures) opens both generations.

### Changed
- "Add scheme 3" is removed: scheme 3 keys come with every unlock.
- Home page: settings section (auto-lock, decoys, manual broadcast), "Old address" section, and a Security and privacy text about the RPC.

### Tests
- New: KDF vectors and parameter pins, generation independence, high-s twin, weak PIN cases, migration (keep, new PIN, cancel, different PIN, fresh restore), auto-lock, settings, decoys, manual broadcast.
- Existing suites were moved to generation 3 expectations; generation 2 expectations are kept as legacy checks.

## [0.4.0] (unreleased, not published)

ERC-6538 registry support: publish your receive address once and let anyone look up a receiver by address or ENS name. Receive, scan, withdraw, keys, PIN rules and manifest permissions are unchanged from 0.3.0.

### Added
- Dapp RPC `getRegisterKeysTx` (optional `chain`: `eth` default, `base`, `arb`, `rh`, `sepolia`): after a confirmation that names the site, the network and the canonical registry `0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`, and warns that registering is public on-chain, it returns `registerKeys(1, meta)` calldata for the user's scheme 1 receive address. The site sends it from the user's account and the user approves it in MetaMask (snaps cannot send transactions). Unknown networks are refused before any dialog.
- Dapp RPC `lookupMetaAddress` (`query`: 0x address or ENS name, optional `chain`): reads `stealthMetaAddressOf` for scheme 1 and scheme 3 in the canonical registry and, on Sepolia, the ERC-8441 scheme 3 commitment (`commitmentOf` in the registry sketch `0x0201A0e95407A48c76825Ec0DB7626037553F954`). Commitment bytes are taken from the `StealthMetaAddressCommitted` log only when keccak256 matches and the SDK validates them; anything else is reported as "set, not verified". Public data only, no confirmation needed, no keys involved.
- Home page section "Registry (ERC-6538)": "Check my registration" per network (scheme 1 entry for the unlock account compared with your own address, plus the scheme 3 commitment on Sepolia), and "Look up" for any address or ENS name with the registered addresses, a pay link for the receiver and the scheme 3 commitment.
- ENS names are resolved on Ethereum (ENS registry, then the name's resolver, read only). Plain ASCII names only; other names get a clear message asking for the 0x address.
- Before reading or preparing anything for a network, the snap checks that the registry has code there.

### Changed
- 0.3.0 is published on npm.
- Bundle 131 KB to 146 KB.

## [0.3.0] (published 4 Dec 2026)

ERC-8441 scheme 3 receive (hybrid ML-KEM-768 + secp256k1, Sepolia testnet preview) plus multichain receive. Scheme 1 keys are unchanged: the same account and PIN give the same ERC-5564 receive address on every network.

### Added (ERC-8441 scheme 3)
- Scheme 3 keys from the same unlock (one PIN-free signature, signed twice, plus the PIN). A separate scrypt with its own domain (`eph-private-receive-snap/pq-keys/erc8441-scheme3/v1`, N=2^14, 32 bytes) gives the ERC-8441 keygen master; keys then follow the ERC-8441 reference derivation from `@ephmoney/stealth-receive/pq` 0.2.0 (wire-compatible with kohaku-stealth). Scheme 1 and scheme 3 keys are independent. No new signature, no new prompt, the signed message is unchanged.
- Home page: the 1250-byte scheme 3 receive address (`st:eth:0x...`) and its keccak256 commitment, plus "Scan Sepolia (scheme 3)". Sessions unlocked by 0.2.x show "Add scheme 3" (one more unlock with the same account and PIN).
- Scan of ERC-5564 Announcer logs with schemeId 3 on Sepolia (own cursor, 30 days back on the first scan, paged and resumable like scheme 1). Matching uses the tracking key only; found payments appear in the same list as "Sepolia (scheme 3)" and withdraw through the usual review and safety checks. The one-time spend key is computed only inside the withdrawal signer and wiped after signing.
- Dapp RPC `getPqMetaAddress` (meta-address, URI, commitment) and `getCommitKeysTx` (adds `commitKeys(3, meta)` calldata for the ERC-8441 Section 4 registry sketch `0x0201A0e95407A48c76825Ec0DB7626037553F954` on Sepolia, for the dapp to send from the user's account; the snap sends nothing). Both behind a confirmation. No private key, tracking key or signature is ever returned.

### Fixed
- Sepolia withdrawals estimate gas also for plain addresses (`stateGas` chains): with new-account state gas a transfer to a never-used address costs about 207k gas there, so the flat 21000 used on Ethereum would revert. The estimate is used as is (no +20% headroom): the fee cap equals the tip cap, so unused gas would be refunded to the one-time address and stay behind as dust. Ethereum, Arbitrum and Base behave as before.

### Multichain receive

### Added
- Scan and withdraw on Robinhood Chain (4663), Arbitrum One (42161) and Base (8453) next to Ethereum, through the same ERC-5564 Announcer (`0x55649E01...`, identical bytecode on all four). The snap switches only its own MetaMask network with `wallet_switchEthereumChain` and checks `eth_chainId` before every read and before signing.
- One scan cursor per chain (Robinhood Chain starts at its first Announcement block, Arbitrum and Base look back 14 days, Ethereum 50,000 blocks as before). Progress is saved after every page; a refused block range is halved automatically; a rate-limited RPC keeps progress and asks to scan again.
- Home page: "Scan all networks" plus a single-network scan, the network next to every payment, a network choice for pay links (`c=rh|arb|base`, same as eph.money /r; Ethereum links are unchanged). `getPayLink` accepts an optional `chain`.
- A network that is not added in MetaMask (often Robinhood Chain) gives a clear note; the other networks still scan.

### Changed
- Withdrawals are signed for the payment's own chain id. Fees per network: Ethereum and Base use one price for fee and tip (exact ETH sweep); Arbitrum chains use tip 0 and 2x the base fee and always use `eth_estimateGas` (+20%), because 21000 gas is not enough there; Base reserves the L1 data fee from the GasPriceOracle (`getL1FeeUpperBound`) and shows it in the review.
- Explorer link after a withdrawal follows the network (Etherscan, Blockscout for Robinhood Chain, Arbiscan, Basescan).
- State from 0.2.x is migrated: existing payments are Ethereum payments and the old cursor stays the Ethereum cursor.

### Unchanged
- Manifest permissions (no `endowment:network-access`, no new endowment, no `snap_getEntropy`). Keys stay in the snap, the PIN never enters a signed message, a log or an RPC request.
- New runtime dependency: `@ephmoney/stealth-receive` 0.2.0 (MIT; pulls `@noble/post-quantum` 0.5.4). Bundle 98 KB to 131 KB.

## [0.2.2]

Fix for "Unlock closes and no signature request appears" in MetaMask Flask. Keys are unchanged from 0.2.1 (same account and PIN give the same receive address).

### Fixed
- Unlock no longer updates the home-page popup between its steps. MetaMask closes or replaces that popup when a dialog or signature request opens, and an update to a closed popup failed and stopped the unlock before the signature was requested. All popup updates are now best effort and can no longer abort an unlock.
- Errors are no longer lost with the popup: the last unlock error (and, if MetaMask killed the request, the step where it stopped) is stored in encrypted state and shown on the next open of the home page. Wallet errors that are plain `{ code, message }` objects (for example "User rejected the request.") are shown instead of "Unknown error".
- `endowment:rpc` and `endowment:page-home` now allow 180 seconds per request (`maxRequestTime`), so typing a PIN twice and signing twice cannot hit the 60 second default.

### Changed
- The Unlocking screen tells the user to reopen the MetaMask icon if no signature request is visible: a pending request waits there.
- Documented dapp-page unlock (`wallet_invokeSnap` `getMetaAddress` from a normal web page), which opens MetaMask's own windows for the PIN and the signatures.

### Added
- Tests: stored and displayed unlock errors (PIN-free), provider error objects, UI-update failures cannot abort a flow.

## [0.2.1]

Security fix for pre-release testers. The unlock signature request no longer includes the user's PIN.

### Security
- The signed message is now a fixed domain-separated string (`unlock my private receive keys (v2)`, plus package domain and chain id 1). It contains no user secret.
- Spend and view keys are derived inside the snap with scrypt over the PIN and the canonical signature material (`r || low-s`). A copied signature alone cannot open the keys.
- The PIN is never written into dialogs after entry, never stored, never logged, and never returned over RPC.
- Encrypted snap state stores only derived key material while unlocked (account, meta-address, spend/view). The signature is not kept. Lock still clears it.
- State left over from 0.2.0 is treated as locked and the old signature field is dropped. Unlocking with 0.2.1 produces new keys and may show the "Different keys than last time" warning.

### Changed
- New receive address compared with 0.2.0 (new message and new KDF). This was pre-release testing only: no migration of 0.2.0 keys. Unlock again with the same account and PIN, then share the new address.
- Unlock home page shows a waiting state while MetaMask asks for the account and for the two signatures, so the screen does not look frozen.
- Unlock copy now states that the signed message does not contain the PIN.

### Added
- Tests that the signed message is exactly `keysMessage()` and never contains the PIN, including a fast-check property and a snaps-jest integration test.

## [0.2.0]

New npm package `eph-private-receive-snap` (the earlier package `eph-receive-privately-snap` 0.1.0 stays as it is for its existing users).

### Changed
- **Keys no longer come from `snap_getEntropy`.** They are derived from a `personal_sign` signature of a fixed message that includes a user-chosen PIN (at least 10 plain keyboard characters). This gives a new receive address compared with 0.1.0.
- Home page starts locked; Unlock asks for an account, the PIN twice, and the same signature twice.
- Withdrawals and scans refuse to run while locked.

### Added
- Determinism check (two identical signatures required), signer check (`ecrecover` must equal the shared account), 65-byte EOA signatures only, low-s canonicalisation.
- Warning when an unlock produces different keys than the last unlock on this device (typo protection).
- Account shown on the home page; Lock button.
- Tests: fast-check property tests for key derivation, viem cross-check of the key message and signatures, rewritten snaps-jest integration tests for the new flow, bundle verification script.

### Removed
- `snap_getEntropy` permission.

## [0.1.0] (package `eph-receive-privately-snap`)

### Added
- Initial release: ERC-5564 (scheme 1) private receive address, pay links, payment scanning through the canonical Announcer, and withdrawals of ETH and ERC-20 tokens from one-time addresses.

[Unreleased]: https://github.com/siriusthemaster/eph-private-receive-snap/compare/v0.2.2...HEAD
[0.2.2]: https://github.com/siriusthemaster/eph-private-receive-snap/releases/tag/v0.2.2
[0.2.1]: https://github.com/siriusthemaster/eph-private-receive-snap/releases/tag/v0.2.1
[0.2.0]: https://github.com/siriusthemaster/eph-private-receive-snap/releases/tag/v0.2.0
[0.1.0]: https://github.com/siriusthemaster/eph-receive-privately-snap/releases/tag/v0.1.0
