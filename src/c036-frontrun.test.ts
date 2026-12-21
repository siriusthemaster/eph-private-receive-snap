import { noteDuplicate, promoteFundedToken, allCandidateTokens } from './announcements';

const FAKE = '0x1111111111111111111111111111111111111111';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const ATTACKER = '0x2222222222222222222222222222222222222222';
const PAYER = '0x3333333333333333333333333333333333333333';

describe('C-036 front-run with lying balanceOf (0.8.3)', () => {
  it('promotes the token with a real Transfer log over a lying primary token whose balanceOf returns non-zero', async () => {
    const ex: { token: string | null; caller?: string; altTokens?: string[]; altCallers?: string[] } = {
      token: FAKE,
      caller: ATTACKER,
    };
    noteDuplicate(ex, USDC, PAYER);
    expect(ex.altTokens).toEqual([USDC]);

    // FAKE lies and returns balanceOf = 1n, USDC returns 5_000_000n.
    // Only USDC has a real Transfer log into the one-time address.
    const balances: Record<string, bigint> = { [FAKE]: 1n, [USDC]: 5_000_000n };
    const transferLogs: Record<string, boolean> = { [FAKE]: false, [USDC]: true };

    const promoted = await promoteFundedToken(
      ex,
      async (tk) => balances[tk.toLowerCase()] ?? 0n,
      async (tk) => transferLogs[tk.toLowerCase()] ?? false,
    );

    expect(promoted).toBe(true);
    expect(ex.token).toBe(USDC);
    expect(ex.altTokens).toEqual([FAKE]);
  });

  it('keeps primary token when primary has a real Transfer log', async () => {
    const ex: { token: string | null; altTokens?: string[] } = { token: USDC, altTokens: [FAKE] };
    const promoted = await promoteFundedToken(
      ex,
      async () => 1n,
      async (tk) => tk.toLowerCase() === USDC,
    );
    expect(promoted).toBe(false);
    expect(ex.token).toBe(USDC);
  });

  it('lists every candidate token (primary + altTokens) deduplicated for H2 and UI', () => {
    const ex = { token: USDC, altTokens: [FAKE, USDC.toUpperCase().replace('0X', '0x')] };
    expect(allCandidateTokens(ex)).toEqual([USDC, FAKE]);
  });
});
