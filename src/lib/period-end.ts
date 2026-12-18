/**
 * Period-end accounting: closing the year, accruals and prepayments, the
 * receivables allowance, IAS 2 write-downs, IAS 37 discounted provisions and
 * IAS 16 disposals and revaluations.
 *
 * Everything here is a pure function over numbers. Routes own the database
 * writes; these functions own the arithmetic and the standard it implements,
 * so each rule can be tested without a database and reused by the guest
 * sandbox, which has no server behind it.
 */
import { ACCT } from './account-codes';
import type { ComputedAccount, JournalEntryRecord, JournalLineInput } from './accounting-engine';

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** A journal that has been built but not yet written anywhere. */
export interface JournalDraft {
  reference: string;
  date: string;
  description: string;
  sourceType: string;
  lines: JournalLineInput[];
}

const NOMINAL_CATEGORIES = new Set(['Income', 'Expense']);
const isNominal = (a: { category: string }) => NOMINAL_CATEGORIES.has(a.category);

/* ------------------------------------------------------------------ *
 * 1. Year-end closing and the period lock
 * ------------------------------------------------------------------ */

/**
 * True once a year-end closing entry has been posted and not reversed.
 *
 * The lock is *derived* rather than stored on the company: the closing entry
 * is the fact that the year is closed, so there is no second flag that can
 * drift out of step with it, and reversing that one entry reopens the year.
 */
export function isYearClosed(journals: JournalEntryRecord[]): boolean {
  return journals.some(j => j.sourceType === 'CLOSING' && !j.reversedBy);
}

/**
 * Build the single compound entry that closes every nominal account into
 * retained earnings (IAS 10.12 / the closing process).
 *
 * Income accounts hold a credit balance and are closed with a debit; expense
 * accounts hold a debit balance and are closed with a credit. Whatever is
 * left over is the profit or loss for the period and lands in retained
 * earnings — so retained earnings moves by exactly net profit, which is why
 * the statement of financial position reads the same before and after
 * closing.
 */
export function buildClosingJournal(
  ledger: Record<string, ComputedAccount>,
  fiscalYearEnd: string
): JournalDraft | null {
  const lines: JournalLineInput[] = [];
  let debits = 0;
  let credits = 0;

  for (const acc of Object.values(ledger)) {
    if (!isNominal(acc)) continue;
    const amount = r2(acc.balance);
    if (Math.abs(amount) < 0.005) continue;

    // Take the balance in the direction that eliminates it.
    const asDebit = acc.category === 'Income' ? amount > 0 : amount < 0;
    const magnitude = Math.abs(amount);
    lines.push({
      accountCode: acc.code,
      debit: asDebit ? magnitude : 0,
      credit: asDebit ? 0 : magnitude
    });
    debits = asDebit ? r2(debits + magnitude) : debits;
    credits = asDebit ? credits : r2(credits + magnitude);
  }

  if (lines.length === 0) return null;

  const difference = r2(debits - credits);
  if (Math.abs(difference) >= 0.005) {
    lines.push({
      accountCode: ACCT.RETAINED_EARNINGS,
      debit: difference < 0 ? -difference : 0,
      credit: difference > 0 ? difference : 0
    });
  }

  return {
    reference: `CLOSE-${fiscalYearEnd}`,
    date: fiscalYearEnd,
    description: 'Year-end closing — transfer profit or loss for the period to retained earnings',
    sourceType: 'CLOSING',
    lines
  };
}

/* ------------------------------------------------------------------ *
 * 2. Accruals and prepayments
 * ------------------------------------------------------------------ */

/**
 * Accrue an expense that has been incurred but not yet invoiced:
 * Dr expense / Cr accruals (IAS 1 accrual basis — incurred in the period, so a liability arises).
 */
export function buildAccrualJournal(input: {
  expenseAccount: string;
  accrualAccount?: string;
  amount: number;
  date: string;
  reference: string;
  description: string;
}): JournalDraft {
  const amount = r2(input.amount);
  return {
    reference: input.reference,
    date: input.date,
    description: input.description,
    sourceType: 'MANUAL',
    lines: [
      { accountCode: input.expenseAccount, debit: amount, credit: 0 },
      { accountCode: input.accrualAccount ?? '2120', debit: 0, credit: amount }
    ]
  };
}

/**
 * The standard reversing entry posted at the start of the next period.
 *
 * Accruals are reversed rather than settled by hand: the reversal restores
 * the expense to the amount actually invoiced, so the estimate never has to
 * be unwound manually and next period's books start clean.
 */
