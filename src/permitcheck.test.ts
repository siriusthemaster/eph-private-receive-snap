import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';

import {
  E1_WARNING,
  EIP1967_IMPL_SLOT,
  implFromSlot,
  permitCheck,
  permitPath,
  SEL_IS_VALID_SIGNATURE,
  SEL_PERMIT_2612,
  SEL_PERMIT_BYTES,
  SEL_PERMIT_DAI,
} from './permitcheck';

const sel = (sig: string) => bytesToHex(keccak_256(new TextEncoder().encode(sig))).slice(0, 8);
const body = (...sels: string[]) => `0x6080604052${sels.map((s) => `63${s}`).join('14')}${'00'.repeat(220)}`;

describe('permit path detector (E1)', () => {
  it('selectors are the ones they claim to be', () => {
    expect(SEL_PERMIT_2612).toBe(sel('permit(address,address,uint256,uint256,uint8,bytes32,bytes32)'));
    expect(SEL_PERMIT_DAI).toBe(sel('permit(address,address,uint256,uint256,bool,uint8,bytes32,bytes32)'));
    expect(SEL_PERMIT_BYTES).toBe(sel('permit(address,address,uint256,uint256,bytes)'));
    expect(SEL_IS_VALID_SIGNATURE).toBe(sel('isValidSignature(bytes32,bytes)'));
    expect(EIP1967_IMPL_SLOT.slice(2)).toBe((BigInt(`0x${bytesToHex(keccak_256(new TextEncoder().encode('eip1967.proxy.implementation')))}`) - 1n).toString(16).padStart(64, '0'));
  });

  it('EIP-2612 or DAI permit without ERC-1271 is ecrecover-only and warns', () => {
    expect(permitPath(body(SEL_PERMIT_2612))).toBe('ecrecover-only');
    expect(permitPath(body(SEL_PERMIT_DAI))).toBe('ecrecover-only');
    expect(permitCheck(permitPath(body(SEL_PERMIT_2612)))).toEqual({ level: 'warn', code: 'E1', text: E1_WARNING });
  });

  it('permit with an ERC-1271 path does not warn', () => {
    expect(permitPath(body(SEL_PERMIT_2612, SEL_IS_VALID_SIGNATURE))).toBe('erc1271-capable');
    expect(permitPath(body(SEL_PERMIT_BYTES, SEL_IS_VALID_SIGNATURE))).toBe('erc1271-capable');
    expect(permitCheck('erc1271-capable')).toBeNull();
  });

  it('no permit, empty code, delegated EOA and junk are not flagged', () => {
    expect(permitPath(body('a9059cbb'))).toBe('no-permit');
    for (const c of ['0x', '', null, undefined, '0xef0100' + '11'.repeat(20), 'zz']) {
      expect(permitPath(c as string)).toBe('unknown');
      expect(permitCheck(permitPath(c as string))).toBeNull();
    }
  });

  it('a small proxy is judged by its implementation', () => {
    const proxy = '0x363d3d373d3d3d363d73' + '22'.repeat(20) + '5af43d82803e903d91602b57fd5bf3';
    expect(permitPath(proxy)).toBe('unknown');
    expect(permitPath(proxy, body(SEL_PERMIT_2612))).toBe('ecrecover-only');
    expect(permitPath(proxy, body(SEL_PERMIT_2612, SEL_IS_VALID_SIGNATURE))).toBe('erc1271-capable');
    expect(permitPath(proxy, body('a9059cbb'))).toBe('no-permit');
  });

  it('ignores 63<selector> bytes embedded inside PUSH operands', () => {
    // PUSH32 (0x7f) containing 631626ba7e as data operand must not be treated as PUSH4 isValidSignature
    const push32Data = `7f63${SEL_IS_VALID_SIGNATURE}${'00'.repeat(27)}`;
    const code = `0x608060405263${SEL_PERMIT_2612}14${push32Data}${'00'.repeat(220)}`;
    expect(permitPath(code)).toBe('ecrecover-only');
  });

  it('scans proxy and implementation bytecode separately (no cross-boundary match)', () => {
    // Proxy ends with 0x6316 and impl starts with 26ba7e; concatenated that would look like 631626ba7e
    const proxy = `0x608060405263${SEL_PERMIT_2612}14${'00'.repeat(200)}6316`;
    const impl = `0x26ba7e${'00'.repeat(200)}`;
    expect(permitPath(proxy, impl)).toBe('ecrecover-only');
  });

    it('reads an implementation address from the EIP-1967 slot word', () => {
    expect(implFromSlot(`0x${'0'.repeat(24)}${'ab'.repeat(20)}`)).toBe(`0x${'ab'.repeat(20)}`);
    expect(implFromSlot(`0x${'0'.repeat(64)}`)).toBeNull();
    expect(implFromSlot(`0x${'f'.repeat(64)}`)).toBeNull();
    expect(implFromSlot('0x')).toBeNull();
  });
});
