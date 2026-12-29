/**
 * Processing a batch of messy supplier documents before period-end close.
 *
 * The documents arrive the way documents actually arrive: some are fine,
 * one belongs to next period, one has never been signed off, and one has
 * been entered twice under two different invoice numbers. None of that is
 * written on them. It has to be worked out from the date against the year
 * end, from whether the approval is there, and from comparing the batch
 * against itself and against what is already in the ledger.
 *
 * Three properties shape the implementation:
 *
 *   1. **Nothing is judged as it is chosen.** A decision is recorded and
 *      only the whole batch, on submission, says whether it was right.
 *      Feedback per document would turn the task into trying all four
 *      answers until one is accepted — which tests patience, not the
 *      ability to read a date against a year end.
 *
 *   2. **The findings name the error, never the document.** "One cut-off
 *      still mis-stated" tells the student that a date slipped past them
 *      and leaves finding it to them. Naming the document would hand over
 *      the very reading the exercise is for.
 *
 *   3. **A duplicate is recognised by what it repeats, not by its label.**
 *      Two entries with the same stock code, the same figure and the same
 *      day are one transaction entered twice — the first is the original
 *      and the second is the double, which is why position, not content,
 *      decides which is which.
 *
 * Nothing here reaches the ledger on its own. The batch posts when it is
 * submitted and correct, and only the documents marked for posting.
 */
export type Disposition = 'POST' | 'DEFER' | 'RETURN' | 'REJECT';

/** The errors a document can carry, named the way the findings report them. */
export type TrapType = 'CUT_OFF' | 'APPROVAL' | 'DUPLICATE';

export interface ReviewDocument {
  id: string;
  /** Order within the batch; decides which of a duplicated pair is the original. */
  position: number;
  reference: string;
  counterparty: string;
  documentDate: string;
  stockCode: string;
  amount: number;
  accountCode: string;
  requiresApproval: boolean;
  approved: boolean;
}

export interface BatchInput {
  documents: ReviewDocument[];
  choices: Record<string, Disposition | null | undefined>;
  fiscalYearEnd: string;
  /** References already in the purchase ledger — a repeat of one of these is a duplicate. */
  recordedReferences: string[];
}

export interface BatchRow {
  document: ReviewDocument;
  choice: Disposition | null;
  /** What the document actually requires. Never sent to a signed-in client. */
  required: Disposition;
  correct: boolean;
}

export interface BatchResult {
  rows: BatchRow[];
  decided: number;
  pending: number;
  /** Documents decided, but decided wrongly. */
  wrong: number;
  /** Every document decided, and every one decided correctly. */
  cleared: boolean;
  /** The trap behind each mis-stated document, counted by type. */
  errors: Partial<Record<TrapType, number>>;
  findings: string[];
}

export const DISPOSITIONS: Disposition[] = ['POST', 'DEFER', 'RETURN', 'REJECT'];

const r2 = (n: number) => Math.round(n * 100) / 100;

/** ISO dates compare correctly as strings, which is why everything is stored as one. */
function afterYearEnd(documentDate: string, fiscalYearEnd: string): boolean {
  return documentDate.trim() > fiscalYearEnd.trim();
}

