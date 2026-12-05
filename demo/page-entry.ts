// Browser bundle for demo/index.html (sender side only: lookup + pay + announce). Recipient steps go through the snap RPC.
import { preparePqPayment, decodeStealthMetaAddressResult, encodeMetaAddress, encodeStealthMetaAddressOf } from '@ephmoney/stealth-receive/pq';
import { bytesToHex } from '@noble/hashes/utils';
import { keccak_256 } from '@noble/hashes/sha3';

export const REGISTRY = '0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538';
/** Read stealthMetaAddressOf(registrant, 3) through the wallet and validate it (length, points, ML-KEM ek). */
export async function lookup(eth: { request(a: { method: string; params?: unknown[] }): Promise<unknown> }, registrant: string) {
  const ret = (await eth.request({ method: 'eth_call', params: [{ to: REGISTRY, data: encodeStealthMetaAddressOf(registrant, 3) }, 'latest'] })) as string;
  const m = decodeStealthMetaAddressResult(ret);
  if (!m) throw new Error('No scheme 3 entry for this address in the ERC-6538 registry.');
  const bytes = encodeMetaAddress(m);
  return { metaAddress: `0x${bytesToHex(bytes)}`, commitment: `0x${bytesToHex(keccak_256(bytes))}` };
}
export function prepare(metaAddress: string, amountWei: bigint) {
  return preparePqPayment({ metaAddress, amountWei });
}
