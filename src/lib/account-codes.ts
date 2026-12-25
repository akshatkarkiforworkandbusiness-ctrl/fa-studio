/**
 * Central registry of the control-account codes shared by all three
 * company scenarios (Retail / SaaS / Manufacturing).
 *
 * Every scenario's chart of accounts uses the same code for these roles, so
 * the posting logic must reference them through this module rather than
 * scattering bare string literals across routes and components.
 *
 * If you add a scenario with different codes, extend ScenarioSeed with an
 * explicit mapping instead of editing call sites.
 */
export const ACCT = {
  /** Cash at Bank — the contra side of every bank-feed posting. */
  CASH: '1200',
  /** Trade Receivables — debit side of a sales invoice. */
  RECEIVABLES: '1210',
  /** Inventory — used as the quick-ratio deduction. */
  INVENTORY: '1220',
  /** Trade Payables — credit side of a supplier bill. */
  PAYABLES: '2100',
  /** Sales Tax Payable — output tax owed on sales (not a VAT clearing account). */
  SALES_TAX: '2110',
  /** Ordinary Share Capital. */
  SHARE_CAPITAL: '3000',
  /** Retained Earnings b/f — the opening balance for closing RE. */
  RETAINED_EARNINGS: '3100',
  /** Investment / interest income (IFRS 18 "Investing" category). */
  INVESTMENT_INCOME: '4100',
  /** Depreciation & amortisation expense. */
  DEPRECIATION_EXPENSE: '5400',
  /** Income tax expense (IFRS 18 income tax category). */
  INCOME_TAX_EXPENSE: '5600',
  /** Default expense code for uncoded bank debits. */
  BANK_CHARGES: '5500',
  /** Default income code for uncoded bank credits. */
  DEFAULT_INCOME: '4100',
  /** Contra current asset carrying the IFRS 9 expected-credit-loss allowance. */
  RECEIVABLES_ALLOWANCE: '1290',
  /** Holds a difference until the error that caused it is found and cleared. */
  SUSPENSE: '1900',
  /** Equity reserve accumulated in other comprehensive income (IAS 16.39). */
  REVALUATION_SURPLUS: '3200',
  /** Gain or loss on disposal of a non-current asset (IAS 16.68). */
  DISPOSAL_GAIN_LOSS: '4900',
  /** What goods cost when they leave stores — IAS 2 issues land here. */
  COST_OF_SALES: '5000',
  /** Bad-debt charge against the allowance, and IAS 2 inventory write-downs. */
  IMPAIRMENT_EXPENSE: '5800',

  // --- Payroll ---------------------------------------------------------
  // Gross pay is not net pay and neither is the employer's cost, so payroll
  // needs its own expense and liability accounts rather than borrowing
  // Salaries and Accruals: the withholdings are owed to the IRS and to the
  // pension provider, and a single "accruals" bucket cannot be reconciled to
  // either of them when they are actually remitted.

  /** Gross pay earned by the employees in the period. */
  SALARIES: '5100',
  /** The employer's own share of Social Security and Medicare. */
  PAYROLL_TAX_EXPENSE: '5110',
  /** The employer's matching pension contribution. */
  PENSION_EXPENSE: '5120',
  /** Federal income tax withheld from employees, owed to the IRS. */
  FEDERAL_TAX_PAYABLE: '2140',
  /** Social Security withheld from both sides, owed to the IRS. */
  SOCIAL_SECURITY_PAYABLE: '2150',
  /** Medicare withheld from both sides, owed to the IRS. */
  MEDICARE_PAYABLE: '2160',
  /** Employee and employer pension contributions, owed to the provider. */
  PENSION_PAYABLE: '2170',
  /** Net pay, owed to the employees until the run settles it. */
  SALARIES_PAYABLE: '2180'
} as const;

export type AccountCode = (typeof ACCT)[keyof typeof ACCT];

/**
 * Codes that must exist in a company's chart of accounts before any
 * automatic posting can succeed. Checked server-side so a malformed or
 * partially-provisioned scenario fails loudly instead of silently dropping
 * journal lines.
 */
export const REQUIRED_CONTROL_CODES: readonly string[] = [
  ACCT.CASH,
  ACCT.RECEIVABLES,
  ACCT.PAYABLES,
  ACCT.SALES_TAX,
  ACCT.SHARE_CAPITAL,
  ACCT.RETAINED_EARNINGS,
  ACCT.DEPRECIATION_EXPENSE
];
