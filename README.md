# Receive Privately by ephemeral

Receive ETH and tokens privately in MetaMask with ERC-5564 stealth addresses (scheme 1, secp256k1 with view tags), plus an ERC-8441 scheme 3 receive address (hybrid ML-KEM-768 + secp256k1) as a Sepolia testnet preview.

npm: [`eph-private-receive-snap`](https://www.npmjs.com/package/eph-private-receive-snap) · Snap ID: `npm:eph-private-receive-snap`

> **Coming from `eph-receive-privately-snap` 0.1.0?** This is a new package with a new key model, so it gives you a **new** receive address. The old snap keeps working in MetaMask Flask for your old address. Withdraw everything from the old snap first, then share your new address. Both can be installed side by side.

## What it does
- Gives you one private receive address (`st:eth:0x...`). Every payment to it lands on a fresh one-time address that only you can open.
- Makes pay links (`https://eph.money/r#m=...`). The data after `#` never reaches a server.
- Scans the canonical ERC-5564 Announcer (`0x55649E01B5Df198D18D95b5cc5051630cfD45564`) through MetaMask's own provider and lists payments found for you, with ETH and token balances.
- Withdraws from a one-time address to an address you choose: all ETH, or the full ERC-20 balance (for example USDC). You review the network fee and safety checks first, then confirm.

## ERC-6538 registry
- **Register:** publish your scheme 1 receive address once in the canonical ERC-6538 registry (`0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538`, same address on Ethereum, Base, Arbitrum One, Robinhood Chain and Sepolia). A site asks the snap with `getRegisterKeysTx`, you confirm in the snap, then approve the `registerKeys(1, address)` transaction in MetaMask. The snap never sends it on its own.
- Registering is public: anyone can see that the sending account uses stealth receiving. Payments to you stay unlinked from it. Register from the account people already know you by (for example your ENS account), not from one you want to keep separate.
- **Check my registration** (home page): is your current address registered for your unlock account on a network, and on Sepolia is your scheme 3 commitment set.
- **Look up** (home page or `lookupMetaAddress`): any 0x address or ENS name, on any of the five networks. Shows the scheme 1 address with a pay link, a full scheme 3 address if one is registered, and on Sepolia the ERC-8441 scheme 3 commitment. Commitment bytes are shown only after keccak256 and the SDK checks pass.
- Scheme 3 uses the ERC-8441 commitment (`commitKeys`, about 160k gas) instead of writing all 1250 bytes into the registry (about 4.56M gas). Preview on Sepolia only.

## ERC-8441 scheme 3 (testnet preview)
- The same unlock also derives scheme 3 keys: same signature and PIN, then the ERC-8441 reference derivation from [`@ephmoney/stealth-receive/pq`](https://www.npmjs.com/package/@ephmoney/stealth-receive). Scheme 1 and scheme 3 keys are independent.
- The home page shows the 1250-byte scheme 3 address and `keccak256` of it (the value `commitKeys` stores in the ERC-8441 Section 4 registry). "Scan Sepolia (scheme 3)" reads schemeId 3 announcements on Sepolia; payments found there are listed as "Sepolia (scheme 3)" and withdraw like any other.
- A payment to a scheme 3 address stays unlinkable even if secp256k1 is broken later (the ML-KEM-768 part protects the shared secret). Spending still uses a secp256k1 one-time account.
- Sepolia only for now. The registry sketch (`0x0201A0e95407A48c76825Ec0DB7626037553F954`) is unaudited. Demo: https://bench.ephemeral.money/commit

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

## If Unlock in the popup shows nothing
MetaMask can close the snap's home popup when it opens a dialog or signature request. Open the MetaMask icon again: a pending request waits there. The home page also shows the last unlock error or the step where it stopped.
Reliable alternative: unlock from a normal web page (for example https://example.com), console:
```js
await window.ethereum.request({ method: 'wallet_invokeSnap', params: { snapId: 'local:http://localhost:8080', request: { method: 'getMetaAddress' } } }).then((r) => console.log('OK', r), (e) => console.log('ERROR', e.code, e.message))
```
Use `npm:eph-private-receive-snap` as `snapId` for the published snap. The same dialogs, PIN rules and PIN-free signature message apply.

## Safety checks before a withdrawal
- Sending back to the payer is blocked.
- Sending to one of your own one-time addresses is blocked.
- Reusing a destination, or withdrawing within 1 hour of receiving, shows a warning.
- A token withdrawal needs a little ETH on the same one-time address for the network fee. The snap explains this instead of suggesting a top up from a linked wallet.

## Permissions
| Permission | Why |
|---|---|
| `endowment:rpc` (dapps only) | Dapps can ask for your public receive address, a pay link, the scheme 3 address, or a `registerKeys` or `commitKeys` transaction to send themselves, each behind a confirmation. They can also look up public registry entries. |
| `endowment:ethereum-provider` | Read chain data (including registry entries and ENS names), ask you to pick an account and sign the key message, broadcast withdrawals you confirmed. Switches only this snap's network (Ethereum, Robinhood Chain, Arbitrum One, Base, and Sepolia for scheme 3) with `wallet_switchEthereumChain`; Robinhood Chain must already be added in MetaMask. |
| `endowment:page-home` | The snap's home page (receive address, pay links, payments, withdrawals, registry check and lookup, Lock). |
| `endowment:lifecycle-hooks` | A short welcome note after install. |
| `snap_dialog` | Confirmations and the PIN prompt. |
| `snap_manageState` | Encrypted local state: derived key material while unlocked, found payments, past destinations. Never the PIN. |

## Install
```js
await ethereum.request({
  method: 'wallet_requestSnaps',
  params: { 'npm:eph-private-receive-snap': { version: '^0.5.0' } },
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
```js
const { metaAddress } = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'getMetaAddress' } },
});
const { link } = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'getPayLink', params: { amount: '0.05', note: 'Invoice 12' } } },
});
```
Scheme 3 (ERC-8441, Sepolia preview):
```js
const { metaAddress, commitment } = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'getPqMetaAddress' } },
});
// commitKeys(3, meta) for the registry sketch on Sepolia. The dapp sends it from the user's account.
const { chainId, tx } = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'getCommitKeysTx' } },
});
await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
const [from] = await ethereum.request({ method: 'eth_requestAccounts' });
await ethereum.request({ method: 'eth_sendTransaction', params: [{ from, ...tx }] });
```
ERC-6538 registry:
```js
// registerKeys(1, meta) for the canonical registry. The dapp sends it from the user's account.
const reg = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'getRegisterKeysTx', params: { chain: 'eth' } } },
});
await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: reg.chainId }] });
await ethereum.request({ method: 'eth_sendTransaction', params: [{ from, ...reg.tx }] });
// Public lookup, no confirmation: scheme1, scheme3 and (Sepolia) the scheme 3 commitment
const found = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'lookupMetaAddress', params: { query: 'name.eth', chain: 'eth' } } },
});
```
ERC-8441 scheme 3 end to end on Sepolia (0.6.0-pq), see `demo/README.md` for a full run with transaction links:
```js
// 1. registerKeys(3, 1250 bytes) for the canonical registry on Sepolia. The dapp sends it from the user's account.
const reg3 = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'getRegisterKeysTx', params: { schemeId: 3 } } },
});
// 3. scan Sepolia for scheme 3 payments (the site learns which one-time addresses are the user's)
const { payments } = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'scanPqPayments' } },
});
// 4. withdraw one: safety checks, a confirmation with every detail, signed inside the snap. Returns the tx hash.
const w = await ethereum.request({
  method: 'wallet_invokeSnap',
  params: { snapId: 'npm:eph-private-receive-snap', request: { method: 'withdrawPqPayment', params: { stealthAddress: payments[0].stealthAddress, to: '0x...' } } },
});
```
Each call except `lookupMetaAddress` shows a confirmation. If the snap is locked, the user unlocks first (PIN + signature). Dapps never get keys or signatures. Found payments and withdrawals reach a dapp only through `scanPqPayments` and `withdrawPqPayment` (scheme 3, Sepolia), each after its own confirmation.

## Develop and test
```
npm ci
npm run typecheck
npm run lint
npm test              # snaps-jest unit + integration, fast-check properties, viem cross-checks,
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
Version 0.5.0 (unreleased). 0.3.0 is on npm. No third-party audit (not required by MetaMask for snaps that do not use key-management APIs). See [SECURITY.md](SECURITY.md) and [THREAT_MODEL.md](THREAT_MODEL.md). Coming from 0.2.0 or later? Unlock again; you get a new receive address and your old one keeps working (see above).

## License
Dual licensed under [MIT-0](LICENSE.MIT0) or [Apache-2.0](LICENSE.APACHE2), at your option (SPDX: `(MIT-0 OR Apache-2.0)`). Code origin: see [NOTICE.md](NOTICE.md).
