# Threat model checklist (v0.2.2)

Assets: spend key (moves funds), view key (reveals which payments are yours), derived key material in encrypted state while unlocked, unlock signature (not sufficient alone), PIN.
Trust: MetaMask (snap isolation, encrypted state, signing UI), the user's account key, the RPC behind MetaMask (read data only).

| # | Threat | Mitigation | Evidence |
|---|---|---|---|
| T1 | Phishing site asks the user to sign the key message | The message is a public constant (no PIN). Copy states to sign only inside this snap. The signature alone cannot open the keys; the PIN is combined only inside the snap | sigkeys.test: "signed message never contains the PIN"; "PIN change => different keys" |
| T2 | Leaked unlock signature + weak PIN brute-forced offline | Signature is not stored; PIN ≥ 10 chars, not one repeated char; scrypt (N=2^14) stretches the PIN; keys leave the snap only as derived material in encrypted state while unlocked | index.test: "dapp response never contains a private key or the signature"; sigkeys.test PIN rules |
| T3 | Non-deterministic signer (some HW/remote signers) → keys not recoverable | Two signatures must match or unlock stops | sigkeys.test property + index.test "not deterministically" |
| T4 | Signature malleability (high-s twin) → different keys | Low-s canonicalisation of `r\|\|s` before scrypt | sigkeys.test "malleability" property |
| T5 | Smart account / ERC-1271 signatures | Only 65-byte EOA signatures with `ecrecover` == shared account | sigkeys.test "only 65-byte", "wrong account"; index.test smart-account + wrong-account |
| T6 | Dapp tries to read keys, state, found payments or trigger withdrawals | Only `getMetaAddress` / `getPayLink`, each behind confirmation; all else -32601 | index.test "dapp API surface" (9 methods) |
| T7 | Dapp spams share requests | Every call needs a user confirmation; decline = 4001 and no signature | index.test "declining" |
| T8 | PIN typo locks user out / silently switches keys | PIN entered twice; warning dialog if unlock gives different keys than last time | index.test "mismatched repeat", "different PIN warns" |
| T9 | Unicode PIN typed differently on another device | PIN restricted to printable ASCII | sigkeys.test PIN rules |
| T10 | Message injection via PIN (newlines) / PIN shown in the signed message | The signed message is a fixed string and takes no user input; control characters are still refused | sigkeys.test "never includes the PIN"; index.test "signed message is a fixed string"; index.test "line break" |
| T11 | Withdrawal while locked / after Lock | `loadKeys()` only, no implicit unlock; Locked screen | withdraw.test "after Lock ... nothing is sent" |
| T12 | Withdrawal to payer or own one-time address (privacy) | Hard block (H2/H3), warnings for reuse and fresh funds | withdraw.test safety checks |
| T13 | Wrong chain replay | chainId of the payment's chain (1, 4663, 42161, 8453) signed into tx; provider must report that chain id before signing | withdraw code + multichain tests + viem cross-check |
| T14 | Key derived for the wrong one-time address | Derived key's address must equal the found address before signing | withdraw.test round-trips; sigkeys round-trip property |
| T15 | Key material in memory | One-time key wiped after signing; spend/view keys recomputed from state per call | code review (index.tsx `sendWithdrawal`) |
| T16 | Supply chain | Runtime deps: @noble/curves, @noble/hashes, @metamask/snaps-sdk, @ephmoney/stealth-receive 0.2.0 (exact pin, npm integrity in the lockfile; brings @noble/post-quantum 0.5.4); `npm audit --omit=dev` 0; bundle has no network access (`fetch`), no key-management APIs | `npm run verify:bundle`, npm audit |
| T17 | Lost PIN | Not recoverable by design; clear warnings in install note, unlock prompt, README | UI text |
| T18 | Malicious RPC data (fake announcements/balances) | Ownership is checked cryptographically; balances only display; tx built from user-reviewed values | stealth.test (stranger skipped), index.test scan |
| T19 | Account private key compromise | Out of scope: attacker with the account key + PIN can derive the keys (same as any signature-derived scheme) | documented in SECURITY.md |
| T20 | PIN leaked through logs, snap state, later dialogs, or RPC | No `console.*` in snap sources; PIN is not stored; later dialogs and dapp responses are tested to omit it | `no-console` lint, verify-bundle, index.test dapp response + warning dialog |
| T21 | A closed or stale popup aborts unlock silently, or hides the error | Popup updates are best effort; last error and unlock step are stored in encrypted state (no secrets) and shown on the next open; 180 s request time | uisafe.test; index.test "Unlock errors stay visible" |
| T22 | Scheme 3 keys leak through the dapp API or the home page | `getPqMetaAddress` / `getCommitKeysTx` return only the public meta-address, its commitment and public calldata, behind a confirmation; master, spending and tracking keys never leave the snap | pq-snap.test "no secret" checks on RPC responses and the home page |
| T23 | Scheme 1 and scheme 3 keys related, so one leak opens both | Separate scrypt domain (`.../pq-keys/erc8441-scheme3/v1`) over the same PIN and signature | pq.test "domain separated" |
| T24 | Fake or malformed scheme 3 announcements (RPC lies, garbage logs) | Ownership by view tag, ML-KEM decapsulation and address check in the SDK scanner; invalid logs are skipped; the one-time key is re-derived and its address checked before signing | pq.test "stranger", "garbage"; pq-snap.test withdraw |
| T25 | Flat 21000 gas reverts on a chain with new-account state gas (Sepolia) and burns the fee | `stateGas` chains always estimate; no estimate = refuse | pq-snap.test "without a gas estimate is refused"; anvil e2e sweep |
| T26 | commitKeys sent to the wrong chain or contract | The snap only prepares calldata with chainId 0xaa36a7 and the fixed registry; the user reviews the transaction in MetaMask | pq-snap.test "getCommitKeysTx" |
