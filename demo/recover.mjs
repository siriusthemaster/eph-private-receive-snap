// Return what is left on a demo run's throwaway recipient and destination wallets to the funder. Sepolia only.
// Usage: node demo/recover.mjs <run>   (reads demo/.demo-keys/<run>.json; prints addresses and tx hashes, never a key)
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';

const run = process.argv[2];
if (!run) throw new Error('usage: node demo/recover.mjs <run>');
const keys = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '.demo-keys', `${run}.json`), 'utf8'));
const transport = http(process.env.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
if ((await pub.getChainId()) !== 11155111) throw new Error('Sepolia only');
const fk = process.env.SEPOLIA_PRIVATE_KEY;
const funder = privateKeyToAccount(fk.startsWith('0x') ? fk : `0x${fk}`).address;
for (const [label, key] of [['destination', keys.destKey], ['recipient', keys.recipientKey]]) {
  const acct = privateKeyToAccount(key);
  const bal = await pub.getBalance({ address: acct.address });
  const b = await pub.getBlock({ blockTag: 'latest' });
  const price = b.baseFeePerGas * 2n + 2_000_000n;
  const fee = 21000n * price;
  if (bal <= fee) { console.log(label, acct.address, 'nothing to return'); continue; }
  const w = createWalletClient({ account: acct, chain: sepolia, transport });
  const hash = await w.sendTransaction({ to: funder, value: bal - fee, gas: 21000n, maxFeePerGas: price, maxPriorityFeePerGas: price });
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(label, acct.address, r.status, `https://sepolia.etherscan.io/tx/${hash}`);
}
