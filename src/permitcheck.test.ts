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

  it('reads an implementation address from the EIP-1967 slot word', () => {
    expect(implFromSlot(`0x${'0'.repeat(24)}${'ab'.repeat(20)}`)).toBe(`0x${'ab'.repeat(20)}`);
    expect(implFromSlot(`0x${'0'.repeat(64)}`)).toBeNull();
    expect(implFromSlot(`0x${'f'.repeat(64)}`)).toBeNull();
    expect(implFromSlot('0x')).toBeNull();
  });
});

describe('permit path detector (E1): branches not covered above', () => {
  const proxy = '0x363d3d373d3d3d363d73' + '22'.repeat(20) + '5af43d82803e903d91602b57fd5bf3';
  /** Code of exactly n bytes, no selectors. */
  const bytes = (n: number) => `0x${'00'.repeat(n)}`;

  it('the bytes-signature permit without ERC-1271 is ecrecover-only, DAI permit with ERC-1271 is not', () => {
    expect(permitPath(body(SEL_PERMIT_BYTES))).toBe('ecrecover-only');
    expect(permitPath(body(SEL_PERMIT_DAI, SEL_IS_VALID_SIGNATURE))).toBe('erc1271-capable');
  });

  it('upper case code is read the same', () => {
    expect(permitPath(body(SEL_PERMIT_2612).toUpperCase().replace('0X', '0x'))).toBe('ecrecover-only');
  });

  it('a selector only counts after PUSH4 (0x63)', () => {
    expect(permitPath(`0x6080604052${SEL_PERMIT_2612}${'00'.repeat(220)}`)).toBe('no-permit');
  });

  it('own code with a 0x prefix but non-hex content is unknown', () => {
    expect(permitPath('0xzz')).toBe('unknown');
    expect(permitPath('0x0g')).toBe('unknown');
  });

  it('without an implementation read, code under 200 bytes is unknown and 200 bytes or more is no-permit', () => {
    expect(permitPath(bytes(199))).toBe('unknown');
    expect(permitPath(bytes(200))).toBe('no-permit');
  });

  it('a failed implementation read (null) or empty implementation code judges the proxy alone, as no-permit', () => {
    expect(permitPath(proxy, null)).toBe('no-permit');
    expect(permitPath(proxy, '0x')).toBe('no-permit');
    expect(permitCheck(permitPath(proxy, null))).toBeNull();
  });

  it('implementation code that is junk or an EIP-7702 delegation is ignored', () => {
    expect(permitPath(proxy, 'zz')).toBe('no-permit');
    expect(permitPath(proxy, '0xef0100' + '11'.repeat(20))).toBe('no-permit');
    expect(permitPath(body(SEL_PERMIT_2612), '0xef0100' + '11'.repeat(20))).toBe('ecrecover-only');
  });

  it('proxy and implementation are read together: ERC-1271 in either one counts', () => {
    const proxyWith1271 = `${proxy}63${SEL_IS_VALID_SIGNATURE}`;
    expect(permitPath(proxyWith1271, body(SEL_PERMIT_2612))).toBe('erc1271-capable');
    expect(permitPath(body(SEL_PERMIT_2612), body(SEL_IS_VALID_SIGNATURE))).toBe('erc1271-capable');
  });

  it('permitCheck says nothing for no-permit and unknown', () => {
    expect(permitCheck('no-permit')).toBeNull();
    expect(permitCheck('unknown')).toBeNull();
    expect(permitCheck('ecrecover-only')?.level).toBe('warn');
  });

  it('implFromSlot: upper case is read, wrong length, dirty high bytes and empty input are not', () => {
    expect(implFromSlot(`0x${'0'.repeat(24)}${'AB'.repeat(20)}`)).toBe(`0x${'ab'.repeat(20)}`);
    expect(implFromSlot(`0x${'0'.repeat(23)}${'ab'.repeat(20)}`)).toBeNull();
    expect(implFromSlot(`0x${'0'.repeat(25)}${'ab'.repeat(20)}`)).toBeNull();
    expect(implFromSlot(`0x${'0'.repeat(22)}01${'ab'.repeat(20)}`)).toBeNull();
    expect(implFromSlot(null)).toBeNull();
    expect(implFromSlot(undefined)).toBeNull();
    expect(implFromSlot(`${'0'.repeat(24)}${'ab'.repeat(20)}`)).toBeNull();
  });
});
