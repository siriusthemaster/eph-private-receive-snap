# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
