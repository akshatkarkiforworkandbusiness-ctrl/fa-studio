/**
 * IFRS 15 Revenue from Contracts with Customers.
 *
 * The standard is a five-step model:
 *
 *   1. Identify the contract with the customer.
 *   2. Identify the performance obligations in the contract.
 *   3. Determine the transaction price.
 *   4. Allocate the transaction price to the performance obligations.
 *   5. Recognise revenue when (or as) each obligation is satisfied.
 *
 * Step 1 is evidenced elsewhere in the app — a signed order, an invoice, a
 * bank receipt — so this module owns steps 2 to 5. Everything here is derived
 * from the contract's own figures: nothing is a hard-coded release amount.
 */

import { r2 } from './period-end';

/** How an obligation transfers to the customer (IFRS 15.35 and 38). */
export type SatisfactionMethod = 'AT_POINT' | 'OVER_TIME';

export interface PerformanceObligationInput {
  id: string;
  description: string;
  /**
   * IFRS 15.76 — the price at which the entity would sell that good or
   * service separately, i.e. the standalone selling price.
   */
  standaloneSellingPrice: number;
  satisfactionMethod: SatisfactionMethod;
}

export interface RevenueContractInput {
  contractRef: string;
  customer: string;
  /** Fixed consideration promised by the customer. */
  fixedConsideration: number;
  /** Rebates, volume discounts, bonuses and penalties (IFRS 15.50–54). */
  variableConsideration: number;
  /**
   * IFRS 15.56 constraint — the percentage of the variable consideration it
   * is highly probable will not reverse. Anything beyond it is left out of
   * the transaction price until the uncertainty resolves, because recognising
   * revenue that later has to be given back is the error the constraint
   * exists to prevent. Defaults to 100 (fully unconstrained).
   */
  variableConstraintPercent?: number;
  /**
   * IFRS 15.60–65 — the restatement of promised consideration for the time
   * value of money. Negative when the customer pays before the goods or
   * services transfer (the difference is presented as interest income under
   * IFRS 15.75); positive when the entity defers payment to the customer.
   * Defaults to 0, which is the common case of no significant financing.
   */
  financingComponent?: number;
  obligations: PerformanceObligationInput[];
}

export interface TransactionPriceResult {
  fixedConsideration: number;
  variableConsideration: number;
  variableConsiderationIncluded: number;
  variableConsiderationExcluded: number;
  financingComponent: number;
  transactionPrice: number;
}

const clampPercent = (n: number) => Math.min(100, Math.max(0, n));

/**
 * Step 3 — determine the transaction price.
 *
 * The transaction price is fixed consideration, plus whatever variable
 * consideration survives the constraint, restated for financing.
 */
export function computeTransactionPrice(input: RevenueContractInput): TransactionPriceResult {
  if (!Number.isFinite(input.fixedConsideration) || input.fixedConsideration < 0) {
    throw new Error('Fixed consideration must be a non-negative amount.');
  }
  if (!Number.isFinite(input.variableConsideration) || input.variableConsideration < 0) {
    throw new Error('Variable consideration must be a non-negative amount.');
  }

  const constraint = clampPercent(input.variableConstraintPercent ?? 100);
  const variableConsiderationIncluded = r2(input.variableConsideration * (constraint / 100));
  const variableConsiderationExcluded = r2(input.variableConsideration - variableConsiderationIncluded);
  const financingComponent = input.financingComponent ?? 0;

  const transactionPrice = r2(
    input.fixedConsideration + variableConsiderationIncluded + financingComponent
  );

  if (transactionPrice < 0) {
    throw new Error('The transaction price cannot be negative.');
  }

  return {
    fixedConsideration: r2(input.fixedConsideration),
    variableConsideration: r2(input.variableConsideration),
    variableConsiderationIncluded,
    variableConsiderationExcluded,
    financingComponent: r2(financingComponent),
    transactionPrice
  };
}

export interface AllocatedObligation extends PerformanceObligationInput {
  allocatedPrice: number;
}

