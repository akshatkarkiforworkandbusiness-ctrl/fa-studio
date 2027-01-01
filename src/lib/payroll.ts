/**
 * Payroll — the recurring job this app had not modelled.
 *
 * Every other surface here records a transaction that already happened.
 * Payroll is the one that has to be *computed* first, and it is the one job
 * where three figures that students and new accountants routinely blur into
 * each other have to be kept apart:
 *
 *   gross — what the employee earns
 *   net   — gross less what is withheld on their behalf
 *   cost  — gross plus what the employer pays on top of it
 *
 * An employee on $60,000 does not cost $60,000 and does not take $60,000
 * home. The gap between those three numbers is the whole subject, so it is
 * computed here as one pure function rather than assembled in a form — the
 * preview the student reads and the journal the ledger receives then have
 * no opportunity to disagree.
 *
 * Which rules apply is explicit configuration, not a module default: every
 * computation carries a PayrollJurisdiction (country, tax year, employee
 * profile) and resolves it against versioned rule tables keyed by all
 * three. A jurisdiction with no table is refused — payroll will not guess
 * a rate — and no rate ever carries across tax years, because every table
 * is keyed by its own.
 *
 * The one table configured is US federal rules for tax year 2025, single
 * filer — labelled on the worksheet as the "US 2025 training scenario" it
 * is, rather than presented as universal payroll practice:
 *
 *   Social Security  6.2% employee + 6.2% employer, wages up to $176,100
 *   Medicare         1.45% employee + 1.45% employer, no cap
 *   Addl. Medicare   0.9% employee only, on wages above $200,000
 *   Income tax       progressive, on annualised pay less pre-tax pension
 *                    and less the standard deduction
 *
 * Two details are worth more than the tables, because both are things
 * people get wrong:
 *
 *   1. The Social Security cap and the Additional Medicare threshold are
 *      *annual*, so a period's withholding depends on what has already been
 *      paid this year. An employee who crosses $176,100 in November stops
 *      accruing Social Security in November — not in January. That is why
 *      `computePayroll` takes year-to-date wages instead of computing each
 *      period in isolation.
 *
 *   2. A pre-tax pension contribution reduces income tax but NOT Social
 *      Security or Medicare. FICA is charged on gross wages before the
 *      deferral. Getting this backwards overstates the employee's relief
 *      and understates the employer's cost.
 *
 * Rounding: every figure is rounded to cents as it is struck, and net pay is
 * derived from the rounded components rather than rounded at the end, so a
 * payslip always adds up to the penny instead of to within a penny.
 */
import { ACCT } from './account-codes';
import { r2 } from './period-end';

/** Journal source type for a payroll posting. */
export const PAYROLL_SOURCE = 'PAYROLL';

/**
 * Which ruleset a payroll runs under — carried on the input so it is
 * explicit at every call site, never read from a module-level default.
 */
export interface PayrollJurisdiction {
  /** Tax authority, e.g. 'US'. */
  country: string;
  /** Effective tax year of the rule table. */
  taxYear: number;
  /** Employee tax profile the bracket table is written for. */
  profile: string;
}

/** One versioned rule table: who it is for, when it applies, what it says. */
export interface PayrollRuleset {
  jurisdiction: PayrollJurisdiction;
  /** Shown on every worksheet this ruleset computes. */
  label: string;
  /** Dates the table is effective between, inclusive (ISO). */
  effectiveFrom: string;
  effectiveTo: string;
  socialSecurityRate: number;
  socialSecurityWageBase: number;
  medicareRate: number;
  additionalMedicareRate: number;
  additionalMedicareThreshold: number;
  standardDeduction: number;
  federalBrackets: Array<{ upTo: number; rate: number }>;
}

/**
 * Tax year 2025, single filer — the "US 2025 training scenario".
 *
 * Brackets are the Rev. Proc. 2024-40 schedule. The standard deduction is
 * the $15,750 figure set for 2025 by the One Big Beautiful Bill Act in July
 * 2025, which superseded the $15,000 the same revenue procedure had
 * originally set — the two appear side by side in published tables, and
 * picking the wrong one moves every withholding below it.
 */
