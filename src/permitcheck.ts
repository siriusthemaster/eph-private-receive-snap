/**
 * Permit path detector (E1): warns when a stealth output holds a token whose permit is verified only with
 * ecrecover. Such a permit has no ERC-1271 fallback, so once the one-time address stops vouching for its
 * ECDSA key (EIP-7851 0xef0101, with EIP-8151 ecrecover returning empty for it) no permit for that token can
 * be signed for the address any more: a permit-based relayed or gasless spend of it stops working, while a
 * direct transfer signed now still works. Informational, never blocks.
 *
 * Bytecode heuristic only (PUSH4 of the selector in the runtime code). An EIP-1967 proxy is judged by its
 * implementation code when the caller passes it.
 */
export const SEL_PERMIT_2612 = 'd505accf'; // permit(address,address,uint256,uint256,uint8,bytes32,bytes32)
export const SEL_PERMIT_DAI = '8fcbaf0c'; // permit(address,address,uint256,uint256,bool,uint8,bytes32,bytes32)
export const SEL_PERMIT_BYTES = '9fd5a6cf'; // permit(address,address,uint256,uint256,bytes)
export const SEL_IS_VALID_SIGNATURE = '1626ba7e'; // isValidSignature(bytes32,bytes) (ERC-1271)
/** EIP-1967 implementation slot: bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1). */
export const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

export type PermitPath = 'no-permit' | 'ecrecover-only' | 'erc1271-capable' | 'unknown';

/** Walks EVM instruction boundaries, skips PUSH operands, and matches only actual PUSH4 (0x63) opcodes. */
function hasPush4(code: string, sel: string): boolean {
  const hex = code.startsWith('0x') ? code.slice(2) : code;
  for (let i = 0; i + 2 <= hex.length; ) {
    const op = parseInt(hex.slice(i, i + 2), 16);
    if (op === 0x63 && i + 10 <= hex.length && hex.slice(i + 2, i + 10) === sel) return true;
    if (op >= 0x60 && op <= 0x7f) i += 2 * (1 + (op - 0x5f));
    else i += 2;
  }
  return false;
}

/** Classifies a token's permit verification from its runtime code (or its implementation's, for a proxy). */
export function permitPath(tokenCode: string | null | undefined, implementationCode?: string | null): PermitPath {
  const own = String(tokenCode ?? '').toLowerCase();
  if (!/^0x[0-9a-f]*$/u.test(own) || own.length <= 2 || own.length % 2 !== 0 || own.startsWith('0xef01')) return 'unknown';
  const implRaw = String(implementationCode ?? '').toLowerCase();
  const impl = /^0x[0-9a-f]{2,}$/u.test(implRaw) && implRaw.length % 2 === 0 && !implRaw.startsWith('0xef01') ? implRaw : null;
  const hasAny = (sel: string) => hasPush4(own, sel) || (impl !== null && hasPush4(impl, sel));
  const permit = hasAny(SEL_PERMIT_2612) || hasAny(SEL_PERMIT_DAI) || hasAny(SEL_PERMIT_BYTES);
  if (!permit) return implementationCode === undefined && own.length < 2 + 2 * 200 ? 'unknown' : 'no-permit';
  return hasAny(SEL_IS_VALID_SIGNATURE) ? 'erc1271-capable' : 'ecrecover-only';
}

/** Implementation address from an EIP-1967 slot word, or null. */
export function implFromSlot(word: string | null | undefined): string | null {
  const w = String(word ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{64}$/u.test(w)) return null;
  const a = `0x${w.slice(26)}`;
  return /^0x0{40}$/u.test(a) || w.slice(2, 26) !== '0'.repeat(24) ? null : a;
}

export const E1_WARNING =
  'This token checks permits with ecrecover only (no ERC-1271). Once this one-time address retires its ECDSA key (EIP-7851), no permit for it can be signed, so a gasless or relayed withdrawal of this token will not work. Withdraw it with a direct transfer, like this one, and do not rely on a permit for it.';

export type PermitCheck = { level: 'warn'; code: 'E1'; text: string };

/** The E1 check for a token withdrawal from a stealth output, or null when there is nothing to say. */
export function permitCheck(path: PermitPath): PermitCheck | null {
  return path === 'ecrecover-only' ? { level: 'warn', code: 'E1', text: E1_WARNING } : null;
}
