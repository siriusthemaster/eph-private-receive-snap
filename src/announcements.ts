/**
 * 0.8.2: announcements for the same one-time address (report saepulambri, 15 Dec 2026).
 * The Announcer is permissionless, so anyone can announce a payment's stealth address first with different metadata.
 * The first announcement used to win and later ones were dropped. Now a later one fills a missing token, and any other
 * token or caller it names is kept as a candidate. A candidate token with a balance replaces a primary token with none.
 */
export const MAX_ALT = 8;

export type AnnLike = { token: string | null; caller?: string; altTokens?: string[]; altCallers?: string[] };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function addCapped(list: string[] | undefined, v: string): string[] {
  const out = list ? [...list] : [];
  if (!out.some((x) => same(x, v)) && out.length < MAX_ALT) out.push(v);
  return out;
}

/** A second announcement for an address already known. Returns true when the entry changed. */
export function noteDuplicate(ex: AnnLike, token: string | null | undefined, caller: string | null | undefined): boolean {
  let changed = false;
  if (token) {
    if (!ex.token) {
      ex.token = token;
      changed = true;
    } else if (!same(ex.token, token)) {
      const next = addCapped(ex.altTokens, token);
      if (next.length !== (ex.altTokens?.length ?? 0)) {
        ex.altTokens = next;
        changed = true;
      }
    }
  }
  if (caller && ex.caller && !same(ex.caller, caller)) {
    const next = addCapped(ex.altCallers, caller);
    if (next.length !== (ex.altCallers?.length ?? 0)) {
      ex.altCallers = next;
      changed = true;
    }
  }
  return changed;
}

/** If the primary token has no balance and a candidate token has, swap them. Returns true when the token changed. */
export async function promoteFundedToken(ex: AnnLike, balanceOf: (token: string) => Promise<bigint | null>): Promise<boolean> {
  if (!ex.altTokens || ex.altTokens.length === 0) return false;
  const primary = ex.token ? await balanceOf(ex.token) : 0n;
  if (primary !== null && primary > 0n) return false;
  if (primary === null) return false; // could not read: keep what is shown
  for (const alt of ex.altTokens) {
    const b = await balanceOf(alt);
    if (b !== null && b > 0n) {
      const rest = ex.altTokens.filter((x) => !same(x, alt));
      ex.altTokens = ex.token ? [ex.token, ...rest].slice(0, MAX_ALT) : rest;
      ex.token = alt;
      return true;
    }
  }
  return false;
}
