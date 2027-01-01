import type { AccountDef } from './accounting-engine';
import type { PayrollJurisdiction } from './payroll';

export interface ScenarioSeed {
  slug: string;
  name: string;
  industry: 'Retail' | 'SaaS' | 'Manufacturing';
  currency: string;
  fiscalYearEnd: string;
  /**
   * The payroll ruleset this company runs under (F-13) — part of the
   * scenario's configuration, written onto the company at registration
   * and resolved against the versioned rule tables at every computation.
   */
  payroll: PayrollJurisdiction;
  description: string;
  accounts: AccountDef[];
  invoices: Array<{
    type: 'INVOICE' | 'BILL';
    number: string;
    counterparty: string;
    issueDate: string;
    dueDate: string;
    netAmount: number;
    taxRate: number;
    taxAmount: number;
    totalAmount: number;
    accountCode: string;
    status: 'OPEN' | 'PAID';
  }>;
  bankTransactions: Array<{
    date: string;
    description: string;
    reference: string;
    amount: number;
    status: 'UNMATCHED' | 'RECONCILED';
  }>;
  fixedAssets: Array<{
    assetTag: string;
    name: string;
    assetClass: string;
    costAccount: string;
    accumAccount: string;
    purchaseDate: string;
    cost: number;
    residualValue: number;
    usefulLifeYrs: number;
    method: 'STRAIGHT_LINE' | 'REDUCING_BALANCE';
    ratePercent: number;
    accumulatedDep: number;
  }>;
  // The opening stock: the layers standing behind the opening debit in the
  // inventory control account. Without them the balance sheet reports
  // $14,200 (Meridian) or $64,000 (Atlas) of stock while the card starts
  // empty — FIFO and AVCO can neither value nor issue what the ledger says
  // is on the shelf, and every later receipt widens the gap, because the
  // GL carries the opening figure and the card never does.
  movements: Array<{
    position: number;
    date: string;
    type: 'RECEIPT';
    reference: string;
    quantity: number;
    unitCost: number;
  }>;
  // A batch of supplier documents to process before close, carrying the
  // problems that make the job a job: one from next period, one with no
  // sign-off, and one purchase keyed twice under two invoice numbers.
  // Nothing marks which is which — it has to be read off the date against
  // the year end, the approval, and the batch itself.
  reviewDocuments: Array<{
    reference: string;
    counterparty: string;
    documentDate: string;
    stockCode: string;
    amount: number;
    accountCode: string;
    requiresApproval?: boolean;
    approved?: boolean;
  }>;
  // The supplier's month-end statement and our own day book for the same
  // supplier, presented side by side. Two independent records of one
  // month: the reconciliation is the work of making them agree, so both
  // lists are seeded rather than one being derived from the other.
  supplierStatement: {
    supplier: string;
    reference: string;
    statementDate: string;
    lines: Array<{
      // STATEMENT = their printout, LEDGER = our day book.
      side: 'STATEMENT' | 'LEDGER';
      date: string;
      reference: string;
      debit: number;
      credit: number;
    }>;
    // Offered as possible explanations of the gap. Some are genuine
    // differences, some are already agreed by both sides, and some belong
    // to next period — which is the judgement being tested.
    candidates: Array<{
      date: string;
      reference: string;
      description: string;
      amount: number;
    }>;
  };
}

/**
 * Overlay the chart's structure — statement roles and contra
 * relationships (F-14) — onto stored accounts.
 *
 * The scenario is the source of truth for what a chart *is*; the
 * database stores each company's own chart values and openings. Rows
 * seeded before these fields existed pick them up here, on every read,
 * so there is no backfill to run and no version skew between a row and
 * the chart it came from.
 */
export function applyChartStructure<T extends { code: string }>(
  slug: string | undefined,
  accounts: T[]
): Array<T & Pick<AccountDef, 'role' | 'accumOf'>> {
  const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug);
  const byCode = new Map((seed?.accounts ?? []).map(a => [a.code, a]));
  return accounts.map(a => {
    const def = byCode.get(a.code);
    return { ...a, role: def?.role, accumOf: def?.accumOf };
  });
}

