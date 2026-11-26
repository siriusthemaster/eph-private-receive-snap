/** Small helpers so a closed or stale MetaMask popup can never abort the unlock flow. No secrets pass through here. */

/** Error text that is safe to show or store (max 300 chars). */
export function safeMessage(e: unknown): string {
  // MetaMask provider errors are plain { code, message } objects, not Error instances.
  const raw = (e as { message?: unknown } | null)?.message;
  const code = (e as { code?: unknown } | null)?.code;
  let m = typeof raw === 'string' && raw ? raw : typeof e === 'string' ? e : 'Unknown error';
  if (code === 4001) m = `You rejected the request in MetaMask (${m})`;
  return String(m).slice(0, 300);
}

/** Run an async action and swallow any error (returns true when it succeeded). */
export async function ignoreErrors(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch {
    return false;
  }
}
