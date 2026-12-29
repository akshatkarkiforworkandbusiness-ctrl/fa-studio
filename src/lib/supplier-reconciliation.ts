/**
 * Supplier statement reconciliation — agreeing what the supplier says you
 * owe with what your own books say you owe.
 *
 * This is an external confirmation, which makes it a different animal from
 * the controls tie-out elsewhere in the app: there the sub-ledger and the
 * control account are both yours and must agree by construction, whereas
 * here one of the two balances is somebody else's and is allowed to be
 * wrong. The whole job is explaining the gap.
 *
 * Three properties the implementation is built around:
 *
 *   1. **The two balances are fixed facts.** The statement balance comes
 *      from the supplier's own lines and the ledger balance from yours.
 *      Neither is derived from the choices, so a reconciliation cannot be
 *      made to agree by re-describing one of its inputs — only by
 *      explaining the difference between them.
 *
 *   2. **Adjustments move your balance towards theirs.** An item on the
 *      statement that is not in your books means your balance is wrong in
 *      that direction; an item in your books that is not on the statement
 *      means theirs is. The student supplies the direction, because working
 *      out which way an item pushes the balance *is* the reconciliation.
 *
 *   3. **A candidate can be a trap.** Items appear on both lists already,
 *      or belong to next period's statement, or are simply not there. They
 *      are offered as candidates because in practice they are offered to
 *      you — a supplier's narrative asserts things that do not survive
 *      checking both printouts. Accepting one either double-counts an item
 *      that is already agreed or invents one, and in both cases the
 *      reconciliation stops footing. The arithmetic is the marker.
 *
 * The reconciliation is a work paper rather than a journal: it tells you
 * what to fix, and the fix is posted through the ledger like any other
 * correction. Nothing here reaches the accounts on its own.
 */

/** What the student decides for each candidate. `null` means not yet reviewed. */
export type ItemChoice = 'IGNORE' | 'ADD' | 'DEDUCT';

export interface StatementLine {
  id: string;
  date: string;
  reference: string;
  /** What the supplier invoiced you — increases what you owe them. */
  debit: number;
  /** What they credited you — a payment or credit note, reduces it. */
  credit: number;
}

export interface LedgerLine {
  id: string;
  date: string;
  reference: string;
  /** A bill you recorded — increases what you owe them. */
  debit: number;
  /** A payment you recorded — reduces it. */
  credit: number;
}

export interface ReconcilingCandidate {
  id: string;
  date: string;
  reference: string;
  /** Plain description; deliberately does not say which list it belongs on. */
  description: string;
  amount: number;
}

export interface ReconciliationInput {
  statementLines: StatementLine[];
  ledgerLines: LedgerLine[];
  candidates: ReconcilingCandidate[];
  choices: Record<string, ItemChoice | null | undefined>;
}

export interface WorksheetRow {
  candidate: ReconcilingCandidate;
  choice: Exclude<ItemChoice, 'IGNORE'>;
  /** Signed effect on the ledger balance: + to catch up, − to remove. */
  effect: number;
}

export interface Reconciliation {
  /** Per the supplier's statement — the sum of their lines. */
  statementBalance: number;
  /** Per your own books — the sum of your lines. */
  ledgerBalance: number;
  /** statementBalance − ledgerBalance: the gap that has to be explained. */
  difference: number;
  /** Accepted candidates, in the order they were offered. */
  rows: WorksheetRow[];
  /** Net effect of the accepted adjustments. */
  adjustments: number;
  /** Your balance after the adjustments. */
  adjustedLedger: number;
  /** statementBalance − adjustedLedger. Zero means it foots. */
  residual: number;
  /** Candidates the student has not looked at yet. */
  pending: number;
  reviewed: number;
  rejected: number;
  /** Every candidate reviewed *and* the worksheet footing to the penny. */
  reconciled: boolean;
  findings: string[];
}