export function buildAccrualReversal(accrual: JournalDraft): JournalDraft {
  return {
    reference: `REV-${accrual.reference}`,
    date: accrual.date,
    description: `Reversal of accrual — ${accrual.description}`,
    sourceType: 'MANUAL',
    lines: accrual.lines.map(l => ({
      accountCode: l.accountCode,
      debit: l.credit,
      credit: l.debit
    }))
  };
}

export interface PrepaymentRelease {
  /** Accounting month, 'YYYY-MM'. */
  period: string;
  amount: number;
}

function shiftMonth(month: string, offset: number): string {
  const [y, m] = month.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return month;
  const total = y * 12 + (m - 1) + offset;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/**
 * Split a prepayment across its coverage period.
 *
 * The final release absorbs the rounding remainder so the schedule always
 * sums to exactly the amount prepaid — a schedule that leaks a cent per
 * month is not one a student should copy.
 */
export function buildPrepaymentSchedule(input: {
  amount: number;
  startMonth: string;
  months: number;
}): PrepaymentRelease[] {
  const total = r2(input.amount);
  const months = Math.max(1, Math.floor(input.months));
  const base = r2(total / months);
  const releases: PrepaymentRelease[] = [];
  let allocated = 0;

  for (let i = 0; i < months; i++) {
    const amount = i === months - 1 ? r2(total - allocated) : base;
    allocated = r2(allocated + amount);
    releases.push({ period: shiftMonth(input.startMonth, i), amount });
  }
  return releases;
}

/** Unexpired portion of a prepayment after the releases up to `throughMonth`. */
export function prepaymentBalanceAt(schedule: PrepaymentRelease[], throughMonth: string): number {
  const total = schedule.reduce((s, r) => s + r.amount, 0);
  const released = schedule
    .filter(r => r.period <= throughMonth)
    .reduce((s, r) => s + r.amount, 0);
  return r2(total - released);
}

/** Release one month of a prepayment: Dr expense / Cr prepayments (IAS 1 accrual basis). */
export function buildPrepaymentReleaseJournal(input: {
  release: PrepaymentRelease;
  assetAccount?: string;
  expenseAccount: string;
  date: string;
  reference: string;
}): JournalDraft {
  const amount = r2(input.release.amount);
  return {
    reference: input.reference,
    date: input.date,
    description: `Release of prepayment for ${input.release.period}`,
    sourceType: 'MANUAL',
    lines: [
      { accountCode: input.expenseAccount, debit: amount, credit: 0 },
      { accountCode: input.assetAccount ?? '1230', debit: 0, credit: amount }
    ]
  };
}

/* ------------------------------------------------------------------ *
 * 3. Receivables allowance (IFRS 9 expected credit losses)
 * ------------------------------------------------------------------ */

export interface AllowanceBucket {
  label: string;
  amount: number;
  ratePercent: number;
}

export interface AllowanceRow {
  label: string;
  amount: number;
  ratePercent: number;
  allowance: number;
}

export interface AllowanceResult {
  method: 'PERCENT' | 'AGING';
  /** Receivables the allowance is struck on. */
  basis: number;
  allowance: number;
  rows: AllowanceRow[];
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));

/**
 * Estimate the loss allowance on trade receivables.
 *
 * Two accepted methods: a single percentage of the balance, or an ageing
 * where older balances carry higher rates. Out-of-range inputs are clamped
 * rather than thrown — the route validates with zod before calling, and a
 * worksheet that silently returns `NaN` would be worse than one that caps.
 */
export function computeReceivablesAllowance(input: {
  method: 'PERCENT' | 'AGING';
  receivableBalance: number;
  percent?: number;
  buckets?: AllowanceBucket[];
}): AllowanceResult {
  const receivables = Math.max(0, r2(input.receivableBalance));

  if (input.method === 'PERCENT') {
    const rate = clamp(input.percent ?? 0, 0, 100);
    const allowance = r2(receivables * (rate / 100));
    return {
      method: 'PERCENT',
      basis: receivables,
      allowance,
      rows: [{ label: 'Percentage of trade receivables', amount: receivables, ratePercent: rate, allowance }]
    };
  }

  const rows: AllowanceRow[] = (input.buckets ?? []).map(b => {
    const amount = Math.max(0, r2(b.amount));
    const rate = clamp(b.ratePercent, 0, 100);
    return { label: b.label, amount, ratePercent: rate, allowance: r2(amount * (rate / 100)) };
  });

  return {
    method: 'AGING',
    basis: r2(rows.reduce((s, row) => s + row.amount, 0)),
    allowance: r2(rows.reduce((s, row) => s + row.allowance, 0)),
    rows
  };
}

/**
 * Post the movement needed to bring the allowance account to its target.
 *
 * Returns null when the account is already correct, so a save button cannot
 * post a nil journal.
 */