export const PAYROLL_RULES: PayrollRuleset = {
  jurisdiction: { country: 'US', taxYear: 2025, profile: 'single' },
  label: 'US 2025 training scenario',
  effectiveFrom: '2025-01-01',
  effectiveTo: '2025-12-31',
  socialSecurityRate: 0.062,
  socialSecurityWageBase: 176_100,
  medicareRate: 0.0145,
  additionalMedicareRate: 0.009,
  additionalMedicareThreshold: 200_000,
  standardDeduction: 15_750,
  /** Upper bound of each band, ascending; the last is uncapped. */
  federalBrackets: [
    { upTo: 11_925, rate: 0.1 },
    { upTo: 48_475, rate: 0.12 },
    { upTo: 103_350, rate: 0.22 },
    { upTo: 197_300, rate: 0.24 },
    { upTo: 250_525, rate: 0.32 },
    { upTo: 626_350, rate: 0.35 },
    { upTo: Number.POSITIVE_INFINITY, rate: 0.37 }
  ]
};

const rulesetKey = (j: PayrollJurisdiction): string =>
  `${j.country}-${j.taxYear}-${j.profile}`;

/**
 * The versioned tables, keyed by jurisdiction, tax year and profile.
 * Changing any part of the key names a different table — which is why a
 * rate can never leak across a tax year: the year is part of the lookup.
 */
const RULESETS: Record<string, PayrollRuleset> = {
  [rulesetKey(PAYROLL_RULES.jurisdiction)]: PAYROLL_RULES
};

/**
 * Add a table — the seam that lets the tests run a second jurisdiction
 * without the product claiming to support one it does not.
 */
export function registerPayrollRuleset(rules: PayrollRuleset): void {
  RULESETS[rulesetKey(rules.jurisdiction)] = rules;
}

/**
 * The table for a jurisdiction, or a refusal.
 *
 * Refusing rather than falling back is the point: a company configured
 * outside the tables must fail loudly here, with the configured keys
 * named, instead of computing plausible-but-wrong withholding.
 */
export function resolvePayrollRules(jurisdiction: PayrollJurisdiction): PayrollRuleset {
  const rules = RULESETS[rulesetKey(jurisdiction)];
  if (!rules) {
    const configured = Object.keys(RULESETS).join(', ');
    throw new Error(
      `No payroll ruleset for ${jurisdiction.country} ${jurisdiction.taxYear} ` +
        `(${jurisdiction.profile}). Configured: ${configured}. ` +
        'Payroll will not guess a rate table.'
    );
  }
  return rules;
}

export interface PayrollEmployee {
  id: string;
  name: string;
  role: string;
  /** Annual salary in USD. */
  annualSalary: number;
  /** The employee's own pension contribution, as a percentage of gross. */
  pensionPct: number;
  /** The employer's matching contribution, as a percentage of gross. */
  employerPensionPct: number;
}

export interface PayrollInput {
  employees: PayrollEmployee[];
  /** The ruleset to compute under — explicit, and refused if unconfigured. */
  jurisdiction: PayrollJurisdiction;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  /** Pay periods in a year: 12 monthly, 24 semimonthly, 26 biweekly. */
  periodsPerYear: number;
  /**
   * Gross wages already posted this tax year, by employee id. Drives the
   * Social Security cap and the Additional Medicare threshold.
   */
  ytd: Record<string, number>;
}

export interface PayrollLine {
  employeeId: string;
  name: string;
  role: string;
  grossPay: number;
  /** The employee's own contribution, withheld from gross. */
  pensionEmployee: number;
  /** Gross less the pre-tax pension deferral — the base income tax runs on. */
  taxablePay: number;
  incomeTax: number;
  socialSecurity: number;
  medicare: number;
  additionalMedicare: number;
  netPay: number;
  /** The employer's matching pension contribution. */
  pensionEmployer: number;
  /** The employer's half of Social Security — the same cap, the same rate. */
  employerSocialSecurity: number;
  employerMedicare: number;
  /** What this employee costs the business, not what they are paid. */
  employerCost: number;
}

export interface PayrollTotals {
  grossPay: number;
  pensionEmployee: number;
  taxablePay: number;
  incomeTax: number;
  socialSecurity: number;
  medicare: number;
  additionalMedicare: number;
  netPay: number;
  pensionEmployer: number;
  employerSocialSecurity: number;
  employerMedicare: number;
  employerCost: number;
  /** Cash that leaves the business once everything is settled. */
  totalCashOut: number;
}

