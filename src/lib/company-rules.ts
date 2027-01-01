import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { REQUIRED_CONTROL_CODES } from './account-codes';
import {
  computeCashFlowStatement,
  computeFinancialStatements,
  computeGeneralLedger,
  type AccountDef,
  type ComputedAccount,
  type JournalEntryRecord
} from './accounting-engine';
import { resolveReview, type StoredStatementReview } from './statement-review';
import { applyChartStructure } from './scenarios';

/**
 * A failure that is the caller's fault (bad payload, unknown account),
 * expressed as an HTTP status + message. Routes translate it into a response
 * so validation logic stays in one place instead of being re-written per route.
 */
export class RuleError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'RuleError';
    this.status = status;
  }
}

type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

/** Wrap a handler that may throw RuleError into a uniform result. */
export async function guard<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    if (err instanceof RuleError) {
      return { ok: false, status: err.status, error: err.message };
    }
    throw err;
  }
}

/**
 * Load a company only if it belongs to `userId`.
 *
 * Returns null for both "does not exist" and "belongs to someone else", so a
 * caller cannot probe for the existence of another student's company.
 *
 * The chart of accounts is always included: every posting route needs it to
 * validate account codes, and it is a single small relation either way.
 */
export function loadOwnedCompany(userId: string, companyId: string) {
  return prisma.companyScenario.findFirst({
    where: { id: companyId, userId },
    include: { accounts: { select: { code: true, category: true } } }
  });
}

/** Set of account codes available in a company, for O(1) membership checks. */
export function accountCodeSet(accounts: Array<{ code: string }> | undefined): Set<string> {
  return new Set((accounts ?? []).map(a => a.code));
}

/**
 * Throw a 400 if any referenced account code is absent from the company.
 *
 * This is the fix for the "ghost account" bug: an unknown code used to be
 * accepted and then silently skipped by `computeGeneralLedger`, which left the
 * trial balance out of balance with no error surfaced anywhere.
 */
export function assertAccountCodes(
  codes: string[],
  available: Set<string>,
  label = 'account'
): void {
  const missing = [...new Set(codes)].filter(c => !available.has(c));
  if (missing.length > 0) {
    throw new RuleError(
      400,
      `Unknown ${label} code${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. ` +
        'Choose an account from this company\'s chart of accounts.'
    );
  }
}

/**
 * Assert that the automatic-posting control accounts all exist, so invoice,
 * bank-feed and depreciation postings cannot half-succeed.
 */
export function assertControlAccounts(available: Set<string>): void {
  const missing = REQUIRED_CONTROL_CODES.filter(c => !available.has(c));
  if (missing.length > 0) {
    throw new RuleError(
      500,
      `This company's chart of accounts is missing required control account(s): ${missing.join(', ')}.`
    );
  }
}

/**
 * Coerce a Prisma `Decimal` (or anything numeric) to a JS number.
 *
 * Money is stored as Decimal for exact round-tripping, but Prisma returns
 * Decimal instances which do not coerce with `+`, `>` or `Math.abs`.
 * Server-side arithmetic goes through this helper; values are re-serialised
 * to plain numbers before they reach the client.
 */
export function toNum(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value === null || value === undefined) return 0;
  if (value instanceof Prisma.Decimal) return value.toNumber();
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Round to 2 decimal places — the single source of truth for money math. */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Reject a posting once the year-end closing entry has been posted.
 *
 * The lock is derived rather than stored: the closing entry *is* the fact
 * that the year is closed, so there is no second flag that can disagree with
 * it, and reversing that one entry reopens the year. The reverse route
 * deliberately does not call this — undoing the close is how you reopen.
 */
export async function assertYearOpen(company: { id: string; fiscalYearEnd: string }): Promise<void> {
  const closed = await prisma.journalEntry.findFirst({
    where: { companyId: company.id, sourceType: 'CLOSING', reversedBy: null },
    select: { id: true }
  });
  if (closed) {
    throw new RuleError(
      409,
      `FY ${company.fiscalYearEnd.slice(0, 4)} is closed. ` +
        'Reverse the year-end closing entry to reopen it before posting.'
    );
  }
}