export const MULTI_COMPANY_SCENARIOS: ScenarioSeed[] = [
  {
    slug: 'meridian-retail',
    payroll: { country: 'US', taxYear: 2025, profile: 'single' },
    name: 'Meridian Retail Ltd',
    industry: 'Retail',
    currency: 'USD',
    fiscalYearEnd: '2025-12-31',
    description: 'Omnichannel consumer retail business. Practice 20% sales tax invoicing, bank feed AR/AP matching, IFRS 15 revenue recognition and IAS 16 vehicle depreciation.',
    accounts: [
      { code: '1100', name: 'Delivery Vehicles - Cost', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 40000, openingCr: 0 },
      { code: '1110', name: 'Accum. Depr - Vehicles', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 8000, accumOf: '1100' },
      { code: '1120', name: 'Store Fixtures & POS - Cost', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 25000, openingCr: 0 },
      { code: '1130', name: 'Accum. Depr - Fixtures', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 5000, accumOf: '1120' },
      { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 23530, openingCr: 0, role: 'CASH' },
      { code: '1210', name: 'Trade Receivables', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 18400, openingCr: 0 },
      { code: '1220', name: 'Inventory', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 14200, openingCr: 0, role: 'INVENTORY_CONTROL' },
      { code: '1230', name: 'Prepayments', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '1290', name: 'Allowance for Doubtful Debts', category: 'Asset', subtype: 'CA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '1900', name: 'Suspense Account', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '2100', name: 'Trade Payables', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 14600 },
      { code: '2140', name: 'Federal Income Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2150', name: 'Social Security Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2160', name: 'Medicare Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2170', name: 'Pension Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2180', name: 'Salaries & Wages Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2110', name: 'Sales Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 2400 },
      { code: '2130', name: 'Accruals', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 1200 },
      { code: '2200', name: 'Provisions (Warranty)', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2300', name: 'Bank Loan (6% Long-Term)', category: 'Liability', subtype: 'NCL', normalSide: 'Cr', openingDr: 0, openingCr: 30000 },
      { code: '2400', name: 'Income Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '3000', name: 'Ordinary Share Capital', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 50000, role: 'SHARE_CAPITAL' },
      { code: '3100', name: 'Retained Earnings b/f', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 18230, role: 'RETAINED_EARNINGS' },
      { code: '3200', name: 'Revaluation Surplus (OCI)', category: 'Equity', subtype: 'REVAL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '4000', name: 'Retail Sales Revenue', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 84500 },
      { code: '4100', name: 'Investment Income', category: 'Income', subtype: 'INV_INC', normalSide: 'Cr', openingDr: 0, openingCr: 500 },
      { code: '4900', name: 'Gain/(Loss) on Disposal of Assets', category: 'Income', subtype: 'OTHER', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '5000', name: 'Cost of Sales', category: 'Expense', subtype: 'COS', normalSide: 'Dr', openingDr: 62000, openingCr: 0 },
      { code: '5100', name: 'Salaries & Wages', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 24000, openingCr: 0 },
      { code: '5110', name: 'Employer Payroll Taxes', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5120', name: 'Employer Pension', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5200', name: 'Insurance Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 2400, openingCr: 0 },
      { code: '5300', name: 'Utilities & Store Ops', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 3100, openingCr: 0 },
      { code: '5400', name: 'Depreciation Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5500', name: 'Bank Charges & Bad Debts', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5800', name: 'Impairment & Write-Down Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5600', name: 'Income Tax Expense', category: 'Expense', subtype: 'TAX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5700', name: 'Finance Costs', category: 'Expense', subtype: 'FIN', normalSide: 'Dr', openingDr: 1800, openingCr: 0 }
    ],
    invoices: [
      { type: 'INVOICE', number: 'INV-2025-401', counterparty: 'Horizon Retail Partners', issueDate: '2025-12-15', dueDate: '2026-01-14', netAmount: 6000, taxRate: 20, taxAmount: 1200, totalAmount: 7200, accountCode: '4000', status: 'OPEN' },
      { type: 'BILL', number: 'BILL-882', counterparty: 'Summit Wholesale Supply', issueDate: '2025-12-18', dueDate: '2026-01-17', netAmount: 4500, taxRate: 0, taxAmount: 0, totalAmount: 4500, accountCode: '5000', status: 'OPEN' }
    ],
    bankTransactions: [
      { date: '2025-12-28', description: 'Wire Receipt — Horizon Retail Partners', reference: 'INV-2025-401', amount: 7200, status: 'UNMATCHED' },
      { date: '2025-12-29', description: 'ACH Payment — Summit Wholesale Supply', reference: 'BILL-882', amount: -4500, status: 'UNMATCHED' },
      { date: '2025-12-30', description: 'Monthly Merchant Bank Fee', reference: 'BANK-FEE-DEC', amount: -145, status: 'UNMATCHED' },
      { date: '2025-12-31', description: 'Standing Order — Commercial Insurance', reference: 'SO-INS-DEC', amount: -480, status: 'UNMATCHED' }
    ],
    fixedAssets: [
      { assetTag: 'FA-VEH-01', name: 'Electric Delivery Van #1', assetClass: 'Vehicles', costAccount: '1100', accumAccount: '1110', purchaseDate: '2024-01-01', cost: 40000, residualValue: 0, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 8000 },
      { assetTag: 'FA-POS-02', name: 'Store POS & Shelving Suite', assetClass: 'Fixtures', costAccount: '1120', accumAccount: '1130', purchaseDate: '2024-01-01', cost: 25000, residualValue: 0, usefulLifeYrs: 5, method: 'REDUCING_BALANCE', ratePercent: 20, accumulatedDep: 5000 }
    ],
    // 1,420 units at $10.00 — the $14,200 opening debit in account 1220,
    // carried onto the card so the subledger and the control account start
    // in agreement instead of $14,200 apart.
    movements: [
      { position: 0, date: '2025-01-01', type: 'RECEIPT', reference: 'OPENING', quantity: 1420, unitCost: 10 }
    ],
    reviewDocuments: [
      { reference: 'HW-4401', counterparty: 'Harbourline Wholesale Ltd', documentDate: '2025-12-03', stockCode: 'SKU-118', amount: 1200, accountCode: '5000' },
      { reference: 'HW-4402', counterparty: 'Harbourline Wholesale Ltd', documentDate: '2025-12-11', stockCode: 'SKU-204', amount: 640, accountCode: '5000' },
      // Raised on 4 January: this period's stock, next period's invoice.
      { reference: 'HW-4403', counterparty: 'Harbourline Wholesale Ltd', documentDate: '2026-01-04', stockCode: 'SKU-118', amount: 880, accountCode: '5000' },
      // Over the approval threshold and never signed off.
      { reference: 'HW-4404', counterparty: 'Harbourline Wholesale Ltd', documentDate: '2025-12-18', stockCode: 'SKU-330', amount: 5400, accountCode: '5000', requiresApproval: true, approved: false },
      // The same delivery keyed twice under two invoice numbers.
      { reference: 'HW-4405', counterparty: 'Harbourline Wholesale Ltd', documentDate: '2025-12-22', stockCode: 'SKU-900', amount: 2100, accountCode: '5000' },
      { reference: 'HW-4406', counterparty: 'Harbourline Wholesale Ltd', documentDate: '2025-12-22', stockCode: 'SKU-900', amount: 2100, accountCode: '5000' }
    ],
    supplierStatement: {
      supplier: 'Harbourline Wholesale Ltd',
      reference: 'STM-0001',
      statementDate: '2025-12-31',
      lines: [
        { side: 'STATEMENT', date: '2025-12-02', reference: 'INV-100', debit: 10000, credit: 0 },
        { side: 'STATEMENT', date: '2025-12-12', reference: 'INV-101', debit: 600, credit: 0 },
        { side: 'STATEMENT', date: '2025-12-18', reference: 'CN-12', debit: 0, credit: 200 },
        { side: 'STATEMENT', date: '2025-12-20', reference: 'CP-55', debit: 0, credit: 350 },
        { side: 'LEDGER', date: '2025-12-02', reference: 'INV-100', debit: 10000, credit: 0 },
        { side: 'LEDGER', date: '2025-12-05', reference: 'INV-200', debit: 700, credit: 0 },
        { side: 'LEDGER', date: '2025-12-20', reference: 'PAY-9', debit: 0, credit: 350 }
      ],
      candidates: [
        { date: '2025-12-12', reference: 'INV-101', description: 'Invoice INV-101 dated 12 Dec for $600', amount: 600 },
        { date: '2025-12-18', reference: 'CN-12', description: 'Credit note CN-12 dated 18 Dec for $200', amount: 200 },
        { date: '2025-12-20', reference: 'CP-55', description: 'Payment of $350 made 20 Dec — supplier says it has not been credited', amount: 350 },
        { date: '2025-12-31', reference: 'INV-998', description: 'Invoice INV-998 dated 31 Dec for $450 — supplier says it is still outstanding', amount: 450 },
        { date: '2025-12-05', reference: 'INV-200', description: 'Invoice INV-200 dated 05 Dec for $700', amount: 700 }
      ]
    }
  },
  {
    slug: 'cloudpulse-saas',
    payroll: { country: 'US', taxYear: 2025, profile: 'single' },
    name: 'CloudPulse SaaS Inc.',
    industry: 'SaaS',
    currency: 'USD',
    fiscalYearEnd: '2025-12-31',
    description: 'B2B subscription software company. Practice IFRS 15 deferred revenue recognition, IAS 38 software development capitalisation & amortisation, and recurring SaaS billing.',
    accounts: [
      { code: '1100', name: 'Server Hardware - Cost', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 60000, openingCr: 0 },
      { code: '1110', name: 'Accum. Depr - Servers', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 15000, accumOf: '1100' },
      { code: '1120', name: 'Capitalised Software (IAS 38) - Cost', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 90000, openingCr: 0 },
      { code: '1130', name: 'Accum. Amort - Software', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 18000, accumOf: '1120' },
      { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 74500, openingCr: 0, role: 'CASH' },
      { code: '1210', name: 'Trade Receivables', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 28000, openingCr: 0 },
      { code: '1220', name: 'Inventory', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0, role: 'INVENTORY_CONTROL' },
      { code: '1230', name: 'Prepaid Cloud Credits', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 4500, openingCr: 0 },
      { code: '1290', name: 'Allowance for Doubtful Debts', category: 'Asset', subtype: 'CA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '1900', name: 'Suspense Account', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '2100', name: 'Trade Payables', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 11000 },
      { code: '2140', name: 'Federal Income Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2150', name: 'Social Security Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2160', name: 'Medicare Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2170', name: 'Pension Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2180', name: 'Salaries & Wages Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2110', name: 'Sales Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2120', name: 'Deferred Subscription Revenue (IFRS 15)', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 36000 },
      { code: '2130', name: 'Accruals', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2300', name: 'Venture Debt (5% Facility)', category: 'Liability', subtype: 'NCL', normalSide: 'Cr', openingDr: 0, openingCr: 40000 },
      { code: '2400', name: 'Income Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '3000', name: 'Ordinary Share Capital', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 100000, role: 'SHARE_CAPITAL' },
      { code: '3100', name: 'Retained Earnings b/f', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 24000, role: 'RETAINED_EARNINGS' },
      { code: '3200', name: 'Revaluation Surplus (OCI)', category: 'Equity', subtype: 'REVAL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '4000', name: 'Subscription Revenue', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 151500 },
      { code: '4100', name: 'Treasury Interest Income', category: 'Income', subtype: 'INV_INC', normalSide: 'Cr', openingDr: 0, openingCr: 1500 },
      { code: '4900', name: 'Gain/(Loss) on Disposal of Assets', category: 'Income', subtype: 'OTHER', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '5000', name: 'Cloud Hosting & Support COS', category: 'Expense', subtype: 'COS', normalSide: 'Dr', openingDr: 31000, openingCr: 0 },
      { code: '5100', name: 'Engineering & GTM Salaries', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 88000, openingCr: 0 },
      { code: '5110', name: 'Employer Payroll Taxes', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5120', name: 'Employer Pension', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5300', name: 'R&D Research Expense (IAS 38)', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 19000, openingCr: 0 },
      { code: '5400', name: 'Depreciation & Amortisation', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5500', name: 'Payment Gateway & Bank Fees', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5800', name: 'Impairment & Write-Down Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5600', name: 'Income Tax Expense', category: 'Expense', subtype: 'TAX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5700', name: 'Finance Costs', category: 'Expense', subtype: 'FIN', normalSide: 'Dr', openingDr: 2000, openingCr: 0 }
    ],
    invoices: [
      { type: 'INVOICE', number: 'SUB-2025-901', counterparty: 'Northstar FinTech Corp', issueDate: '2025-12-10', dueDate: '2026-01-09', netAmount: 12000, taxRate: 0, taxAmount: 0, totalAmount: 12000, accountCode: '4000', status: 'OPEN' },
      { type: 'BILL', number: 'AWS-DEC-25', counterparty: 'CloudScale Infrastructure', issueDate: '2025-12-20', dueDate: '2026-01-19', netAmount: 3800, taxRate: 0, taxAmount: 0, totalAmount: 3800, accountCode: '5000', status: 'OPEN' }
    ],
    bankTransactions: [
      { date: '2025-12-27', description: 'Stripe Payout — Northstar FinTech Corp', reference: 'SUB-2025-901', amount: 12000, status: 'UNMATCHED' },
      { date: '2025-12-29', description: 'Direct Debit — CloudScale Infrastructure', reference: 'AWS-DEC-25', amount: -3800, status: 'UNMATCHED' },
      { date: '2025-12-31', description: 'Treasury Money Market Interest', reference: 'INT-DEC-25', amount: 320, status: 'UNMATCHED' }
    ],
    fixedAssets: [
      { assetTag: 'SAAS-SRV-01', name: 'GPU Compute Cluster', assetClass: 'Hardware', costAccount: '1100', accumAccount: '1110', purchaseDate: '2024-01-01', cost: 60000, residualValue: 0, usefulLifeYrs: 4, method: 'STRAIGHT_LINE', ratePercent: 25, accumulatedDep: 15000 },
      { assetTag: 'SAAS-INT-02', name: 'Core Analytics Engine v2 (IAS 38)', assetClass: 'Intangibles', costAccount: '1120', accumAccount: '1130', purchaseDate: '2024-01-01', cost: 90000, residualValue: 0, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 18000 }
    ],
    // A subscription business holds no stock: account 1220 opens at nil,
    // so the card does too. Here the empty state is the honest answer.
    movements: [],
    reviewDocuments: [
      { reference: 'CH-7781', counterparty: 'Cloudline Hosting Inc.', documentDate: '2025-12-01', stockCode: 'SRV-COMPUTE', amount: 4800, accountCode: '5000' },
      { reference: 'CH-7790', counterparty: 'Cloudline Hosting Inc.', documentDate: '2025-12-09', stockCode: 'SRV-STORAGE', amount: 1250, accountCode: '5000' },
      // Billed in January for a service period that has not started.
      { reference: 'CH-7799', counterparty: 'Cloudline Hosting Inc.', documentDate: '2026-01-02', stockCode: 'SRV-COMPUTE', amount: 4800, accountCode: '5000' },
      // Renewal above the approval threshold, still waiting on sign-off.
      { reference: 'CH-7804', counterparty: 'Cloudline Hosting Inc.', documentDate: '2025-12-16', stockCode: 'SRV-LICENSE', amount: 9600, accountCode: '5000', requiresApproval: true, approved: false },
      // One licence charged twice on the same day.
      { reference: 'CH-7811', counterparty: 'Cloudline Hosting Inc.', documentDate: '2025-12-22', stockCode: 'SRV-ANALYTICS', amount: 3400, accountCode: '5000' },
      { reference: 'CH-7812', counterparty: 'Cloudline Hosting Inc.', documentDate: '2025-12-22', stockCode: 'SRV-ANALYTICS', amount: 3400, accountCode: '5000' }
    ],
    supplierStatement: {
      supplier: 'Cloudline Hosting Inc.',
      reference: 'STM-0002',
      statementDate: '2025-12-31',
      lines: [
        { side: 'STATEMENT', date: '2025-12-01', reference: 'INV-7781', debit: 4800, credit: 0 },
        { side: 'STATEMENT', date: '2025-12-09', reference: 'INV-7790', debit: 1250, credit: 0 },
        { side: 'STATEMENT', date: '2025-12-15', reference: 'CM-31', debit: 0, credit: 400 },
        { side: 'STATEMENT', date: '2025-12-22', reference: 'RCT-14', debit: 0, credit: 900 },
        { side: 'LEDGER', date: '2025-12-01', reference: 'INV-7781', debit: 4800, credit: 0 },
        { side: 'LEDGER', date: '2025-12-11', reference: 'INV-7802', debit: 620, credit: 0 },
        { side: 'LEDGER', date: '2025-12-22', reference: 'PAY-44', debit: 0, credit: 900 }
      ],
      candidates: [
        { date: '2025-12-09', reference: 'INV-7790', description: 'Invoice INV-7790 dated 09 Dec for $1,250', amount: 1250 },
        { date: '2025-12-15', reference: 'CM-31', description: 'Credit memo CM-31 dated 15 Dec for $400', amount: 400 },
        { date: '2025-12-22', reference: 'RCT-14', description: 'Receipt of $900 on 22 Dec — supplier says it is unallocated', amount: 900 },
        { date: '2025-12-31', reference: 'INV-7815', description: 'Invoice INV-7815 dated 31 Dec for $970 — supplier says it is still outstanding', amount: 970 },
        { date: '2025-12-11', reference: 'INV-7802', description: 'Invoice INV-7802 dated 11 Dec for $620', amount: 620 }
      ]
    }
  },
  {
    slug: 'atlas-manufacturing',
    payroll: { country: 'US', taxYear: 2025, profile: 'single' },
    name: 'Atlas Precision Manufacturing Co.',
    industry: 'Manufacturing',
    currency: 'USD',
    fiscalYearEnd: '2025-12-31',
    description: 'Industrial precision components manufacturer. Practice heavy IAS 16 plant depreciation, raw materials & WIP inventory, IAS 37 warranty provisions, and industrial receivables.',
    accounts: [
      { code: '1100', name: 'Factory Machinery - Cost', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 180000, openingCr: 0 },
      // Opening accum. depreciation at 1 Jan 2025 is DERIVED from the purchase
      // date rather than asserted (see fixedAssets below for the working):
      //   Machinery 64,800 · Building 20,000
      { code: '1110', name: 'Accum. Depr - Machinery', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 64800, accumOf: '1100' },
      { code: '1120', name: 'Factory Building - Cost', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 220000, openingCr: 0 },
      { code: '1130', name: 'Accum. Depr - Building', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 20000, accumOf: '1120' },
      { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 41200, openingCr: 0, role: 'CASH' },
      { code: '1210', name: 'Trade Receivables', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 52800, openingCr: 0 },
      { code: '1220', name: 'Inventory (Raw Materials & WIP)', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 64000, openingCr: 0, role: 'INVENTORY_CONTROL' },
      { code: '1290', name: 'Allowance for Doubtful Debts', category: 'Asset', subtype: 'CA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '1900', name: 'Suspense Account', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '2100', name: 'Trade Payables', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 48000 },
      { code: '2140', name: 'Federal Income Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2150', name: 'Social Security Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2160', name: 'Medicare Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2170', name: 'Pension Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2180', name: 'Salaries & Wages Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2110', name: 'Sales Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2130', name: 'Accruals', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '2200', name: 'Warranty Provisions (IAS 37)', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 12000 },
      { code: '2300', name: 'Industrial Term Loan (7%)', category: 'Liability', subtype: 'NCL', normalSide: 'Cr', openingDr: 0, openingCr: 100000 },
      { code: '2400', name: 'Income Tax Payable', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '3000', name: 'Ordinary Share Capital', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 250000, role: 'SHARE_CAPITAL' },
      // The corrected opening depreciation above moves the credit side by
      // +26,800 (machinery +28,800, building -2,000). Prior-year depreciation
      // that was never recognised reduces opening equity, so it is absorbed
      // here: 71,000 - 26,800 = 44,200. Opening trial balance still totals
      // 842,000 on each side.
      { code: '3100', name: 'Retained Earnings b/f', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 44200, role: 'RETAINED_EARNINGS' },
      { code: '3200', name: 'Revaluation Surplus (OCI)', category: 'Equity', subtype: 'REVAL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '4000', name: 'Industrial Sales Revenue', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 301000 },
      { code: '4100', name: 'Investment Income', category: 'Income', subtype: 'INV_INC', normalSide: 'Cr', openingDr: 0, openingCr: 2000 },
      { code: '4900', name: 'Gain/(Loss) on Disposal of Assets', category: 'Income', subtype: 'OTHER', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
      { code: '5000', name: 'Cost of Goods Manufactured', category: 'Expense', subtype: 'COS', normalSide: 'Dr', openingDr: 195000, openingCr: 0 },
      { code: '5100', name: 'Factory & Admin Salaries', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 68000, openingCr: 0 },
      { code: '5110', name: 'Employer Payroll Taxes', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5120', name: 'Employer Pension', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5300', name: 'Factory Power & Utilities', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 14000, openingCr: 0 },
      { code: '5400', name: 'Depreciation Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5500', name: 'Warranty & Bank Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5800', name: 'Impairment & Write-Down Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5600', name: 'Income Tax Expense', category: 'Expense', subtype: 'TAX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
      { code: '5700', name: 'Finance Costs', category: 'Expense', subtype: 'FIN', normalSide: 'Dr', openingDr: 7000, openingCr: 0 }
    ],
    invoices: [
      { type: 'INVOICE', number: 'MFG-2025-312', counterparty: 'Apex Automotive Systems', issueDate: '2025-12-12', dueDate: '2026-01-11', netAmount: 22000, taxRate: 10, taxAmount: 2200, totalAmount: 24200, accountCode: '4000', status: 'OPEN' },
      { type: 'BILL', number: 'STL-5501', counterparty: 'Vanguard Alloy Metals', issueDate: '2025-12-19', dueDate: '2026-01-18', netAmount: 14800, taxRate: 0, taxAmount: 0, totalAmount: 14800, accountCode: '5000', status: 'OPEN' }
    ],
    bankTransactions: [
      { date: '2025-12-28', description: 'SWIFT Transfer — Apex Automotive Systems', reference: 'MFG-2025-312', amount: 24200, status: 'UNMATCHED' },
      { date: '2025-12-30', description: 'Wire Out — Vanguard Alloy Metals', reference: 'STL-5501', amount: -14800, status: 'UNMATCHED' },
      { date: '2025-12-31', description: 'Factory Grid Utility Direct Debit', reference: 'UTIL-DEC-25', amount: -2150, status: 'UNMATCHED' }
    ],
    // Opening accumulated depreciation is DERIVED from the purchase date, so
    // the register and the opening trial balance cannot drift apart:
    //
    //   CNC (20% reducing balance, bought 2023-01-01, 2 years to 1 Jan 2025)
    //     2023: 20% x 180,000            = 36,000  -> accum 36,000
    //     2024: 20% x (180,000 - 36,000) = 28,800  -> accum 64,800
    //
    //   Building (straight line, bought 2021-01-01, 4 years to 1 Jan 2025)
    //     (220,000 - 20,000) / 40 = 5,000 per year x 4 = 20,000
    fixedAssets: [
      { assetTag: 'MFG-CNC-01', name: '5-Axis CNC Milling Line', assetClass: 'Machinery', costAccount: '1100', accumAccount: '1110', purchaseDate: '2023-01-01', cost: 180000, residualValue: 10000, usefulLifeYrs: 10, method: 'REDUCING_BALANCE', ratePercent: 20, accumulatedDep: 64800 },
      { assetTag: 'MFG-BLD-02', name: 'Assembly Plant Building', assetClass: 'Buildings', costAccount: '1120', accumAccount: '1130', purchaseDate: '2021-01-01', cost: 220000, residualValue: 20000, usefulLifeYrs: 40, method: 'STRAIGHT_LINE', ratePercent: 2.5, accumulatedDep: 20000 }
    ],
    // 3,200 units at $20.00 — the $64,000 opening debit in account 1220
    // (raw materials and WIP), valued from the first day rather than
    // sitting in the ledger where no formula can reach it.
    movements: [
      { position: 0, date: '2025-01-01', type: 'RECEIPT', reference: 'OPENING', quantity: 3200, unitCost: 20 }
    ],
    reviewDocuments: [
      { reference: 'NS-4402', counterparty: 'Northfield Steel Co', documentDate: '2025-12-03', stockCode: 'STL-PLATE-6', amount: 15200, accountCode: '1220' },
      { reference: 'NS-4418', counterparty: 'Northfield Steel Co', documentDate: '2025-12-14', stockCode: 'STL-BAR-12', amount: 2300, accountCode: '1220' },
      // Goods received in December, invoiced in January.
      { reference: 'NS-4425', counterparty: 'Northfield Steel Co', documentDate: '2026-01-06', stockCode: 'STL-PLATE-6', amount: 7400, accountCode: '1220' },
      // Capital tooling above the approval threshold with no sign-off.
      { reference: 'NS-4429', counterparty: 'Northfield Steel Co', documentDate: '2025-12-19', stockCode: 'TLS-CARBIDE', amount: 12800, accountCode: '1220', requiresApproval: true, approved: false },
      // One consignment invoiced twice, ten minutes apart.
      { reference: 'NS-4433', counterparty: 'Northfield Steel Co', documentDate: '2025-12-27', stockCode: 'STL-BAR-12', amount: 6150, accountCode: '1220' },
      { reference: 'NS-4434', counterparty: 'Northfield Steel Co', documentDate: '2025-12-27', stockCode: 'STL-BAR-12', amount: 6150, accountCode: '1220' }
    ],
    supplierStatement: {
      supplier: 'Northfield Steel Co',
      reference: 'STM-0003',
      statementDate: '2025-12-31',
      lines: [
        { side: 'STATEMENT', date: '2025-12-03', reference: 'NS-4402', debit: 15200, credit: 0 },
        { side: 'STATEMENT', date: '2025-12-14', reference: 'NS-4418', debit: 2300, credit: 0 },
        { side: 'STATEMENT', date: '2025-12-19', reference: 'CN-88', debit: 0, credit: 1150 },
        { side: 'STATEMENT', date: '2025-12-27', reference: 'BACS-9', debit: 0, credit: 5000 },
        { side: 'LEDGER', date: '2025-12-03', reference: 'NS-4402', debit: 15200, credit: 0 },
        { side: 'LEDGER', date: '2025-12-08', reference: 'GRN-2210', debit: 1800, credit: 0 },
        { side: 'LEDGER', date: '2025-12-27', reference: 'PAY-118', debit: 0, credit: 5000 }
      ],
      candidates: [
        { date: '2025-12-14', reference: 'NS-4418', description: 'Invoice NS-4418 dated 14 Dec for $2,300', amount: 2300 },
        { date: '2025-12-19', reference: 'CN-88', description: 'Credit note CN-88 dated 19 Dec for $1,150', amount: 1150 },
        { date: '2025-12-27', reference: 'BACS-9', description: 'BACS payment of $5,000 on 27 Dec — supplier says it is unmatched', amount: 5000 },
        { date: '2025-12-31', reference: 'NS-4431', description: 'Invoice NS-4431 dated 31 Dec for $1,450 — supplier says it is still outstanding', amount: 1450 },
        { date: '2025-12-08', reference: 'GRN-2210', description: 'Goods received note GRN-2210 dated 08 Dec for $1,800', amount: 1800 }
      ]
    }
  }
];
