import { describe, expect, it } from '@jest/globals';
import { fundingChecks, fundingTransferFound } from './withdraw';

const PAYER = '0x' + 'cc'.repeat(20);
const ATTACKER = '0x' + 'ee'.repeat(20);

describe('ZACK Snap 0.8.2 security regressions (Finding 8)', () => {
  it('forged Transfer log with zero token balance never marks funderFound', () => {
    expect(fundingTransferFound([1n], 0n)).toBe(false);
    expect(fundingTransferFound([10n ** 18n], 0n)).toBe(false);
  });

  it('ETH withdrawal with unexplained ETH funder still triggers H2 warning even if a dust token re-announced the address', () => {
    // When withdrawing ETH (tokenWithdrawal: false), a dust token does not set funderFound for the ETH leg.
    const ev = {
      funders: [],
      fundersRead: true,
      funderFound: false,
      gasFrom: [],
      gasRead: 'unavailable' as const,
      registeredGasFrom: [],
      unexplainedEth: 10n ** 18n,
    };
    const checks = fundingChecks({ to: PAYER, tokenWithdrawal: false, ev, linked: [] });
    expect(checks.some((c) => c.code === 'H2' && c.level === 'warn')).toBe(true);
  });

  it('ETH withdrawal on EIP-7708 chain blocks withdrawing back to the ETH payer even when a dust token was re-announced', () => {
    const ev = {
      funders: [PAYER],
      fundersRead: true,
      funderFound: true,
      gasFrom: [ATTACKER],
      gasRead: 'ok' as const,
      registeredGasFrom: [],
    };
    const checks = fundingChecks({ to: PAYER, tokenWithdrawal: false, ev, linked: [] });
    expect(checks.some((c) => c.code === 'H2' && c.level === 'block')).toBe(true);
  });
});
