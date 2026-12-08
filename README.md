# Receive Privately by ephemeral

[![npm](https://img.shields.io/npm/v/eph-private-receive-snap)](https://www.npmjs.com/package/eph-private-receive-snap)
[![release](https://img.shields.io/github/v/release/siriusthemaster/eph-private-receive-snap)](https://github.com/siriusthemaster/eph-private-receive-snap/releases)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE.APACHE2)

Receive ETH and tokens privately in MetaMask with ERC-5564 stealth addresses (scheme 1, secp256k1 with view tags).

npm: [`eph-private-receive-snap`](https://www.npmjs.com/package/eph-private-receive-snap) · Snap ID: `npm:eph-private-receive-snap`

> **Coming from `eph-receive-privately-snap` 0.1.0?** This is a new package with a new key model, so it gives you a **new** receive address. The old snap keeps working in MetaMask Flask for your old address. Withdraw everything from the old snap first, then share your new address. Both can be installed side by side.

## What it does
- Gives you one private receive address (`st:eth:0x...`). Every payment to it lands on a fresh one-time address that only you can open.
- Makes pay links (`https://eph.money/r#m=...`). The data after `#` never reaches a server.
- Scans the canonical ERC-5564 Announcer (`0x55649E01B5Df198D18D95b5cc5051630cfD45564`) through MetaMask's own provider and lists payments found for you, with ETH and token balances.
- Withdraws from a one-time address to an address you choose: all ETH, or the full ERC-20 balance (for example USDC). You review the network fee and safety checks first, then confirm.

## How your keys work
- **Unlock** with one of your MetaMask accounts and a **PIN** you choose (at least 10 characters, plain keyboard characters).
- MetaMask shows a sign request with a fixed text (`unlock my private receive keys (v2)`, plus the package domain and chain id 1). The text does **not** contain your PIN. You sign it twice. The snap checks that both signatures are identical (deterministic signing) and that they come from the chosen account, then derives your spend and view keys inside the snap with scrypt over the PIN and the canonical signature (`r` and low-s `s`).
- **Restore on any device:** same account + same PIN = same keys and the same receive address. No seed phrase export, no backup file.
- **If you lose the PIN,** payments received here cannot be opened. Write it down.
- **Lock** removes the keys from the snap. Your payments stay on-chain; unlock again with the same account and PIN.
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
| `endowment:rpc` (dapps only) | Dapps can ask for your public receive address or a pay link, each behind a confirmation. |
| `endowment:ethereum-provider` | Read chain data, ask you to pick an account and sign the key message, broadcast withdrawals you confirmed. |
| `endowment:page-home` | The snap's home page (receive address, pay links, payments, withdrawals, Lock). |
| `endowment:lifecycle-hooks` | A short welcome note after install. |
| `snap_dialog` | Confirmations and the PIN prompt. |
| `snap_manageState` | Encrypted local state: derived key material while unlocked, found payments, past destinations. Never the PIN. |

## Install
```js
await ethereum.request({
  method: 'wallet_requestSnaps',
  params: { 'npm:eph-private-receive-snap': { version: '^0.2.2' } },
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
Each call shows a confirmation. If the snap is locked, the user unlocks first (PIN + signature). Dapps never get keys, signatures, found payments or withdrawals.

## Develop and test
```
npm ci
npm run typecheck
npm run lint
npm test              # snaps-jest unit + integration, fast-check properties, viem cross-checks
npm run build         # dist/bundle.js, updates the manifest shasum
npm run verify:bundle # no key-management APIs in the bundle, exact permission set, manifest consistency
```

## Status
Version 0.2.2. No third-party audit (not required by MetaMask for snaps that do not use key-management APIs). See [SECURITY.md](SECURITY.md) and [THREAT_MODEL.md](THREAT_MODEL.md). Coming from 0.2.0? Unlock again; you get a new receive address (the PIN was removed from the signed message).

## License
Dual licensed under [MIT-0](LICENSE.MIT0) or [Apache-2.0](LICENSE.APACHE2), at your option (SPDX: `(MIT-0 OR Apache-2.0)`). Code origin: see [NOTICE.md](NOTICE.md).
