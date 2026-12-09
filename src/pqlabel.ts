/**
 * Honest post-quantum label for a scheme 3 receive and its withdrawal destination. Same text and
 * rules as @ephmoney/stealth-receive/pq `honestPqLabel` (unreleased): discovery is post-quantum
 * hybrid, spending is ECDSA unless the destination reads post-quantum-only under Post-Quantum
 * Account Facts (ERCs PR 2327) on code the snap has reviewed. The snap has reviewed none yet, so
 * today every destination keeps the ECDSA label.
 */
import { readPqAccountFacts, type PqAccountReport } from './accountfacts';
import type { Eip1193Like } from './poisoning';

const PQ_SCHEME_ID = 3;

/** Code hashes of post-quantum account implementations the snap has reviewed. Empty on purpose. */
export const REVIEWED_PQ_ACCOUNT_CODE_HASHES: readonly string[] = Object.freeze([]);

export type PqReceiveLabel = {
  /** `post-quantum-hybrid` for scheme 3, `classical` for scheme 1. */
  discovery: 'post-quantum-hybrid' | 'classical';
  /** `ecdsa` unless funds are swept to a reviewed post-quantum-only account. */
  spending: 'ecdsa' | 'post-quantum-after-sweep';
  /** Short lines for the wallet UI, in this order. */
  lines: string[];
  /** The Account Facts report of the sweep destination, when one was checked. */
  destination: PqAccountReport | null;
};

export const PQ_LABEL_TEXT = Object.freeze({
  discoveryHybrid: 'Discovery: post-quantum hybrid (ML-KEM-768 + secp256k1). Linking this payment to you needs both broken.',
  discoveryClassical: 'Discovery: classical (secp256k1 only).',
  spendingEcdsa: 'Spending: ECDSA (secp256k1). The one-time address is a normal key, not post-quantum.',
  spendingAfterSweep: (scheme: string): string =>
    `Spending: ECDSA at the one-time address until swept, then post-quantum (${scheme}) at the destination account.`,
  destinationNotPq: (label: string): string => `Destination account reads "${label}" under Post-Quantum Account Facts, so spending stays ECDSA.`,
} as const);

/** The label for one receive, from the scheme and (optionally) the destination's Account Facts report. */
export function honestPqLabel(schemeId: number, destination: PqAccountReport | null = null): PqReceiveLabel {
  const lines: string[] = [schemeId === PQ_SCHEME_ID ? PQ_LABEL_TEXT.discoveryHybrid : PQ_LABEL_TEXT.discoveryClassical];
  const pqDestination = destination !== null && destination.spendingPostQuantum;

  if (pqDestination) {
    lines.push(PQ_LABEL_TEXT.spendingAfterSweep(destination.facts?.pqScheme || 'scheme not named'));
  } else {
    lines.push(PQ_LABEL_TEXT.spendingEcdsa);

    if (destination !== null) lines.push(PQ_LABEL_TEXT.destinationNotPq(destination.label));
  }

  return {
    discovery: schemeId === PQ_SCHEME_ID ? 'post-quantum-hybrid' : 'classical',
    spending: pqDestination ? 'post-quantum-after-sweep' : 'ecdsa',
    lines,
    destination,
  };
}

/** Label for withdrawing a scheme 3 payment to `to`. Reads `eth_getCode` / `eth_call` only. Falls back to the plain label on any RPC failure. */
export async function pqWithdrawLabel(provider: Eip1193Like, schemeId: number, to: string): Promise<PqReceiveLabel> {
  try {
    return honestPqLabel(schemeId, await readPqAccountFacts(provider, to, { reviewedCodeHashes: REVIEWED_PQ_ACCOUNT_CODE_HASHES }));
  } catch {
    return honestPqLabel(schemeId, null);
  }
}