export interface PayrollComputation {
  periodStart: string;
  periodEnd: string;
  payDate: string;
  periodsPerYear: number;
  lines: PayrollLine[];
  totals: PayrollTotals;
}

/**
 * Federal income tax on an annualised taxable figure.
 *
 * Bands are applied progressively — only the slice inside each band is
 * taxed at that band's rate — which is what the official rate schedules
 * mean by "plus X% of the amount over Y".
 */
export function federalIncomeTax(annualTaxable: number, rules: PayrollRuleset): number {
  let tax = 0;
  let lower = 0;
  for (const band of rules.federalBrackets) {
    if (annualTaxable <= lower) break;
    tax += (Math.min(annualTaxable, band.upTo) - lower) * band.rate;
    lower = band.upTo;
  }
  return r2(tax);
}

function computeLine(
  employee: PayrollEmployee,
  periodsPerYear: number,
  priorYtd: number,
  rules: PayrollRuleset
): PayrollLine {
  const { socialSecurityRate, socialSecurityWageBase, medicareRate } = rules;
  const { additionalMedicareRate, additionalMedicareThreshold } = rules;

  const grossPay = r2(employee.annualSalary / periodsPerYear);
  const pensionEmployee = r2((grossPay * employee.pensionPct) / 100);
  const pensionEmployer = r2((grossPay * employee.employerPensionPct) / 100);

  // Year to date before and after this period. Charging the capped
  // difference rather than capping each period independently is what makes
  // the Social Security wage base behave correctly across a year: once the
  // cumulative figure passes the base, the difference stops growing.
  const ytdBefore = priorYtd;
  const ytdAfter = priorYtd + grossPay;

  const socialSecurity = r2(
    socialSecurityRate * (Math.min(ytdAfter, socialSecurityWageBase) - Math.min(ytdBefore, socialSecurityWageBase))
  );
  const employerSocialSecurity = r2(
    socialSecurityRate * (Math.min(ytdAfter, socialSecurityWageBase) - Math.min(ytdBefore, socialSecurityWageBase))
  );
  const medicare = r2(grossPay * medicareRate);
  const employerMedicare = r2(grossPay * medicareRate);
  const additionalMedicare = r2(
    additionalMedicareRate * Math.max(0, ytdAfter - additionalMedicareThreshold) -
      additionalMedicareRate * Math.max(0, ytdBefore - additionalMedicareThreshold)
  );

  // Annualise, take the pre-tax deferral and the standard deduction off,
  // tax what is left, then divide back down to one period.
  const annualGross = grossPay * periodsPerYear;
  const annualDeferral = pensionEmployee * periodsPerYear;
  const annualTaxable = Math.max(0, annualGross - annualDeferral - rules.standardDeduction);
  const incomeTax = r2(federalIncomeTax(annualTaxable, rules) / periodsPerYear);

  // Net pay is derived from the rounded components, never rounded from an
  // unrounded one — otherwise a payslip can be a cent out from the ledger.
  const netPay = r2(
    grossPay - incomeTax - socialSecurity - medicare - additionalMedicare - pensionEmployee
  );

  return {
    employeeId: employee.id,
    name: employee.name,
    role: employee.role,
    grossPay,
    pensionEmployee,
    taxablePay: r2(grossPay - pensionEmployee),
    incomeTax,
    socialSecurity,
    medicare,
    additionalMedicare,
    netPay,
    pensionEmployer,
    employerSocialSecurity,
    employerMedicare,
    employerCost: r2(grossPay + employerSocialSecurity + employerMedicare + pensionEmployer)
  };
}

/**
 * Total a set of payslip lines.
 *
 * Shared by `computePayroll` and by the API route when it rebuilds a run it
 * has just loaded from the database — the payment and remittance entries are
 * struck from the stored lines, so a payroll cannot settle for a different
 * figure from the one it posted.
 */