export interface AllocationResult {
  transactionPrice: number;
  totalStandaloneSellingPrice: number;
  obligations: AllocatedObligation[];
  /**
   * The cent or two that relative allocation cannot split evenly. Pushed onto
   * the largest obligation so the allocation sums to the transaction price
   * exactly — a schedule that is a cent short will not tie out later.
   */
  roundingDifference: number;
}

/**
 * Step 4 — allocate the transaction price to the performance obligations on a
 * relative standalone-selling-price basis (IFRS 15.73–76).
 */
export function allocateTransactionPrice(
  transactionPrice: number,
  obligations: PerformanceObligationInput[]
): AllocationResult {
  if (!Number.isFinite(transactionPrice) || transactionPrice < 0) {
    throw new Error('The transaction price must be a non-negative amount.');
  }
  if (obligations.length === 0) {
    throw new Error('A contract needs at least one performance obligation.');
  }

  const totalStandaloneSellingPrice = r2(
    obligations.reduce((sum, o) => sum + o.standaloneSellingPrice, 0)
  );
  if (totalStandaloneSellingPrice <= 0) {
    throw new Error('Standalone selling prices must sum to more than zero to allocate on.');
  }

  const allocated = obligations.map(o => ({
    ...o,
    standaloneSellingPrice: r2(o.standaloneSellingPrice),
    allocatedPrice: r2((transactionPrice * o.standaloneSellingPrice) / totalStandaloneSellingPrice)
  }));

  const assigned = r2(allocated.reduce((sum, o) => sum + o.allocatedPrice, 0));
  const roundingDifference = r2(transactionPrice - assigned);

  // The remainder belongs to the obligation the customer values most, where a
  // rounding difference is least visible.
  const largest = allocated.reduce((best, o) =>
    o.standaloneSellingPrice > best.standaloneSellingPrice ? o : best
  );
  largest.allocatedPrice = r2(largest.allocatedPrice + roundingDifference);

  return {
    transactionPrice: r2(transactionPrice),
    totalStandaloneSellingPrice,
    obligations: allocated,
    roundingDifference
  };
}

export interface RevenuePeriod {
  period: number;
  label: string;
  /** Cumulative percentage of the obligation satisfied by the end of this period. */
  cumulativeProgressPercent: number;
}

export interface RevenueScheduleRow {
  period: number;
  label: string;
  /** Revenue earned in this period. */
  recognised: number;
  cumulativeRecognised: number;
  /** Consideration still held as a contract liability because it is not yet earned. */
  contractLiability: number;
}

/**
 * Step 5 — recognise revenue over the life of an obligation.
 *
 * The caller supplies cumulative progress per period, so a straight-line
 * licence, a percentage-of-completion build and a point-in-time delivery all
 * run through the same code. Progress is clamped and forced to be
 * non-decreasing: a schedule that went backwards would credit revenue the
 * entity has not earned.
 */
export function buildRevenueSchedule(
  obligation: AllocatedObligation,
  periods: RevenuePeriod[]
): RevenueScheduleRow[] {
  if (periods.length === 0) {
    throw new Error('A revenue schedule needs at least one period.');
  }

  const rows: RevenueScheduleRow[] = [];
  let previousProgress = 0;
  let cumulative = 0;

  for (const period of periods) {
    const progress = clampPercent(period.cumulativeProgressPercent);
    if (progress < previousProgress) {
      throw new Error(
        `Cumulative progress went backwards at period ${period.period} (${period.label}).`
      );
    }

    const isLast = period === periods[periods.length - 1];
    const remaining = r2(obligation.allocatedPrice - cumulative);
    // The last period takes whatever is left so the schedule lands exactly on
    // the allocated price rather than on a rounded approximation of it. Every
    // other period is capped at what is still unrecognised: rounding a
    // fraction up across several periods can otherwise run the schedule past
    // the contract price and report a negative contract liability, which is
    // not a balance any ledger carries.
    const recognised = isLast
      ? remaining
      : Math.min(
          r2((obligation.allocatedPrice * (progress - previousProgress)) / 100),
          Math.max(0, remaining)
        );

    cumulative = r2(cumulative + recognised);
    rows.push({
      period: period.period,
      label: period.label,
      recognised,
      cumulativeRecognised: cumulative,
      contractLiability: r2(obligation.allocatedPrice - cumulative)
    });
    previousProgress = progress;
  }

  return rows;
}