/** Money to the penny, so a residual of 0.004 is nil rather than a failure. */
function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** A balance on either side: what is owed, so debits increase and credits reduce. */
function balanceOf(lines: Array<{ debit: number; credit: number }>): number {
  return r2(lines.reduce((sum, l) => sum + Number(l.debit ?? 0) - Number(l.credit ?? 0), 0));
}

/**
 * The signed effect of an accepted item on the *ledger* balance.
 *
 * Both directions are expressed from the ledger's point of view because
 * that is the side being adjusted: the statement is what it is, and the
 * reconciliation is your books being brought to a position where the
 * difference is explained.
 */
export function itemEffect(choice: 'ADD' | 'DEDUCT', amount: number): number {
  return choice === 'ADD' ? r2(amount) : r2(-amount);
}

export function computeReconciliation(input: ReconciliationInput): Reconciliation {
  const statementBalance = balanceOf(input.statementLines);
  const ledgerBalance = balanceOf(input.ledgerLines);
  const findings: string[] = [];

  const rows: WorksheetRow[] = [];
  let pending = 0;
  let rejected = 0;
  let reviewed = 0;

  for (const candidate of input.candidates) {
    const choice = input.choices[candidate.id] ?? null;

    if (choice === null || choice === undefined) {
      pending++;
      continue;
    }
    reviewed++;

    if (choice === 'IGNORE') {
      rejected++;
      continue;
    }

    rows.push({
      candidate,
      choice,
      effect: itemEffect(choice, candidate.amount)
    });
  }

  const adjustments = r2(rows.reduce((sum, row) => sum + row.effect, 0));
  const adjustedLedger = r2(ledgerBalance + adjustments);
  const difference = r2(statementBalance - ledgerBalance);
  const residual = r2(statementBalance - adjustedLedger);

  if (pending > 0) {
    findings.push(
      `${pending} candidate${pending === 1 ? '' : 's'} still to review — a reconciliation is only ` +
        'complete when every item has been accepted or ruled out.'
    );
  }
  if (pending === 0 && residual !== 0) {
    // Deliberately does not say which item is wrong: naming the misjudged
    // candidate would hand over the answer the student is meant to derive
    // from comparing the two lists.
    findings.push(
      `The worksheet is out by $${Math.abs(residual).toFixed(2)} ` +
        `${residual > 0 ? 'short of' : 'over'} the supplier's statement. ` +
        'Re-check each accepted item against both printouts.'
    );
  }

  return {
    statementBalance,
    ledgerBalance,
    difference,
    rows,
    adjustments,
    adjustedLedger,
    residual,
    pending,
    reviewed,
    rejected,
    reconciled: pending === 0 && residual === 0,
    findings
  };
}

/**
 * Whether an item already appears on a list, matched on reference.
 *
 * The check a reconciliation actually turns on: a candidate that is on both
 * sides is not a difference at all, whatever the supplier's narrative says.
 */
export function appearsOn(
  lines: Array<{ reference: string }>,
  reference: string
): boolean {
  const target = reference.trim().toUpperCase();
  return lines.some(l => l.reference.trim().toUpperCase() === target);
}

/**
 * Classify a candidate against the two lists.
 *
 * A supplier's payment carries their reference and your payment carries
 * yours, so matching on reference alone would report a settled item as a
 * difference. An amount that lands on the same date is the same payment
 * whatever the two systems chose to call it — which is precisely why a
 * candidate that *looks* one-sided has to be checked against both lists
 * before it is believed.
 *
 * Returned for the student's own working rather than shown as a verdict —
 * the app lets them see where each reference sits and lets the arithmetic
 * decide, but this is the reasoning the hint ladder is built on.
 */