export function summarise(lines: PayrollLine[]): PayrollTotals {
  const sum = (pick: (line: PayrollLine) => number) => r2(lines.reduce((s, l) => s + pick(l), 0));

  const totals: PayrollTotals = {
    grossPay: sum(l => l.grossPay),
    pensionEmployee: sum(l => l.pensionEmployee),
    taxablePay: sum(l => l.taxablePay),
    incomeTax: sum(l => l.incomeTax),
    socialSecurity: sum(l => l.socialSecurity),
    medicare: sum(l => l.medicare),
    additionalMedicare: sum(l => l.additionalMedicare),
    netPay: sum(l => l.netPay),
    pensionEmployer: sum(l => l.pensionEmployer),
    employerSocialSecurity: sum(l => l.employerSocialSecurity),
    employerMedicare: sum(l => l.employerMedicare),
    employerCost: sum(l => l.employerCost),
    totalCashOut: 0
  };

  // Everything the business eventually parts with: net pay to the staff,
  // the withheld tax and pension contributions on their behalf, and the
  // employer's own contributions. Equals `employerCost` — which is the
  // point of showing the two side by side.
  totals.totalCashOut = r2(
    totals.netPay +
      totals.incomeTax +
      totals.socialSecurity +
      totals.medicare +
      totals.additionalMedicare +
      totals.pensionEmployee +
      totals.employerSocialSecurity +
      totals.employerMedicare +
      totals.pensionEmployer
  );

  return totals;
}

/**
 * Run the whole payroll for one period.
 *
 * The server calls this with the employees it loaded from the database, so
 * the figures that reach the ledger are the ones this function produced —
 * a client that posts its own totals never has the chance to disagree with
 * them.
 */
export function computePayroll(input: PayrollInput): PayrollComputation {
  const rules = resolvePayrollRules(input.jurisdiction);
  const lines = input.employees.map(emp =>
    computeLine(emp, input.periodsPerYear, input.ytd[emp.id] ?? 0, rules)
  );

  return {
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    payDate: input.payDate,
    periodsPerYear: input.periodsPerYear,
    lines,
    totals: summarise(lines)
  };
}

/** One line of a payroll journal. */
export interface PayrollJournalLine {
  accountCode: string;
  debit: number;
  credit: number;
}

/** Drop zero-value lines rather than posting a journal full of nothing. */
const nonzero = (lines: PayrollJournalLine[]): PayrollJournalLine[] =>
  lines.filter(l => l.debit !== 0 || l.credit !== 0);

const dr = (accountCode: string, amount: number): PayrollJournalLine => ({
  accountCode,
  debit: amount,
  credit: 0
});

const cr = (accountCode: string, amount: number): PayrollJournalLine => ({
  accountCode,
  debit: 0,
  credit: amount
});

/**
 * Recognise the payroll: the expense to the period it was earned in, and a
 * liability for everything withheld or not yet paid.
 *
 * The expense side is gross pay plus the employer's contributions — that is
 * what the period costs — while the liability side splits into what the
 * employee actually receives and what is being held for someone else. The
 * two totals agree because net pay is gross less every withholding.
 */
export function buildPayrollJournal(run: PayrollComputation): PayrollJournalLine[] {
  const t = run.totals;
  return nonzero([
    dr(ACCT.SALARIES, t.grossPay),
    dr(ACCT.PAYROLL_TAX_EXPENSE, r2(t.employerSocialSecurity + t.employerMedicare)),
    dr(ACCT.PENSION_EXPENSE, t.pensionEmployer),
    cr(ACCT.FEDERAL_TAX_PAYABLE, t.incomeTax),
    cr(ACCT.SOCIAL_SECURITY_PAYABLE, r2(t.socialSecurity + t.employerSocialSecurity)),
    cr(
      ACCT.MEDICARE_PAYABLE,
      r2(t.medicare + t.additionalMedicare + t.employerMedicare)
    ),
    cr(ACCT.PENSION_PAYABLE, r2(t.pensionEmployee + t.pensionEmployer)),
    cr(ACCT.SALARIES_PAYABLE, t.netPay)
  ]);
}

/**
 * Settle net pay into the employees' hands.
 *
 * Only the salaries payable moves: the tax and pension withheld are still
 * owed to the IRS and to the pension provider until they are remitted, so
 * paying the staff does not clear them.
 */
export function buildPayrollPayment(run: PayrollComputation): PayrollJournalLine[] {
  return nonzero([
    dr(ACCT.SALARIES_PAYABLE, run.totals.netPay),
    cr(ACCT.CASH, run.totals.netPay)
  ]);
}

/**
 * Remit what was withheld, plus the employer's matching contributions.
 *
 * After this and the payment, every payroll liability this run created is
 * nil — which is the invariant the tests assert, because a payroll that
 * leaves a payable behind has quietly lost money.
 */