/** Even cumulative progress for a straight-line over-time obligation. */
export function straightLinePeriods(
  count: number,
  labelFor: (index: number) => string
): RevenuePeriod[] {
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error('The number of periods must be a positive whole number.');
  }
  return Array.from({ length: count }, (_, i) => ({
    period: i + 1,
    label: labelFor(i + 1),
    cumulativeProgressPercent: clampPercent(((i + 1) / count) * 100)
  }));
}

/**
 * The progress curve an obligation actually follows (IFRS 15.38 and 45).
 *
 * An obligation satisfied over time earns revenue across the periods it is
 * performed in; one satisfied at a point in time earns nothing until the
 * customer obtains control, and then everything at once. Feeding a point-in-
 * time obligation a straight-line curve would recognise revenue before
 * control transfers, which is precisely the error IFRS 15 exists to stop.
 */
export function buildSchedulePeriods(
  obligation: AllocatedObligation,
  periodCount: number,
  labelFor: (index: number) => string
): RevenuePeriod[] {
  if (obligation.satisfactionMethod === 'AT_POINT') {
    if (!Number.isInteger(periodCount) || periodCount <= 0) {
      throw new Error('The number of periods must be a positive whole number.');
    }
    return Array.from({ length: periodCount }, (_, i) => ({
      period: i + 1,
      label: labelFor(i + 1),
      cumulativeProgressPercent: i === periodCount - 1 ? 100 : 0
    }));
  }
  return straightLinePeriods(periodCount, labelFor);
}

/** Calendar month labels such as "Jan 26", starting at a YYYY-MM month. */
export function monthLabels(startMonth: string, count: number): string[] {
  const match = /^(\d{4})-(\d{2})$/.exec(startMonth);
  if (!match) throw new Error('A start month must look like YYYY-MM.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new Error('A start month must be between 01 and 12.');

  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return Array.from({ length: count }, (_, i) => {
    const absolute = (year * 12 + (month - 1)) + i;
    return `${names[absolute % 12]} ${String(Math.floor(absolute / 12)).slice(-2)}`;
  });
}

/** The consideration still sitting in the contract liability at the end of a schedule. */
export function contractLiabilityBalance(schedule: RevenueScheduleRow[]): number {
  if (schedule.length === 0) return 0;
  return schedule[schedule.length - 1].contractLiability;
}

export interface RevenueReleaseJournal {
  reference: string;
  date: string;
  description: string;
  sourceType: 'REVENUE';
  lines: Array<{ accountCode: string; debit: number; credit: number }>;
}

/**
 * The posting that turns an earned slice of a schedule into reported revenue:
 * the contract liability is debited down and revenue credited.
 *
 * Returns null for a zero slice, because an empty journal would pass every
 * balance check while recording nothing — the sort of entry that later makes
 * a trial balance look right for the wrong reason.
 */
export function buildRevenueReleaseJournal(input: {
  reference: string;
  date: string;
  contractRef: string;
  customer: string;
  obligationDescription: string;
  row: RevenueScheduleRow;
  liabilityAccount: string;
  revenueAccount: string;
}): RevenueReleaseJournal | null {
  if (input.row.recognised <= 0) return null;

  return {
    reference: input.reference,
    date: input.date,
    description:
      `IFRS 15 revenue recognised — ${input.obligationDescription} for ${input.customer} ` +
      `(${input.contractRef}), period ${input.row.period}`,
    sourceType: 'REVENUE',
    lines: [
      { accountCode: input.liabilityAccount, debit: input.row.recognised, credit: 0 },
      { accountCode: input.revenueAccount, debit: 0, credit: input.row.recognised }
    ]
  };
}