export function buildAllowanceJournal(input: {
  targetAllowance: number;
  currentBalance: number;
  expenseAccount?: string;
  date: string;
  reference: string;
  description: string;
}): JournalDraft | null {
  const delta = r2(input.targetAllowance - input.currentBalance);
  if (Math.abs(delta) < 0.005) return null;

  const expense = input.expenseAccount ?? ACCT.IMPAIRMENT_EXPENSE;
  const lines: JournalLineInput[] =
    delta > 0
      ? [
          { accountCode: expense, debit: delta, credit: 0 },
          { accountCode: ACCT.RECEIVABLES_ALLOWANCE, debit: 0, credit: delta }
        ]
      : [
          { accountCode: ACCT.RECEIVABLES_ALLOWANCE, debit: -delta, credit: 0 },
          { accountCode: expense, debit: 0, credit: -delta }
        ];

  return {
    reference: input.reference,
    date: input.date,
    description: input.description,
    sourceType: 'MANUAL',
    lines
  };
}

/* ------------------------------------------------------------------ *
 * 4. IAS 2 — inventory at net realisable value
 * ------------------------------------------------------------------ */

export interface InventoryLine {
  code: string;
  name: string;
  cost: number;
  nrv: number;
}

export interface NRVLine extends InventoryLine {
  /** Amount by which cost exceeds NRV, and so must be written down. */
  shortfall: number;
}

export interface NRVResult {
  lines: NRVLine[];
  totalCost: number;
  totalNRV: number;
  writeDown: number;
  isImpaired: boolean;
}

/**
 * Compare each item's cost with its net realisable value (IAS 2.28–33).
 *
 * The shortfall is struck item by item: IAS 2.29 requires the write-down for
 * each item of inventory, because a write-down on one item may not be
 * offset by an unrealised gain on another.
 */
export function computeInventoryWriteDown(lines: InventoryLine[]): NRVResult {
  const rows: NRVLine[] = lines.map(l => {
    const cost = Math.max(0, r2(l.cost));
    const nrv = Math.max(0, r2(l.nrv));
    return { ...l, cost, nrv, shortfall: r2(Math.max(0, cost - nrv)) };
  });

  const totalCost = r2(rows.reduce((s, l) => s + l.cost, 0));
  const totalNRV = r2(rows.reduce((s, l) => s + l.nrv, 0));
  const writeDown = r2(rows.reduce((s, l) => s + l.shortfall, 0));

  return { lines: rows, totalCost, totalNRV, writeDown, isImpaired: writeDown > 0 };
}

/** Dr write-down expense / Cr inventory (IAS 2.34). */
export function buildWriteDownJournal(result: NRVResult, input: {
  inventoryAccount?: string;
  expenseAccount?: string;
  date: string;
  reference: string;
  description: string;
}): JournalDraft | null {
  if (!result.isImpaired) return null;
  const amount = result.writeDown;
  return {
    reference: input.reference,
    date: input.date,
    description: input.description,
    sourceType: 'MANUAL',
    lines: [
      { accountCode: input.expenseAccount ?? ACCT.IMPAIRMENT_EXPENSE, debit: amount, credit: 0 },
      { accountCode: input.inventoryAccount ?? ACCT.INVENTORY, debit: 0, credit: amount }
    ]
  };
}

/* ------------------------------------------------------------------ *
 * 5. IAS 37 — provisions measured at present value
 * ------------------------------------------------------------------ */

export interface ProvisionYear {
  year: number;
  openingPV: number;
  interest: number;
  closingPV: number;
}

export interface ProvisionResult {
  /** Amount the provision is recognised at: the future outflow discounted. */
  presentValue: number;
  schedule: ProvisionYear[];
  totalInterest: number;
  /** The undiscounted cash the provision is expected to settle. */
  expectedOutflow: number;
}

/**
 * Discount a future settlement and unwind the unwritten-off interest.
 *
 * IAS 37.45 requires a provision to be measured at the present value of the
 * expenditure expected to be required to settle the obligation, and .59
 * requires the unwinding of discount to be recognised as a finance cost so
 * that the provision is carried forward at its present value each year.
 */
export function computeProvisionSchedule(input: {
  estimatedAmount: number;
  discountRatePercent: number;
  years: number;
}): ProvisionResult {
  const expectedOutflow = Math.max(0, r2(input.estimatedAmount));
  const rate = clamp(input.discountRatePercent, 0, 100) / 100;
  const years = Math.max(1, Math.floor(input.years));

  const presentValue = r2(expectedOutflow / Math.pow(1 + rate, years));

  const schedule: ProvisionYear[] = [];
  let opening = presentValue;
  for (let year = 1; year <= years; year++) {
    const isLast = year === years;
    // The final year's unwinding is the amount still needed to carry the
    // provision back to the cash it is expected to settle — so total interest
    // recognised always equals the difference between the outflow and the
    // amount recognised, to the cent.
    const interest = isLast ? r2(expectedOutflow - opening) : r2(opening * rate);
    const closing = isLast ? expectedOutflow : r2(opening + interest);
    schedule.push({ year, openingPV: r2(opening), interest, closingPV: closing });
    opening = closing;
  }

  return {
    presentValue,
    schedule,
    totalInterest: r2(schedule.reduce((s, y) => s + y.interest, 0)),
    expectedOutflow
  };
}

