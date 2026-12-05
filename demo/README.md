# Post-quantum stealth payment demo (ERC-8441 scheme 3, Sepolia)

A complete stealth payment with the hybrid ML-KEM-768 + secp256k1 scheme of ERC-8441 (schemeId 3), run with the code of the Receive Privately snap 0.6.0-pq: the recipient registers in the canonical ERC-6538 registry, a sender looks the recipient up and pays a one-time address through the canonical ERC-5564 Announcer, the recipient finds the payment by scanning and spends it with a one-time key that only the recipient can derive.

Built by Sirius. Testnet only. The snap is unaudited.

## What runs where

| Step | Who | Code |
| --- | --- | --- |
| 1. Register | recipient wallet | snap key derivation (one PIN-free signature plus a PIN, key generation 3), `registerPqKeysRequest` in `src/pq.ts`, `registerKeys(3, 1250 bytes)` to `0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538` |
| 2. Pay | sender | `stealthMetaAddressOf(recipient, 3)`, validated by the SDK (length, both points, FIPS 203 key check), then `preparePqPayment`: ETH to the one-time address and `announce(3, ...)` to `0x55649E01B5Df198D18D95b5cc5051630cfD45564` |
| 3. Scan | recipient | `scanPq` in `src/pq.ts`, tracking key only (view tag, then ML-KEM decapsulation, then the address) |
| 4. Spend | recipient | `pqStealthPrivateKey` in `src/pq.ts`, address check, `signTx1559` in `src/tx.ts`, exact sweep |

In MetaMask the same steps are snap RPC methods (new in 0.6.0-pq):

- `getRegisterKeysTx` with `{ schemeId: 3 }`: confirmation, then `registerKeys(3, meta)` calldata for Sepolia. The site sends it from the user's account.
- `scanPqPayments`: confirmation (the site learns which one-time addresses are yours), then a Sepolia scan. Returns public fields only.
- `withdrawPqPayment` with `{ stealthAddress, to }`: the home page safety checks, a confirmation with network, from, to, amount and fee, then the one-time key is derived, checked, used to sign and wiped inside the snap. Returns the transaction hash. The key never leaves the snap, so there is no RPC that returns a private key.

## Run it from the command line

Needs Node 18 or newer, `npm ci` in the repo root, and a funded Sepolia test key (about 0.002 Sepolia ETH per run; most of it comes back in the cleanup step).

```
export SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
export SEPOLIA_PRIVATE_KEY=...   (a Sepolia test key, never a mainnet key)
npm run demo:sepolia
```

The script refuses any chain other than Sepolia. It creates a throwaway recipient wallet, PIN and destination, saves them to `demo/.demo-keys/<run>.json` (mode 0600, gitignored) before sending anything, prints every transaction with an Etherscan link and writes the results to `demo/runs/<run>.json`. If a run stops halfway, `npm run demo:recover -- <run>` sends what is left on the throwaway wallets back to the funder.

## Run it in MetaMask Flask

```
npm run build && npx mm-snap serve -p 8180   (snap on http://localhost:8180)
npm run demo:page
python3 -m http.server 8199 -d demo     (page on http://localhost:8199)
```

Open http://localhost:8199 in a browser with MetaMask Flask, press Connect, then follow steps 1 to 4. Use a second funded account as the sender in step 2, and in step 4 send to an address that is not the paying wallet (the snap blocks that).

## Results on Sepolia (5 Dec 2026)

Run 1, recipient `0x43A162abc123addE4c2Df936196293762C17c3dB`, one-time address `0x66CaD294c3715A7809590a60Cd399C53330B99B1`:

| Step | Gas used | Calldata (bytes) | Transaction |
| --- | ---: | ---: | --- |
| 1. register, registerKeys(3, 1250 bytes) | 4,563,557 | 1,380 | [0xeb9f4f51...](https://sepolia.etherscan.io/tx/0xeb9f4f5110b634caf50c3a1f9f83b8afbc64537e1acb85ec85757d9db8ce86b1) |
| 2a. pay the one-time address | 204,600 | 0 | [0x3738162d...](https://sepolia.etherscan.io/tx/0x3738162d4393d711622cd75b2ea215505aaeb567fc0ed7adf5f46ffdabadca56) |
| 2b. announce (schemeId 3) | 105,368 | 1,412 | [0x44e9ca38...](https://sepolia.etherscan.io/tx/0x44e9ca38ae9390f7824e41478bfc193d520482edf33430505684d72a2c5927d8) |
| 4. spend, signed by the one-time key | 204,600 | 0 | [0x6a8517b9...](https://sepolia.etherscan.io/tx/0x6a8517b94d65b57716f1b39f0ceee07c0d285057d72799c93d056777a2acf0dc) |

Run 3, recipient `0xf66E8C156a40214c7Cf96953C6Ded98Df4603C03`, one-time address `0x8F4CD181987088Df22Faf30AE40dd984D9014c2e`:

| Step | Gas used | Calldata (bytes) | Transaction |
| --- | ---: | ---: | --- |
| 1. register, registerKeys(3, 1250 bytes) | 4,563,569 | 1,380 | [0x9937736f...](https://sepolia.etherscan.io/tx/0x9937736f890346803d387ad9a628891c2b13cc2c9020fb8955803924e3ace3af) |
| 2a. pay the one-time address | 204,600 | 0 | [0x9d64f487...](https://sepolia.etherscan.io/tx/0x9d64f487cd9d4502e72357c510c67ddc96e5b116fe1752a44ade897936999298) |
| 2b. announce (schemeId 3) | 105,368 | 1,412 | [0x118ec2c3...](https://sepolia.etherscan.io/tx/0x118ec2c3a2d3af171b8800f9f3a163edd1800fb202d1ccea2210500c608a3c7a) |
| 4. spend, signed by the one-time key | 204,600 | 0 | [0x75392230...](https://sepolia.etherscan.io/tx/0x7539223005d5124a203363d211ec5ab09a47792e10a19456ee00aaf1853d4d72) |

Run 2 stopped after its registration because the RPC answered the lookup from a node one block behind. The script now reads at the registration block and retries. Its leftovers were returned with `demo:recover`.

Step 3 is a read (`eth_getLogs`), so it costs no gas. Both runs found the payment and a random key set found nothing in the same logs.

### Sizes

- Meta-address: 1250 bytes (33 spend point, 33 view point, 1184 ML-KEM-768 encapsulation key). Scheme 1 is 66 bytes.
- `registerKeys(3, ...)` calldata: 1380 bytes. Scheme 1: 196 bytes.
- `announce(3, ...)` calldata: 1412 bytes, of which the ephemeral key is 1121 bytes (33 secp256k1 point plus 1088 ML-KEM-768 ciphertext) and the metadata 57 bytes (view tag, ETH marker, token marker, amount).
- Announce gas: 105,368.

### Why some numbers look high

- Sepolia charges state gas for new accounts and new storage. A plain ETH transfer to a never-used address costs 204,600 gas there instead of 21,000, which is why the pay and spend steps show 204,600. On Ethereum mainnet today those are 21,000 each.
- Registration writes 40 new storage slots, about 4.56M gas on Sepolia. Under classic mainnet pricing that is roughly 1M gas. It is paid once per recipient.
- The spend uses the node's gas estimate as the limit with fee cap equal to tip cap, as the snap does. The estimate was 2,791 gas above what the transfer used, so about 6 gwei of dust stays on the one-time address.

## Live Sepolia run (5 Dec 2026)

A complete scheme 3 payment through the real snap in MetaMask Flask on Sepolia, verified on a public Sepolia RPC (each transaction has status 1). The scan checked 39 announcements and found the payment.

- Register (`registerKeys(3)` in the canonical ERC-6538 registry): [0xf62a7b367e3e994c...](https://sepolia.etherscan.io/tx/0xf62a7b367e3e994cf04904c18cac2a9c26dcb7fdedfc0f0ef847e2d4fb1cb580)
- Pay 0.001 ETH to the one-time address (block 12277655): [0xa0088efca31eca89...](https://sepolia.etherscan.io/tx/0xa0088efca31eca898bb4fd35c2ff6ce7a8500725dacdaa14d61b34a34a0ea98b)
- Announce (schemeId 3, block 12277657): [0x3d561486310821bb...](https://sepolia.etherscan.io/tx/0x3d561486310821bb3b6d7fed23f6141c04b3a10c7f302907c8e653778f6cbd56)
- One-time address, found by scan (39 announcements checked): [0xeC9C38c6820F51e04eAAAcd2f5Dd62d02F798E94](https://sepolia.etherscan.io/address/0xeC9C38c6820F51e04eAAAcd2f5Dd62d02F798E94)
- Withdraw 0.000979 ETH from the one-time address (block 12277673): [0xaad29073efc41da2...](https://sepolia.etherscan.io/tx/0xaad29073efc41da2ca119a77997da6e5614108bc8b74222536a68fb184fe9d25)

## Known limitations

- Sepolia only. Scheme 3 in the snap is a testnet preview, and neither the snap nor the SDK is audited.
- The command line run uses the snap's modules and its exact key derivation in Node with a local wallet key. The Flask page drives the real snap; a complete live run in MetaMask Flask is recorded under Live Sepolia run (5 Dec 2026).
- The spend needs ETH on the one-time address for gas, so a token-only payment cannot be swept without first sending ETH there, which links the two. EIP-7702 or a paymaster would fix that.
- `scanPqPayments` tells the calling site which one-time addresses belong to the user. It asks first, and it is meant for the user's own page.
- Registering is public: the registering account is visibly a stealth receiver. Payments to it stay unlinked.
