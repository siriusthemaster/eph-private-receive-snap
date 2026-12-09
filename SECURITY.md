# Security

## Key model
- Spend and view keys are derived inside the snap from one `personal_sign` signature by the account the user picks, plus a user-chosen PIN (10 to 64 plain keyboard characters). The signed message is a fixed domain-separated string (`unlock my private receive keys (v2)`, package domain, chain id 1). It never contains the PIN or any other user secret.
- The PIN is combined with the signature only inside the snap. Current keys (generation 3, 0.5.0): scrypt(PIN, `eph-private-receive-snap/keys/v3` || canonical `r` || low-s `s`), N=2^18, r=8, p=1, 32-byte root, then HKDF-SHA256 (same domain as salt) for the spend key, the view key and the scheme 3 master. Older keys (generation 2, 0.2.1 to 0.4.x) used N=2^14 and are still derived at unlock so the old address keeps working. A copied signature alone cannot open the keys.
- The PIN is typed in a masked field. The snap locks itself after 5, 15 (default), 60 or 240 minutes without use.
- Unlock requires two identical signatures (deterministic RFC 6979 signing), a 65-byte EOA signature, and `ecrecover` equal to the shared account. Anything else stops the unlock.
- The unlock step (account, PIN, sign) and the last error text are also stored in encrypted state to explain a failed unlock. They never contain the PIN, signature or keys.
- Only derived key material (and the public account and meta-address) is stored, in MetaMask's encrypted snap state, and only while unlocked. The PIN is never stored. The signature is not stored. Lock clears the key material.
- A one-time key is derived only when the user confirms a withdrawal on the review screen, checked against the one-time address, used to sign that single transaction, and wiped.
- Dapps can only call `getMetaAddress`, `getPayLink`, `getPqMetaAddress`, `getCommitKeysTx`, `getRegisterKeysTx` (each behind a user confirmation) and `lookupMetaAddress` (public data only). No dapp can read keys, the signature, the PIN, found payments or start a withdrawal.
- Withdrawals are signed for the chain the payment was found on (Ethereum 1, Robinhood Chain 4663, Arbitrum One 42161, Base 8453) and sent with `eth_sendRawTransaction` through MetaMask's provider. Before signing, the snap switches its own network and refuses unless `eth_chainId` equals the payment's chain.

## Known limits
- Losing the PIN means losing access to payments received through this snap.
- Anyone who obtains both the unlock signature and the PIN (or the account's private key and the PIN) can open the keys. Never type the PIN anywhere but this snap's dialog. The snap's own sign request does not include the PIN; do not sign the same text on a website.
- Version 0.2.1 keys are not the same as 0.2.0 keys (the 0.2.0 message included the PIN; that was a bug). 0.2.0 was pre-release testing only; there is no automatic migration.
- Smart contract accounts are not supported.
- No third-party audit yet.

## Reporting a vulnerability
Please do not open a public issue. Use GitHub's private vulnerability reporting: the "Security" tab of https://github.com/siriusthemaster/eph-private-receive-snap, then "Report a vulnerability". We aim to acknowledge reports within 72 hours.

## Supported versions
Only the latest published version receives security fixes.