/**
 * Load a company's chart, journals and computed ledger server-side.
 *
 * Routes that strike a balance — closing the year, disposing of an asset —
 * must read the actual stored ledger rather than trust a figure sent by the
 * browser, so this is the one place that builds it.
 */
export async function loadCompanyLedger(companyId: string): Promise<{
  accountDefs: AccountDef[];
  records: JournalEntryRecord[];
  ledger: Record<string, ComputedAccount>;
}> {
  const [company, accounts, journals] = await Promise.all([
    prisma.companyScenario.findUnique({ where: { id: companyId }, select: { slug: true } }),
    prisma.ledgerAccount.findMany({ where: { companyId } }),
    prisma.journalEntry.findMany({ where: { companyId }, include: { lines: true } })
  ]);

  // Chart structure — statement roles and contra relationships — comes from
  // the scenario the company was provisioned from (F-14), overlaid on every
  // read: rows seeded before it existed pick it up here, so there is no
  // backfill to run and no version skew against the chart they came from.
  const accountDefs: AccountDef[] = applyChartStructure(
    company?.slug,
    accounts.map(a => ({
      code: a.code,
      name: a.name,
      category: a.category as AccountDef['category'],
      subtype: a.subtype,
      normalSide: a.normalSide as AccountDef['normalSide'],
      openingDr: toNum(a.openingDr),
      openingCr: toNum(a.openingCr)
    }))
  );

  const records: JournalEntryRecord[] = journals.map(j => ({
    id: j.id,
    reference: j.reference,
    date: j.date,
    description: j.description,
    sourceType: j.sourceType,
    reversedBy: j.reversedBy,
    reversalOf: j.reversalOf,
    lines: j.lines.map(l => ({
      accountCode: l.accountCode,
      debit: toNum(l.debit),
      credit: toNum(l.credit)
    }))
  }));

  return { accountDefs, records, ledger: computeGeneralLedger(accountDefs, records) };
}

/** True when two money amounts agree to within one cent. */
export function amountsMatch(a: number, b: number): boolean {
  return Math.abs(Math.abs(a) - Math.abs(b)) < 0.005;
}

/** The stored row as the API returns it: plain values, no Date objects. */
interface StatementReviewRow {
  status: string;
  checks: unknown;
  ratioAnswer: string | null;
  riskNote: string | null;
  fingerprint: string | null;
  signedOffAt: Date | null;
  reviewer: string | null;
}

function toStored(row: StatementReviewRow): StoredStatementReview {
  return {
    status: row.status as StoredStatementReview['status'],
    checks: (row.checks ?? null) as StoredStatementReview['checks'],
    ratioAnswer: row.ratioAnswer,
    riskNote: row.riskNote,
    fingerprint: row.fingerprint,
    signedOffAt: row.signedOffAt ? row.signedOffAt.toISOString() : null,
    reviewer: row.reviewer
  };
}

/**
 * Resolve a stored statement review against the pack as it stands.
 *
 * A sign-off describes the numbers it was made against, so anything that
 * has moved since reopens it. The fingerprint is canonical, so the value
 * computed here from the database matches the one the browser computes
 * from the payload — the server resolves for API consumers, the view
 * resolves again after its own postings, and the two cannot disagree.
 *
 * Only a signed-off record costs a ledger load; opened and drafted
 * records pass straight through.
 */
export async function resolveStatementReview(
  companyId: string,
  row: StatementReviewRow | null
): Promise<StoredStatementReview | null> {
  if (!row) return null;
  const stored = toStored(row);
  if (stored.status !== 'SIGNED_OFF') return stored;

  const { accountDefs, records } = await loadCompanyLedger(companyId);
  const reporting = computeGeneralLedger(accountDefs, records, { excludeClosing: true });
  const statements = computeFinancialStatements(reporting);
  const cashFlow = computeCashFlowStatement(reporting, records, statements);
  return resolveReview(stored, statements, cashFlow);
}