/* ------------------------------------------------------------------ *
 * 6. IAS 16 — disposals and revaluations
 * ------------------------------------------------------------------ */

export interface DisposalResult {
  lines: JournalLineInput[];
  netBookValue: number;
  /** Positive is a gain, negative a loss. */
  gainOrLoss: number;
}

/**
 * Derecognise an asset on disposal and recognise the difference between the
 * proceeds and carrying amount in profit or loss (IAS 16.68–71).
 *
 * The accumulated depreciation is cleared against cost first, so the asset's
 * cost account closes to nil and the register cannot keep depreciating an
 * item that has been sold.
 */
export function buildDisposalJournal(input: {
  cost: number;
  accumulatedDep: number;
  proceeds: number;
  costAccount: string;
  accumAccount: string;
  gainLossAccount: string;
  cashAccount?: string;
}): DisposalResult {
  const cost = Math.max(0, r2(input.cost));
  const accumulatedDep = Math.max(0, r2(input.accumulatedDep));
  const proceeds = Math.max(0, r2(input.proceeds));

  const netBookValue = r2(cost - accumulatedDep);
  const gainOrLoss = r2(proceeds - netBookValue);

  const lines: JournalLineInput[] = [];
  if (proceeds > 0) {
    lines.push({ accountCode: input.cashAccount ?? ACCT.CASH, debit: proceeds, credit: 0 });
  }
  if (accumulatedDep > 0) {
    lines.push({ accountCode: input.accumAccount, debit: accumulatedDep, credit: 0 });
  }
  lines.push({ accountCode: input.costAccount, debit: 0, credit: cost });
  if (gainOrLoss > 0) {
    lines.push({ accountCode: input.gainLossAccount, debit: 0, credit: gainOrLoss });
  } else if (gainOrLoss < 0) {
    lines.push({ accountCode: input.gainLossAccount, debit: -gainOrLoss, credit: 0 });
  }

  return { lines, netBookValue, gainOrLoss };
}

export interface RevaluationResult {
  lines: JournalLineInput[];
  previousCarryingAmount: number;
  /** Positive is a surplus taken to OCI; negative a loss taken to profit or loss. */
  revaluationAmount: number;
  direction: 'SURPLUS' | 'DEFICIT' | 'NONE';
}

/**
 * Restate an asset to fair value using the elimination method (IAS 16.35(b)).
 *
 * Accumulated depreciation is eliminated against cost and the net book value
 * is then adjusted to fair value. An increase is recognised in other
 * comprehensive income and accumulated in equity as revaluation surplus; a
 * decrease is charged to profit or loss, because the surplus may not be
 * reduced below nil.
 */
export function buildRevaluationJournal(input: {
  cost: number;
  accumulatedDep: number;
  fairValue: number;
  costAccount: string;
  accumAccount: string;
  surplusAccount: string;
  lossAccount: string;
}): RevaluationResult {
  const cost = Math.max(0, r2(input.cost));
  const accumulatedDep = Math.max(0, r2(input.accumulatedDep));
  const previousCarryingAmount = r2(cost - accumulatedDep);
  const revaluationAmount = r2(Math.max(0, r2(input.fairValue)) - previousCarryingAmount);

  const lines: JournalLineInput[] = [];
  if (accumulatedDep > 0) {
    lines.push({ accountCode: input.accumAccount, debit: accumulatedDep, credit: 0 });
    lines.push({ accountCode: input.costAccount, debit: 0, credit: accumulatedDep });
  }
  if (revaluationAmount > 0) {
    lines.push({ accountCode: input.costAccount, debit: revaluationAmount, credit: 0 });
    lines.push({ accountCode: input.surplusAccount, debit: 0, credit: revaluationAmount });
  } else if (revaluationAmount < 0) {
    lines.push({ accountCode: input.costAccount, debit: 0, credit: -revaluationAmount });
    lines.push({ accountCode: input.lossAccount, debit: -revaluationAmount, credit: 0 });
  }

  return {
    lines,
    previousCarryingAmount,
    revaluationAmount,
    direction: revaluationAmount > 0 ? 'SURPLUS' : revaluationAmount < 0 ? 'DEFICIT' : 'NONE'
  };
}