export function buildPayrollRemittance(run: PayrollComputation): PayrollJournalLine[] {
  const t = run.totals;
  const total = r2(
    t.incomeTax +
      t.socialSecurity +
      t.employerSocialSecurity +
      t.medicare +
      t.additionalMedicare +
      t.employerMedicare +
      t.pensionEmployee +
      t.pensionEmployer
  );
  return nonzero([
    dr(ACCT.FEDERAL_TAX_PAYABLE, t.incomeTax),
    dr(ACCT.SOCIAL_SECURITY_PAYABLE, r2(t.socialSecurity + t.employerSocialSecurity)),
    dr(ACCT.MEDICARE_PAYABLE, r2(t.medicare + t.additionalMedicare + t.employerMedicare)),
    dr(ACCT.PENSION_PAYABLE, r2(t.pensionEmployee + t.pensionEmployer)),
    cr(ACCT.CASH, total)
  ]);
}

/**
 * Every account a payroll posting touches, for the route to assert against
 * the company's chart before anything is written. Missing one would create
 * a journal whose lines `computeGeneralLedger` later drops, leaving a
 * balanced-looking entry that does not balance.
 */
export const PAYROLL_ACCOUNTS: readonly string[] = [
  ACCT.CASH,
  ACCT.SALARIES,
  ACCT.PAYROLL_TAX_EXPENSE,
  ACCT.PENSION_EXPENSE,
  ACCT.FEDERAL_TAX_PAYABLE,
  ACCT.SOCIAL_SECURITY_PAYABLE,
  ACCT.MEDICARE_PAYABLE,
  ACCT.PENSION_PAYABLE,
  ACCT.SALARIES_PAYABLE
];

export interface PayrollRunFacts {
  paidDate?: string | null;
  remittedDate?: string | null;
}

/**
 * Where a run has got to.
 *
 * Two independent settlements rather than one status column, because paying
 * the staff and remitting the withholding happen on different days and a
 * single enum would have to invent an order for them.
 */
export type PayrollStatus = 'POSTED' | 'PART_SETTLED' | 'SETTLED';

export function payrollStatus(run: PayrollRunFacts): PayrollStatus {
  const paid = Boolean(run.paidDate);
  const remitted = Boolean(run.remittedDate);
  if (paid && remitted) return 'SETTLED';
  if (paid || remitted) return 'PART_SETTLED';
  return 'POSTED';
}

export const PAYROLL_STATUS_LABELS: Record<PayrollStatus, string> = {
  POSTED: 'Posted',
  PART_SETTLED: 'Part settled',
  SETTLED: 'Settled'
};

// --- Records as either path reads them back ------------------------------

export interface EmployeeRecord {
  id: string;
  name: string;
  role: string;
  annualSalary: number;
  pensionPct: number;
  employerPensionPct: number;
  position?: number;
}

export interface PayrollRunRecord {
  id: string;
  number: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  periodsPerYear: number;
  paidDate?: string | null;
  remittedDate?: string | null;
  journalRef?: string | null;
  lines: PayrollLine[];
}

/**
 * The slice of a run `yearToDate` needs.
 *
 * Structural rather than tied to `PayrollRunRecord`, because the API route
 * passes Prisma rows whose money fields are `Decimal` and has to coerce them
 * first — the client passes numbers straight through.
 */
export interface YtdSource {
  periodEnd: string;
  lines: Array<{ employeeId: string; grossPay: number }>;
}

/**
 * Gross wages already posted this tax year, by employee.
 *
 * Shared by the preview the student reads and the run the server posts, so
 * the two cannot compute different Social Security for the same period.
 * Runs from a previous tax year are excluded: the wage base resets every
 * January whether or not anyone remembers to say so.
 */
export function yearToDate(runs: YtdSource[], fiscalYearEnd: string): Record<string, number> {
  const year = fiscalYearEnd.slice(0, 4);
  const ytd: Record<string, number> = {};
  for (const run of runs) {
    if (run.periodEnd.slice(0, 4) !== year) continue;
    for (const line of run.lines) {
      ytd[line.employeeId] = (ytd[line.employeeId] ?? 0) + line.grossPay;
    }
  }
  return ytd;
}
