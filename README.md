# Receive Privately by ephemeral

[![npm](https://img.shields.io/npm/v/eph-private-receive-snap)](https://www.npmjs.com/package/eph-private-receive-snap)
[![release](https://img.shields.io/github/v/release/siriusthemaster/eph-private-receive-snap)](https://github.com/siriusthemaster/eph-private-receive-snap/releases)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE.APACHE2)

Receive ETH and tokens privately in MetaMask with ERC-5564 stealth addresses (scheme 1, secp256k1 with view tags), with an ERC-8441 scheme 3 receive address (hybrid ML-KEM-768 + secp256k1) as the default. Scheme 1 is shown with the note "classical-only discovery privacy".

npm: [`eph-private-receive-snap`](https://www.npmjs.com/package/eph-private-receive-snap) · Snap ID: `npm:eph-private-receive-snap`

> **Coming from `eph-receive-privately-snap` 0.1.0?** This is a new package with a new key model, so it gives you a **new** receive address. The old snap keeps working in MetaMask Flask for your old address. Withdraw everything from the old snap first, then share your new address. Both can be installed side by side.

## What it does
- Gives you one private receive address (`st:eth:0x...`). Every payment to it lands on a fresh one-time address that only you can open.
- Makes pay links (`https://eph.money/r#m=...`). The data after `#` never reaches a server.
- Scans the canonical ERC-5564 Announcer (`0x55649E01B5Df198D18D95b5cc5051630cfD45564`) through MetaMask's own provider and lists payments found for you, with ETH and token balances.
- Withdraws from a one-time address to an address you choose: all ETH, or the full ERC-20 balance (for example USDC). You review the network fee and safety checks first, then confirm.

## ERC-6538 registry
- **Register:** publish your scheme 1 receive address once in the canonical ERC-6538 registry (`0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`, same address on Ethereum, Base, Arbitrum One, Robinhood Chain and Sepolia). The home page shows the registry address and the `registerKeys(1, address)` calldata to copy for the network you pick; send it from your account (for example Etherscan, Write contract, or MetaMask's advanced data field). The snap never sends it.
- Registering is public: anyone can see that the sending account uses stealth receiving. Payments to you stay unlinked from it. Register from the account people already know you by (for example your ENS account), not from one you want to keep separate.
- **Check my registration** (home page): is your current address registered for your unlock account on a network, and on Sepolia is your scheme 3 commitment set.
- **Look up** (home page): any 0x address or ENS name, on any of the five networks. Shows the scheme 1 address with a pay link, a full scheme 3 address if one is registered, and on Sepolia the ERC-8441 scheme 3 commitment. Commitment bytes are shown only after keccak256 and the SDK checks pass.
- Scheme 3 uses the ERC-8441 commitment (`commitKeys`, about 160k gas) instead of writing all 1250 bytes into the registry (about 4.56M gas). Preview on Sepolia only.

## Hybrid by default (0.8.0)
- **One Scan, both schemes.** The main Scan button reads scheme 3 and scheme 1 announcements on each network with the same one-time keys. "Scan scheme 3 only (advanced)" stays for debugging.
- **Register both schemes.** For the network you pick, the home page shows two `registerKeys` calls for the ERC-6538 registry: scheme 1 (66 bytes) and scheme 3 (the full 1250-byte address, about 4.6 million gas). Send them from your account; the snap never sends anything. ERC-8441 is a draft, so registering scheme 3 on Ethereum is your call.
- **Existing users.** "Check my registration" reads both schemes. If only scheme 1 is registered, it shows the one remaining call to finish the hybrid registration; if both match your keys, it says hybrid is complete on that network.
- **Paying someone.** Look up shows "Pay to: the scheme 3 address (default, hybrid discovery)" when the recipient has a valid scheme 3 key, and falls back to scheme 1 with the reason otherwise. Scheme 1 keeps the note "classical-only discovery privacy".
- Scheme 3 protects discovery. Spending from a one-time address still uses secp256k1 (ECDSA).

## Glamsterdam network fee (0.7.1)

After Ethereum's Glamsterdam upgrade, the first ETH payment or withdraw to a never-used address costs about 204,600 gas (today it is 21,000). A first USDC transfer to a new holder is about 2.4 times today's cost. Later transfers to the same address stay at today's cost. This is a network change, not a product fee.

The snap estimates gas on Ethereum (it no longer assumes 21,000). If the estimate is unavailable it uses a fallback of 210,000 gas for ETH and 160,000 for a token transfer, both above those measured post-fork figures. The home page, withdraw and review screens show this warning when the network is Ethereum.

## EIP-7702 address poisoning warning (0.7.0)
- Before the withdrawal review the snap reads `eth_getCode` of the destination. Code `0xef0100` plus a delegate on the known poisoning list (`0x7bafbC8C81159fDdF5e1b825D7BA88de0007E40a`, `0x0BcbfF74764Ca86325F0A3aCfC3deD47F2e7f9BE`, from the [Ethereum Magicians report](https://ethereum-magicians.org/t/unlabeled-eip-7702-address-poisoning-infrastructure-26-687-delegated-look-alike-accounts-two-delegates/30651)) shows check P1: the address may be a look-alike of one you used before.

## ERC-8441 scheme 3 (default since 0.7.0)
- Scheme 3 is the default receive address and is shown first. The scheme 1 address stays for pay links and wallets without scheme 3, with the note "classical-only discovery privacy".
- The same unlock also derives scheme 3 keys: same signature and PIN, then the ERC-8441 reference derivation from [`@ephmoney/stealth-receive/pq`](https://www.npmjs.com/package/@ephmoney/stealth-receive). Scheme 1 and scheme 3 keys are independent.
- The home page shows the 1250-byte scheme 3 address and `keccak256` of it (the value `commitKeys` stores in the ERC-8441 Section 4 registry). "Scan all networks (scheme 3)" reads schemeId 3 announcements on Ethereum, Robinhood Chain, Arbitrum One, Base and Sepolia; payments found are listed with "(scheme 3)" and withdraw like any other.
- A payment to a scheme 3 address stays unlinkable even if secp256k1 is broken later (the ML-KEM-768 part protects the shared secret). Spending still uses a secp256k1 one-time account.
- Scheme 3 receive, scan and withdraw work on every network above (hybrid by default since 0.8.0). Only the ERC-8441 registry commitment preview (`commitKeys` in the unaudited registry sketch `0x0201A0e95407A48c76825Ec0DB7626037553F954`) is Sepolia only. Demo: https://bench.ephemeral.money/commit

## How your keys work
- **Unlock** with one of your MetaMask accounts and a **PIN** you choose (at least 10 characters, plain keyboard characters). The PIN is typed in a masked field. New keys ask twice and warn about weak PINs.
- MetaMask shows a sign request with a fixed text (`unlock my private receive keys (v2)`, plus the package domain and chain id 1). The text does **not** contain your PIN. You sign it twice. The snap checks that both signatures are identical (deterministic signing) and that they come from the chosen account, then derives your keys inside the snap with scrypt (N=2^18, about one second and 256 MiB per guess) over the PIN and the canonical signature (`r` and low-s `s`). Chain id 1 is fixed on purpose so the same account and PIN derive the same keys on every network, including Sepolia; this is a message signature (`personal_sign`), not a transaction.
- **Restore on any device:** same account + same PIN = same keys and the same receive address. No seed phrase export, no backup file.
- **If you lose the PIN,** payments received here cannot be opened. Write it down.
- **Lock** removes the keys from the snap. Your payments stay on-chain; unlock again with the same account and PIN. The snap also locks itself after 5, 15 (default), 60 or 240 minutes without use; change it in the settings on the home page.
- **Coming from 0.2.x to 0.4.x?** Your keys change, so you get a new receive address, and your old address keeps working: it is scanned and withdrawn as before and shown as "old address". The first unlock explains this and recommends choosing a new PIN for the new keys (keeping the old PIN stays possible). With a new PIN, press "Open old address" and enter the old PIN when you need to withdraw old payments. Share the new address and register it again.

## RPC privacy
Scans, balance reads, fee reads and withdrawals go through MetaMask's RPC (Infura by default), which can see which one-time addresses one user checks and sweeps. Two opt-in settings help: "Decoy balance reads" also reads a few other people's one-time addresses in random order, and "Manual broadcast" signs a withdrawal and shows the raw transaction so you can send it through a node you choose. They reduce what the RPC learns; they do not make you invisible to it. For stronger privacy use your own node in MetaMask.
- Works with MetaMask accounts from your Secret Recovery Phrase, imported accounts and hardware wallets that sign deterministically. Smart contract accounts (ERC-1271) are not supported and are refused with a clear message.
- This snap does **not** use `snap_getEntropy`, `snap_getBip32Entropy`, `snap_getBip44Entropy` or `snap_manageAccounts`.

## Setup after install, and if Unlock in the popup shows nothing
Since 0.6.0 the snap asks right after install whether to set up your private receive address now (pick account, PIN, two signatures) and then shows the address to copy. You can also skip it and unlock later from the home page.
MetaMask can close the snap's home popup when it opens a dialog or signature request. Open the MetaMask icon again: a pending request waits there. The home page also shows the last unlock error or the step where it stopped.

## Safety checks before a withdrawal
- Sending back to the payer is blocked.
- Sending to one of your own one-time addresses is blocked.
- Reusing a destination, or withdrawing within 1 hour of receiving, shows a warning.
- A token withdrawal needs a little ETH on the same one-time address for the network fee. The snap explains this instead of suggesting a top up from a linked wallet.

## Permissions
Since 0.6.0 the snap asks only for permissions MetaMask lists as open (usable without allowlisting, per the MetaMask Snaps docs). It has no `endowment:rpc`: websites cannot call it.

| Permission | Why |
|---|---|
| `endowment:ethereum-provider` | Read chain data (including registry entries and ENS names), ask you to pick an account and sign the key message, broadcast withdrawals you confirmed. Switches only this snap's network (Ethereum, Robinhood Chain, Arbitrum One, Base, and Sepolia for scheme 3) with `wallet_switchEthereumChain`; Robinhood Chain must already be added in MetaMask. |
| `endowment:page-home` | The snap's home page (receive address, pay links, payments, withdrawals, registry check and lookup, Lock). |
| `endowment:lifecycle-hooks` | The optional setup right after install (confirmation, unlock, your address to copy). |
| `snap_dialog` | Confirmations and the PIN prompt. |
| `snap_manageState` | Encrypted local state: derived key material while unlocked, found payments, past destinations. Never the PIN. |

## Install
```js
await ethereum.request({
  method: 'wallet_requestSnaps',
  params: { 'npm:eph-private-receive-snap': { version: '^0.8.0' } },
});
```
Until the snap is listed in the MetaMask Snaps Directory it runs in MetaMask Flask only. From source:
```
git clone https://github.com/siriusthemaster/eph-private-receive-snap.git
cd eph-private-receive-snap
npm ci
npm run build
npm run serve   # http://localhost:8080, then install `local:http://localhost:8080` in Flask
```

## Usage for dapps
Removed in 0.6.0. The snap no longer exposes a dapp API (`getMetaAddress`, `getPayLink`, `getPqMetaAddress`, `getCommitKeysTx`, `getRegisterKeysTx`, `lookupMetaAddress`, `scanPqPayments`, `withdrawPqPayment` are gone with `endowment:rpc`). Everything is on the home page; a site that needs the receive address asks the user to paste it. Use 0.5.0 (Flask) if you depend on the old API.

## Develop and test
```
npm ci
npm run typecheck
npm run lint
npm test              # builds dist/bundle.js first (pretest), then snaps-jest unit + integration, fast-check properties, viem cross-checks,
                      # scheme 3 e2e on a fresh anvil (needs foundry's anvil) and a read-only live Sepolia check (SKIP_LIVE=1 skips it)
npm run build         # dist/bundle.js, updates the manifest shasum
npm run verify:bundle # no key-management APIs in the bundle, exact permission set, manifest consistency
```

## Live Sepolia run (5 Dec 2026)
A complete scheme 3 register, pay, announce, scan and withdraw through the snap in MetaMask Flask. Each transaction has status 1 on Sepolia. Full notes are in [demo/README.md](demo/README.md).

- Register: [0xf62a7b367e3e994c...](https://sepolia.etherscan.io/tx/0xf62a7b367e3e994cf04904c18cac2a9c26dcb7fdedfc0f0ef847e2d4fb1cb580)
- Pay 0.001 ETH (block 12277655): [0xa0088efca31eca89...](https://sepolia.etherscan.io/tx/0xa0088efca31eca898bb4fd35c2ff6ce7a8500725dacdaa14d61b34a34a0ea98b)
- Announce (block 12277657): [0x3d561486310821bb...](https://sepolia.etherscan.io/tx/0x3d561486310821bb3b6d7fed23f6141c04b3a10c7f302907c8e653778f6cbd56)
- One-time address, found by scan (39 announcements checked): [0xeC9C38c6820F51e04eAAAcd2f5Dd62d02F798E94](https://sepolia.etherscan.io/address/0xeC9C38c6820F51e04eAAAcd2f5Dd62d02F798E94)
- Withdraw 0.000979 ETH (block 12277673): [0xaad29073efc41da2...](https://sepolia.etherscan.io/tx/0xaad29073efc41da2ca119a77997da6e5614108bc8b74222536a68fb184fe9d25)

## Status
Version 0.8.1. No third-party audit (not required by MetaMask for snaps that do not use key-management APIs). See [SECURITY.md](SECURITY.md) and [THREAT_MODEL.md](THREAT_MODEL.md). Coming from 0.2.0 or later? Unlock again; you get a new receive address and your old one keeps working (see above).

## License
Dual licensed under [MIT-0](LICENSE.MIT0) or [Apache-2.0](LICENSE.APACHE2), at your option (SPDX: `(MIT-0 OR Apache-2.0)`). Code origin: see [NOTICE.md](NOTICE.md).

## Pinned bundle hashes

`pins.json` holds the expected sha256 of `dist/bundle.js` and the manifest `shasum` for the current version. `scripts/pins-check.sh` checks a fresh build against it, and `scripts/pins-check.sh --npm` also checks the tarball on npm, so anyone can confirm that what MetaMask installs is the code in this repository. CI runs the check on every push and pull request (`.github/workflows/pins.yml`).

Published versions, with the sha256 of each npm tarball and of the bundle inside it: [RELEASES.md](RELEASES.md).