function sameReference(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

/**
 * Whether this document repeats an earlier one.
 *
 * Two different invoice numbers for the same stock code, the same figure
 * and the same day are not two purchases — one transaction keyed twice.
 * The earlier entry in the batch is kept and the later one is the double,
 * because the batch is read in the order it arrived and the first record
 * of a transaction is the one the business acted on.
 */
function isDuplicate(
  doc: ReviewDocument,
  documents: ReviewDocument[],
  recordedReferences: string[]
): boolean {
  if (recordedReferences.some(ref => sameReference(ref, doc.reference))) return true;

  return documents.some(
    other =>
      other.id !== doc.id &&
      other.position < doc.position &&
      sameReference(other.stockCode, doc.stockCode) &&
      r2(other.amount) === r2(doc.amount) &&
      other.documentDate.trim() === doc.documentDate.trim()
  );
}

/**
 * What the document requires, from the facts on it.
 *
 * Order matters: a document that is both out of period and unsigned is
 * first a cut-off problem, because deferring it means next period's
 * approval process handles it rather than this one's.
 */
export function requiredDisposition(
  doc: ReviewDocument,
  input: Pick<BatchInput, 'documents' | 'fiscalYearEnd' | 'recordedReferences'>
): Disposition {
  if (afterYearEnd(doc.documentDate, input.fiscalYearEnd)) return 'DEFER';
  if (doc.requiresApproval && !doc.approved) return 'RETURN';
  if (isDuplicate(doc, input.documents, input.recordedReferences)) return 'REJECT';
  return 'POST';
}

/** Which trap a required disposition represents, for the findings. */
function trapOf(required: Disposition): TrapType | null {
  if (required === 'DEFER') return 'CUT_OFF';
  if (required === 'RETURN') return 'APPROVAL';
  if (required === 'REJECT') return 'DUPLICATE';
  return null;
}

const TRAP_TEXT: Record<TrapType, string> = {
  CUT_OFF: 'dated after the year end and belonging to the next period',
  APPROVAL: 'raised without the approval it needs',
  DUPLICATE: 'a duplicate of an entry already in the batch or the ledger'
};

/**
 * Which ledger references count against a batch.
 *
 * The bills the batch itself created are excluded. A processed document
 * carries its own reference into the ledger as its own record, and
 * counting that as a repeat would have every posted document duplicating
 * itself the instant it posts — the batch would report itself wrong
 * immediately after clearing, which is exactly what happened before this
 * rule was written down.
 *
 * Only bills that actually entered the ledger are excluded (those with a
 * journal reference): a document rejected as a repeat of an earlier bill
 * creates nothing, so its reference must keep counting against it.
 */
export function externalReferences(
  ledgerReferences: string[],
  batch: Array<{ reference: string; journalRef: string | null }>
): string[] {
  const self = new Set(
    batch.filter(d => d.journalRef).map(d => d.reference.trim().toUpperCase())
  );
  return ledgerReferences.filter(ref => !self.has(ref.trim().toUpperCase()));
}

export function evaluateBatch(input: BatchInput): BatchResult {
  const errors: Partial<Record<TrapType, number>> = {};
  const rows: BatchRow[] = [];
  let decided = 0;
  let pending = 0;
  let wrong = 0;

  for (const document of input.documents) {
    const choice = input.choices[document.id] ?? null;
    const required = requiredDisposition(document, input);
    const correct = choice !== null && choice === required;

    if (choice === null) pending++;
    else decided++;
    if (choice !== null && !correct) wrong++;

    if (choice !== null && !correct) {
      const trap = trapOf(required);
      if (trap) errors[trap] = (errors[trap] ?? 0) + 1;
    }

    rows.push({ document, choice, required, correct });
  }

  const findings: string[] = [];
  if (pending > 0) {
    findings.push(
      `${pending} document${pending === 1 ? '' : 's'} still to decide — a batch is only ` +
        'processed once every item in it has been dispositioned.'
    );
  }
  if (pending === 0 && wrong > 0) {
    // Named by error, never by document: knowing a cut-off slipped past is
    // the lesson, and finding which date did it is the work.
    const parts = (Object.keys(errors) as TrapType[])
      .sort()
      .map(t => `${errors[t]} ${TRAP_TEXT[t]}`);
    findings.push(
      `${wrong} document${wrong === 1 ? '' : 's'} need${wrong === 1 ? 's' : ''} reconsidering: ` +
        `${parts.join('; ')}.`
    );
  }

  return {
    rows,
    decided,
    pending,
    wrong,
    cleared: pending === 0 && wrong === 0,
    errors,
    findings
  };
}

/**
 * The documents that should reach the ledger, in batch order.
 *
 * Returned only for a cleared batch, so a submission that is wrong posts
 * nothing at all rather than posting the half it got right — a batch that
 * is partly in the books is worse than one that is wholly out of them.
 */
export function postableDocuments(result: BatchResult): ReviewDocument[] {
  if (!result.cleared) return [];
  return result.rows.filter(r => r.choice === 'POST').map(r => r.document);
}