export function locateCandidate(
  candidate: ReconcilingCandidate,
  input: Pick<ReconciliationInput, 'statementLines' | 'ledgerLines'>
): 'BOTH' | 'STATEMENT_ONLY' | 'LEDGER_ONLY' | 'NEITHER' {
  const onStatement = matchesLine(input.statementLines, candidate);
  const onLedger = matchesLine(input.ledgerLines, candidate);
  if (onStatement && onLedger) return 'BOTH';
  if (onStatement) return 'STATEMENT_ONLY';
  if (onLedger) return 'LEDGER_ONLY';
  return 'NEITHER';
}

function matchesLine(
  lines: Array<{ reference: string; date: string; debit: number; credit: number }>,
  candidate: ReconcilingCandidate
): boolean {
  if (appearsOn(lines, candidate.reference)) return true;
  // Same figure on the same day, under whatever name each side gave it.
  const date = candidate.date.trim();
  return lines.some(l => {
    const lineAmount = Number(l.debit ?? 0) || Number(l.credit ?? 0);
    return l.date.trim() === date && r2(lineAmount) === r2(candidate.amount);
  });
}

export const CHOICE_LABELS: Record<ItemChoice, string> = {
  IGNORE: 'Rule out',
  ADD: 'Add to our balance',
  DEDUCT: 'Deduct from our balance'
};

/** The shape a scenario seeds, so the guest workspace can build the same two lists. */
export interface StatementSeed {
  supplier: string;
  reference: string;
  statementDate: string;
  lines: Array<{
    side: 'STATEMENT' | 'LEDGER';
    date: string;
    reference: string;
    debit: number;
    credit: number;
  }>;
  candidates: Array<{
    date: string;
    reference: string;
    description: string;
    amount: number;
  }>;
}

/**
 * Build the two lists from a scenario, with nothing reviewed yet.
 *
 * The signed-out workspace has no company to read from, so it works the
 * same statement straight off the template — which is possible only
 * because both lists are seeded data rather than derived from a ledger
 * that does not exist yet. Choices live in the caller's state, so a guest
 * session reaches the same worksheet a signed-in one does, it simply has
 * nowhere to record it.
 */
export function buildFromSeed(seed: StatementSeed, companyId: string) {
  const counters: Record<string, number> = { STATEMENT: 0, LEDGER: 0 };
  const statementLines: StatementLine[] = [];
  const ledgerLines: LedgerLine[] = [];

  for (const l of seed.lines) {
    const line: StatementLine = {
      id: `${l.side}-${counters[l.side]++}`,
      date: l.date,
      reference: l.reference,
      debit: Number(l.debit ?? 0),
      credit: Number(l.credit ?? 0)
    };
    (l.side === 'STATEMENT' ? statementLines : ledgerLines).push(line);
  }

  const candidates: ReconcilingCandidate[] = seed.candidates.map((c, i) => ({
    id: `c${i}`,
    date: c.date,
    reference: c.reference,
    description: c.description,
    amount: Number(c.amount ?? 0)
  }));

  return {
    statement: {
      id: companyId,
      supplier: seed.supplier,
      reference: seed.reference,
      statementDate: seed.statementDate,
      reconciledAt: null as Date | string | null
    },
    statementLines,
    ledgerLines,
    candidates
  };
}

/**
 * Recompute the worksheet from the current choices.
 *
 * The same function the server runs, so a signed-out student is marked
 * against the arithmetic a signed-in one is — a guest session that
 * reconciled differently would mean two marking schemes for one rule.
 */
export function withReconciliation<T extends { statementLines: StatementLine[]; ledgerLines: LedgerLine[]; candidates: Array<ReconcilingCandidate & { choice?: ItemChoice | null }> }>(
  state: T
): T & { reconciliation: Reconciliation } {
  const choices: Record<string, ItemChoice | null> = {};
  for (const c of state.candidates) choices[c.id] = c.choice ?? null;

  return {
    ...state,
    reconciliation: computeReconciliation({
      statementLines: state.statementLines,
      ledgerLines: state.ledgerLines,
      candidates: state.candidates,
      choices
    })
  };
}
