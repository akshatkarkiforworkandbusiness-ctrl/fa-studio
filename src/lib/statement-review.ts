/**
 * Sign-off for the reporting pack.
 *
 * Opening the statements tab is not a review. A review is a submission:
 * the confirmations a student ticked against what they actually read, an
 * answer to the question that ties the three statements together, the
 * risk or variance they noticed, and a timestamp against a name. Only
 * that submission completes the mission step, and the state machine keeps
 * the difference visible — opened, drafted and signed off are not
 * interchangeable, because a metric that records "looked at" as
 * "reviewed" certifies attention nobody paid.
 *
 * A sign-off also belongs to the numbers as they stood when it was made.
 * The statements are derived from the reporting ledger, so the pack is
 * fingerprinted at sign-off: post or reverse anything afterwards and the
 * fingerprint no longer matches, the review is reopened, and the student
 * signs off again on what is now on the screen.
 */

import type { CashFlowStatement, FinancialStatements } from '@/lib/accounting-engine';

export type StatementReviewStatus =
  | 'NOT_STARTED'
  | 'VIEWED'
  | 'DRAFTED'
  | 'SIGNED_OFF'
  | 'INVALIDATED';

export interface StatementReviewChecks {
  /** Assets equal liabilities plus equity on the face of the SOFP. */
  equation: boolean;
  /** Revenue and expenses have landed in the right captions. */
  captions: boolean;
  /** Nothing obvious is missing from the pack. */
  completeness: boolean;
}

export interface StatementReviewEvidence {
  checks: StatementReviewChecks;
  ratioAnswer: string;
  riskNote: string;
}

/** What the database holds. The status is resolved against the live pack. */
export interface StoredStatementReview {
  status: StatementReviewStatus;
  checks: StatementReviewChecks | null;
  ratioAnswer: string | null;
  riskNote: string | null;
  fingerprint: string | null;
  signedOffAt: string | null;
  reviewer: string | null;
}

export interface ResolvedStatementReview extends Omit<StoredStatementReview, 'status'> {
  status: StatementReviewStatus;
}

/**
 * The interpretation question. It is the link the mission text asks the
 * student to confirm — profit reconciles to retained earnings — so the
 * answer is checkable against the two statements on screen rather than
 * against a memorised definition.
 */
export const RATIO_QUESTION =
  'Which single link ties the statement of profit or loss to the statement of financial position?';

export const RATIO_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'profit-to-re', label: 'Profit for the year flows into retained earnings' },
  { id: 'cash-equals-profit', label: 'Cash at bank equals profit for the year' },
  { id: 'revenue-equals-equity', label: 'Revenue equals total equity' },
  { id: 'nothing', label: 'Nothing ties the two statements together' }
];

export const CORRECT_RATIO_ANSWER = 'profit-to-re';

/** A note shorter than this names no risk — it ticks the box instead. */
export const RISK_NOTE_MIN_LENGTH = 20;

/**
 * Why a sign-off was refused, in the order the student should fix them.
 * Empty means the evidence stands: three confirmations, the tie-out
 * answered correctly, and a note with something in it.
 */
export function validateSignOff(evidence: Partial<StatementReviewEvidence>): string[] {
  const errors: string[] = [];
  const checks = evidence.checks;

  if (!checks?.equation) errors.push('Confirm the statement of financial position balances.');
  if (!checks?.captions) errors.push('Confirm revenue and expenses sit in the right captions.');
  if (!checks?.completeness) errors.push('Confirm nothing obvious is missing from the pack.');

  if (evidence.ratioAnswer !== CORRECT_RATIO_ANSWER) {
    errors.push(`Answer the tie-out question correctly — ${RATIO_QUESTION}`);
  }

  const note = (evidence.riskNote ?? '').trim();
  if (note.length < RISK_NOTE_MIN_LENGTH) {
    errors.push(`Name the risk or variance you noticed, in at least ${RISK_NOTE_MIN_LENGTH} characters.`);
  }

  return errors;
}

/**
 * A fingerprint of the pack as it stands: both statements and the cash
 * flow, which is exactly what the sign-off describes.
 *
 * Canonical before hashing — keys sorted, line arrays sorted, money
 * rounded to the cent — because the same pack is computed on the server
 * (database order) and in the browser (payload order), and summing the
 * same numbers in a different order can differ in the last floating-point
 * bit. Rounding absorbs that; sorting absorbs presentation order. What
 * survives canonicalisation is what a sign-off is *about*: which figures
 * are on the page.
 *
 * Posting and then reversing a journal nets out to the same figures and
 * therefore the same fingerprint, which is correct: the pack on screen is
 * again the pack that was signed.
 */
export function statementsFingerprint(
  statements: FinancialStatements,
  cashFlow: CashFlowStatement
): string {
  return JSON.stringify(canonicalize({ statements, cashFlow }));
}

type Canonical = string | number | boolean | null | Canonical[] | { [k: string]: Canonical };

function canonicalize(value: unknown): Canonical {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round((value + Number.EPSILON) * 100) / 100 : null;
  }
  if (typeof value === 'object') {
    if (Array.isArray(value)) {
      return value.map(canonicalize).sort((a, b) => {
        const ka = JSON.stringify(a);
        const kb = JSON.stringify(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
    }
    const out: { [k: string]: Canonical } = {};
    for (const key of Object.keys(value as object).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return String(value);
}

/**
 * The status a stored record has against the pack on screen now. A
 * sign-off whose fingerprint no longer matches describes numbers that
 * have since moved, so it is reopened — the evidence is kept, the
 * certification is not.
 */
export function resolveReview(
  stored: StoredStatementReview | null | undefined,
  statements: FinancialStatements,
  cashFlow: CashFlowStatement
): ResolvedStatementReview {
  if (!stored) {
    return {
      status: 'NOT_STARTED',
      checks: null,
      ratioAnswer: null,
      riskNote: null,
      fingerprint: null,
      signedOffAt: null,
      reviewer: null
    };
  }

  // A record that is already resolved (INVALIDATED from the server) passes
  // through untouched; only a live SIGNED_OFF is re-checked against the
  // pack on screen, which is how a posting made a second ago reopens it.
  if (stored.status === 'SIGNED_OFF' && stored.fingerprint !== statementsFingerprint(statements, cashFlow)) {
    return { ...stored, status: 'INVALIDATED' };
  }

  return { ...stored };
}
