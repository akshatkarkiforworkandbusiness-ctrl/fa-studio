import {
  computeGeneralLedger,
  type AccountDef,
  type FinancialStatements,
  type JournalEntryRecord,
  type BankFeedItem
} from './accounting-engine';

/**
 * What has to be true in the live books for a step to count as done.
 *
 * Steps are judged on outcomes, never on their position in the list. The old
 * evaluator matched `step.order` to a hard-coded condition, so step 4 meant
 * "some manual journal exists" no matter what the step actually asked for —
 * posting an unrelated journal ticked an accrual off. Each step now declares
 * the state it wants, and the evaluator checks exactly that.
 *
 * `ACCOUNT_BALANCE` is the concrete form: "account 2120 equals 2,650" is a
 * claim about the ledger that is either true or false.
 */
export type MissionOutcome =
  /** Every line on the bank feed has been matched, explained and posted. */
  | { kind: 'BANK_ALL_RECONCILED' }
  /** At least one live journal carries one of these source types. */
  | { kind: 'JOURNAL_POSTED'; sourceTypes: string[] }
  /**
   * The named account's balance in its natural direction equals `equals`.
   * The tolerance only absorbs floating-point dust, not a wrong posting.
   */
  | { kind: 'ACCOUNT_BALANCE'; accountCode: string; equals: number; tolerance?: number }
  /** The register has been depreciated for the year. */
  | { kind: 'ASSETS_DEPRECIATED' }
  /**
   * Debits equal credits and Assets = Liabilities + Equity. With
   * `requirePostings` the check stays false until something has actually been
   * posted — a trial balance was in agreement before any work was done, and
   * verifying it is only meaningful afterwards.
   */
  | { kind: 'STATEMENT_BALANCED'; requirePostings?: boolean }
  /** The intern has opened and signed off the statements. */
  | { kind: 'STATEMENTS_REVIEWED' }
  /**
   * A live journal posts to one of these accounts, optionally only on that
   * side. Topic tracks use this instead of a fixed balance: the amount
   * depends on the company's own opening figures, but "you credited the
   * allowance account" holds in every scenario.
   */
  | { kind: 'JOURNAL_TO_ACCOUNT'; accountCodes: string[]; direction?: 'Dr' | 'Cr' }
  /** Every nested outcome holds. Lets one step demand two things at once. */
  | { kind: 'ALL_OF'; outcomes: MissionOutcome[] };

export interface MissionStep {
  id: string;
  order: number;
  title: string;
  workplaceTask: string;
  accaChapter: string;
  ifrsRef: string;
  targetTab:
    | 'dashboard'
    | 'bank-feed'
    | 'invoices'
    | 'assets'
    | 'period-end'
    | 'revenue'
    | 'intangibles'
    | 'ledger'
    | 'statements'
    | 'controls'
    | 'study'
    | 'exam';
  actionLabel: string;
  modelAnswer: string;
  examConnection: string;
  /** The condition checked against the live books. Required — no positional fallback. */
  outcome: MissionOutcome;
  backOnTrackJournal?: {
    reference: string;
    date: string;
    description: string;
    lines: Array<{ accountCode: string; debit: number; credit: number }>;
  };
}

export interface CompanyInternshipMission {
  slug: string;
  roleTitle: string;
  managerName: string;
  managerTitle: string;
  emailSubject: string;
  emailDate: string;
  briefingParagraphs: string[];
  competencies: string[];
  steps: MissionStep[];
}

export interface LiveCompanySnapshot {
  slug: string;
  /** The chart of accounts, needed to turn journals into account balances. */
  accounts: AccountDef[];
  journals: JournalEntryRecord[];
  bankTransactions: BankFeedItem[];
  invoices: Array<{ status: string }>;
  fixedAssets: Array<{ lastDepYear?: number | null }>;
  statements: FinancialStatements;
  statementsReviewed: boolean;
}

export const INTERNSHIP_MISSIONS: Record<string, CompanyInternshipMission> = {
  'meridian-retail': {
    slug: 'meridian-retail',
    roleTitle: 'Junior Financial Accountant (Month-End Close Intern)',
    managerName: 'Elena Vance, FCCA',
    managerTitle: 'Financial Controller, Meridian Retail Ltd',
    emailSubject: 'Action Required: Year-End Close Pack — 31 Dec 2025 (Meridian Retail)',
    emailDate: '31 Dec 2025 · 09:05 AM',
    briefingParagraphs: [
      'Welcome to the Finance Team! Our external auditors arrive next week, and I need you to run the December year-end close for Meridian Retail Ltd.',
      'Please clear the bank feed, verify our year-end invoicing, run 2025 IAS 16 depreciation on our delivery fleet and store fixtures, post the December utilities accrual ($1,450), confirm the Trial Balance agrees, and review our draft IFRS 18 Statement of Profit or Loss.'
    ],
    competencies: [
      'Bank Feed Reconciliation (Ch. 13)',
      'Sales Tax & IFRS 15 Invoicing (Ch. 4 & 15)',
      'IAS 16 Fixed Asset Depreciation (Ch. 6)',
      'Accruals & Adjusting Journals (Ch. 9)',
      'Trial Balance & IFRS 18 Reporting (Ch. 14 & 15)'
    ],
    steps: [
      {
        id: 'ret-1',
        order: 1,
        outcome: { kind: 'BANK_ALL_RECONCILED' },
        title: 'Reconcile All Bank Feed Transactions',
        workplaceTask: 'Match incoming customer wires and supplier payments in the Bank Feed, and code the monthly merchant fee and insurance standing order.',
        accaChapter: 'Ch. 13 Bank Reconciliations',
        ifrsRef: 'Cash & Control Accounts',
        targetTab: 'bank-feed',
        actionLabel: 'Open Bank Feed',
        modelAnswer: 'Match INV-2025-401 (+$7,200 → Dr Bank / Cr Receivables) and BILL-882 (−$4,500 → Dr Payables / Cr Bank). Code BANK-FEE-DEC (−$145 → Dr 5500 Bank Charges) and SO-INS-DEC (−$480 → Dr 5200 Insurance).',
        examConnection: 'ACCA FA Section A frequently tests which bank statement items adjust the Cash Book (bank charges, standing orders, direct credits) vs. timing differences on the reconciliation statement.'
      },
      {
        id: 'ret-2',
        order: 2,
        outcome: { kind: 'ACCOUNT_BALANCE', accountCode: '2110', equals: 3400 },
        title: 'Issue Year-End Credit Sales Invoice with 20% Sales Tax',
        workplaceTask: 'Record a final 30 Dec credit sale of $5,000 net to a retail partner in Invoices & Bills with 20% sales tax, so $1,000 of output tax lands in Sales Tax Payable (2110) and that account closes at $3,400.',
        accaChapter: 'Ch. 4 Sales Tax & Ch. 15 Revenue',
        ifrsRef: 'IFRS 15',
        targetTab: 'invoices',
        actionLabel: 'Go to Invoices & Bills',
        modelAnswer: 'Dr Trade Receivables (1210) $6,000; Cr Retail Sales Revenue (4000) $5,000; Cr Sales Tax Payable (2110) $1,000. Sales Tax Payable then stands at $3,400 ($2,400 b/f + $1,000).',
        examConnection: 'Under IFRS 15, revenue is ALWAYS recorded net of sales tax. Mixing up gross vs. net sales tax is one of the top traps in 2-mark OTQs.'
      },
      {
        id: 'ret-3',
        order: 3,
        outcome: { kind: 'ASSETS_DEPRECIATED' },
        title: 'Run 2025 Annual Depreciation on Fixed Assets',
        workplaceTask: 'Open the Fixed Asset Register and post 2025 depreciation for at least one asset (Electric Delivery Van at 20% SL = $8,000, or Store POS at 20% RB = $4,000).',
        accaChapter: 'Ch. 6 Non-Current Assets',
        ifrsRef: 'IAS 16',
        targetTab: 'assets',
        actionLabel: 'Open Fixed Assets',
        modelAnswer: 'Delivery Van (SL): Dr Depreciation Expense (5400) $8,000 / Cr Accum. Depr - Vehicles (1110) $8,000. Store POS (RB): 20% × carrying amount, i.e. 20% × ($25,000 cost − $5,000 accumulated depreciation) = 20% × $20,000 = $4,000.',
        examConnection: 'Remember: Straight-Line uses (Cost − Residual) / Life, while Reducing Balance applies the % to Carrying Amount (NBV) and ignores residual value in the annual formula.'
      },
      {
        id: 'ret-4',
        order: 4,
        outcome: { kind: 'ACCOUNT_BALANCE', accountCode: '2130', equals: 2650 },
        title: 'Post December Utilities Accrual ($1,450)',
        workplaceTask: 'Post a manual adjusting journal for unbilled December store electricity of $1,450 (Dr 5300 Utilities / Cr 2120 Accruals). Accruals (2120) then stand at $2,650 ($1,200 b/f + $1,450).',
        accaChapter: 'Ch. 9 Accruals & Prepayments',
        ifrsRef: 'Conceptual Framework (Accruals)',
        targetTab: 'ledger',
        actionLabel: 'Post Adjusting Journal',
        modelAnswer: 'Dr Utilities & Store Ops (5300) $1,450 / Cr Accruals (2120) $1,450.',
        examConnection: 'Accruals increase both Expenses (reducing Net Profit) and Current Liabilities on the Statement of Financial Position.'
      ,
        backOnTrackJournal: {
          reference: 'ADJ-ACC-DEC',
          date: '2025-12-31',
          description: 'Year-end accrued December electricity bill',
          lines: [
            { accountCode: '5300', debit: 1450, credit: 0 },
            { accountCode: '2130', debit: 0, credit: 1450 }
          ]
        }
      },
      {
        id: 'ret-5',
        order: 5,
        outcome: { kind: 'STATEMENT_BALANCED', requirePostings: true },
        title: 'Verify Trial Balance & Accounting Equation Agreement',
        workplaceTask: 'Confirm Total Debits equal Total Credits in the Trial Balance and Assets = Liabilities + Equity after all postings.',
        accaChapter: 'Ch. 14 Trial Balance & Errors',
        ifrsRef: 'Double-Entry Integrity',
        targetTab: 'ledger',
        actionLabel: 'Inspect Trial Balance',
        modelAnswer: 'Total Assets strictly equals Total Equity + Total Liabilities with $0 variance.',
        examConnection: 'A balanced Trial Balance proves arithmetical equality of debits and credits, though remember it will not catch errors of omission, commission, principle, compensating or original entry.'
      },
      {
        id: 'ret-6',
        order: 6,
        outcome: { kind: 'STATEMENTS_REVIEWED' },
        title: 'Review Draft IFRS 18 Financial Statements & Sign Off',
        workplaceTask: 'Inspect the live Statement of Profit or Loss (toggling IAS 1 vs. IFRS 18 Operating/Investing/Financing subtotals) and Statement of Financial Position.',
        accaChapter: 'Ch. 15 & 18 Statements & Ratios',
        ifrsRef: 'IFRS 18 / IAS 1',
        targetTab: 'statements',
        actionLabel: 'Review Financial Statements',
        modelAnswer: 'Verify Gross Margin, Operating Profit (mandatory IFRS 18 subtotal), and Current Ratio before signing off the close pack.',
        examConnection: 'ACCA FA Section B Multi-Task Questions require preparing an adjusted Statement of Profit or Loss and Statement of Financial Position from a Trial Balance.'
      }
    ]
  },
  'cloudpulse-saas': {
    slug: 'cloudpulse-saas',
    roleTitle: 'SaaS Revenue & Reporting Intern',
    managerName: 'Marcus Chen, CPA',
    managerTitle: 'VP of Finance, CloudPulse SaaS Inc.',
    emailSubject: 'Q4 SaaS Close: Deferred Revenue Release & IAS 38 Amortisation',
    emailDate: '31 Dec 2025 · 09:30 AM',
    briefingParagraphs: [
      'Hi! Ahead of our Series B board pack, please complete the year-end close for CloudPulse SaaS Inc.',
      'Clear the Stripe payout and AWS direct debit in the Bank Feed, run 2025 amortisation on our capitalised IAS 38 analytics software, release $3,000 of earned Deferred Subscription Revenue (IFRS 15), and review our IFRS 18 margin profile.'
    ],
    competencies: [
      'SaaS Bank Feed & Stripe Reconciliation (Ch. 13)',
      'IFRS 15 Deferred Revenue Release (Ch. 15)',
      'IAS 38 Software Amortisation (Ch. 8)',
      'B2B Subscription Billing (Ch. 4)',
      'IFRS 18 SaaS Financial Reporting (Ch. 15 & 18)'
    ],
    steps: [
      {
        id: 'saas-1',
        order: 1,
        outcome: { kind: 'BANK_ALL_RECONCILED' },
        title: 'Reconcile Stripe Payout, AWS Bill & Treasury Interest',
        workplaceTask: 'Auto-match SUB-2025-901 (+$12,000) and AWS-DEC-25 (−$3,800) in the Bank Feed, and code Treasury Interest (+$320) to Account 4100.',
        accaChapter: 'Ch. 13 Bank Reconciliations',
        ifrsRef: 'Cash & Receivables',
        targetTab: 'bank-feed',
        actionLabel: 'Open Bank Feed',
        modelAnswer: 'Match SUB-2025-901 and AWS-DEC-25; code INT-DEC-25 (+$320) as Dr Bank (1200) / Cr Treasury Interest Income (4100).',
        examConnection: 'Interest earned on treasury cash belongs in the Investing category under IFRS 18, separate from core Operating Profit.'
      },
      {
        id: 'saas-2',
        order: 2,
        outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['INVOICE'] },
        title: 'Issue Enterprise Renewal Invoice',
        workplaceTask: 'Record a new enterprise subscription invoice in Invoices & Bills to update Accounts Receivable and Subscription Revenue.',
        accaChapter: 'Ch. 15 Revenue Recognition',
        ifrsRef: 'IFRS 15',
        targetTab: 'invoices',
        actionLabel: 'Go to Invoices & Bills',
        modelAnswer: 'Dr Trade Receivables (1210) / Cr Subscription Revenue (4000) for earned enterprise billing.',
        examConnection: 'Under IFRS 15 Step 5, ongoing SaaS access is a performance obligation satisfied over time, not at a single point in time.'
      },
      {
        id: 'saas-3',
        order: 3,
        outcome: { kind: 'ASSETS_DEPRECIATED' },
        title: 'Run 2025 Software Amortisation & Server Depreciation',
        workplaceTask: 'Post 2025 amortisation on Core Analytics Engine v2 ($18,000 SL) or GPU Compute Cluster ($15,000 SL) in the Fixed Asset Register.',
        accaChapter: 'Ch. 8 Intangible Assets',
        ifrsRef: 'IAS 38 & IAS 16',
        targetTab: 'assets',
        actionLabel: 'Open Fixed Assets',
        modelAnswer: 'Dr Depreciation & Amortisation (5400) $18,000 / Cr Accum. Amort - Software (1130) $18,000.',
        examConnection: 'IAS 38 requires all research spend ($19k in account 5300) to be expensed immediately, while capitalised development is amortised over its useful life.'
      },
      {
        id: 'saas-4',
        order: 4,
        outcome: { kind: 'ACCOUNT_BALANCE', accountCode: '2120', equals: 33000 },
        title: 'Release December Deferred Subscription Revenue ($3,000)',
        workplaceTask: 'Post an adjusting journal moving $3,000 from Deferred Subscription Revenue (2120) to Subscription Revenue (4000) for December service delivered. The contract liability then stands at $33,000 ($36,000 b/f less $3,000).',
        accaChapter: 'Ch. 9 & 15 Deferred Income',
        ifrsRef: 'IFRS 15 Contract Liability',
        targetTab: 'ledger',
        actionLabel: 'Post Adjusting Journal',
        modelAnswer: 'Dr Deferred Subscription Revenue (2120) $3,000 / Cr Subscription Revenue (4000) $3,000.',
        examConnection: 'Upfront customer cash for future service creates a Contract Liability (Deferred Income), which is released to Revenue as each month is earned.',
        backOnTrackJournal: {
          reference: 'ADJ-DEF-REV',
          date: '2025-12-31',
          description: 'IFRS 15 December deferred subscription revenue release',
          lines: [
            { accountCode: '2120', debit: 3000, credit: 0 },
            { accountCode: '4000', debit: 0, credit: 3000 }
          ]
        }
      },
      {
        id: 'saas-5',
        order: 5,
        outcome: { kind: 'STATEMENT_BALANCED', requirePostings: true },
        title: 'Verify Trial Balance Agreement',
        workplaceTask: 'Confirm the SaaS Trial Balance and Accounting Equation remain in strict balance after your adjustments.',
        accaChapter: 'Ch. 14 Trial Balance',
        ifrsRef: 'Double-Entry Integrity',
        targetTab: 'ledger',
        actionLabel: 'Inspect Trial Balance',
        modelAnswer: 'Debits = Credits and Assets = Liabilities + Equity ($0 difference).',
        examConnection: 'Always check that adjusting entries affect one Balance Sheet account and one P&L account when accruing or deferring.'
      },
      {
        id: 'saas-6',
        order: 6,
        outcome: { kind: 'STATEMENTS_REVIEWED' },
        title: 'Review IFRS 18 SaaS Statements & Margins',
        workplaceTask: 'Inspect Gross Margin, Operating Profit, and Treasury Interest under the IFRS 18 Operating / Investing / Financing view.',
        accaChapter: 'Ch. 18 Interpretation of Statements',
        ifrsRef: 'IFRS 18',
        targetTab: 'statements',
        actionLabel: 'Review Financial Statements',
        modelAnswer: 'SaaS companies exhibit high Gross Margins (>75%) compared to Retail/Manufacturing, making Operating Margin and ROCE key investor ratios.',
        examConnection: 'ACCA FA Chapter 18 tests interpreting margin differences across business models (e.g., high-margin SaaS vs. high-volume retail).'
      }
    ]
  },
  'atlas-manufacturing': {
    slug: 'atlas-manufacturing',
    roleTitle: 'Plant Accounting & Provisions Intern',
    managerName: 'Priya Nair, ACA',
    managerTitle: 'Plant Controller, Atlas Precision Manufacturing Co.',
    emailSubject: 'Year-End Factory Close: CNC Depreciation & IAS 37 Warranty Top-Up',
    emailDate: '31 Dec 2025 · 08:45 AM',
    briefingParagraphs: [
      'Good morning! We are closing FY2025 for Atlas Precision Manufacturing Co. and need all factory accounts reconciled before consolidation.',
      'Please clear the bank feed (SWIFT customer payment, alloy supplier wire, and factory power debit), run 2025 IAS 16 depreciation on our CNC line and assembly building, post a $3,500 IAS 37 warranty provision top-up, and review our Gearing and ROCE.'
    ],
    competencies: [
      'Industrial Bank & Supplier Reconciliation (Ch. 13)',
      'Heavy Plant Reducing-Balance Depreciation (Ch. 6)',
      'IAS 37 Warranty Provision Recognition (Ch. 11)',
      'Industrial AR/AP Tax Billing (Ch. 4)',
      'Capital Structure, Gearing & ROCE Analysis (Ch. 12 & 18)'
    ],
    steps: [
      {
        id: 'mfg-1',
        order: 1,
        outcome: { kind: 'BANK_ALL_RECONCILED' },
        title: 'Reconcile Industrial Bank Feed',
        workplaceTask: 'Match MFG-2025-312 (+$24,200) and STL-5501 (−$14,800) in the Bank Feed, and code the Factory Grid Utility debit (−$2,150) to Account 5300.',
        accaChapter: 'Ch. 13 Bank Reconciliations',
        ifrsRef: 'Cash & Payables',
        targetTab: 'bank-feed',
        actionLabel: 'Open Bank Feed',
        modelAnswer: 'Match MFG-2025-312 and STL-5501; code UTIL-DEC-25 (−$2,150) as Dr Factory Power & Utilities (5300) / Cr Cash at Bank (1200).',
        examConnection: 'Reconciling supplier control accounts and bank feeds ensures Trade Payables and Cash are neither understated nor overstated at year-end.'
      },
      {
        id: 'mfg-2',
        order: 2,
        outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['INVOICE', 'BILL'] },
        title: 'Record Year-End Raw Materials Bill or Customer Invoice',
        workplaceTask: 'Create a year-end sales invoice or raw materials supplier bill in Invoices & Bills to verify automatic AR/AP posting.',
        accaChapter: 'Ch. 4 & 5 Purchases & Inventory',
        ifrsRef: 'IAS 2 & IFRS 15',
        targetTab: 'invoices',
        actionLabel: 'Go to Invoices & Bills',
        modelAnswer: 'Credit purchase posts Dr Cost of Goods Manufactured (5000) / Cr Trade Payables (2100).',
        examConnection: 'In manufacturing, direct raw materials and factory overheads form Cost of Sales (IAS 2), whereas admin salaries are operating expenses.'
      },
      {
        id: 'mfg-3',
        order: 3,
        outcome: { kind: 'ASSETS_DEPRECIATED' },
        title: 'Run 2025 Plant & Building Depreciation',
        workplaceTask: 'Run 2025 depreciation in Fixed Assets for the 5-Axis CNC Milling Line (20% RB = $23,040) or Assembly Plant Building (SL = $5,000).',
        accaChapter: 'Ch. 6 Non-Current Assets',
        ifrsRef: 'IAS 16',
        targetTab: 'assets',
        actionLabel: 'Open Fixed Assets',
        modelAnswer: 'CNC Line (20% RB): 20% × ($180,000 − $64,800) = $23,040. Building (SL): ($220,000 − $20,000) / 40 yrs = $5,000.',
        examConnection: 'Notice how the CNC Line uses Reducing Balance (higher charge in early years) while the Building uses Straight-Line over 40 years.'
      },
      {
        id: 'mfg-4',
        order: 4,
        outcome: { kind: 'ACCOUNT_BALANCE', accountCode: '2200', equals: 15500 },
        title: 'Post IAS 37 Warranty Provision Top-Up ($3,500)',
        workplaceTask: 'Quality control estimates $3,500 of additional probable warranty claims on 2025 shipments. Post Dr 5500 Warranty Expense / Cr 2200 Warranty Provisions. Warranty Provisions (2200) then stand at $15,500 ($12,000 b/f + $3,500).',
        accaChapter: 'Ch. 11 Provisions & Contingencies',
        ifrsRef: 'IAS 37',
        targetTab: 'ledger',
        actionLabel: 'Post Adjusting Journal',
        modelAnswer: 'Dr Warranty & Bank Expense (5500) $3,500 / Cr Warranty Provisions (2200) $3,500.',
        examConnection: 'IAS 37 requires recognising a provision when there is a present obligation from a past event, probable outflow (>50%), and reliable estimate.',
        backOnTrackJournal: {
          reference: 'ADJ-IAS37-WAR',
          date: '2025-12-31',
          description: 'IAS 37 year-end product warranty provision top-up',
          lines: [
            { accountCode: '5500', debit: 3500, credit: 0 },
            { accountCode: '2200', debit: 0, credit: 3500 }
          ]
        }
      },
      {
        id: 'mfg-5',
        order: 5,
        outcome: { kind: 'STATEMENT_BALANCED', requirePostings: true },
        title: 'Verify Trial Balance Agreement',
        workplaceTask: 'Confirm the Manufacturing Trial Balance and Accounting Equation balance to $0 after all adjustments.',
        accaChapter: 'Ch. 14 Trial Balance',
        ifrsRef: 'Double-Entry Integrity',
        targetTab: 'ledger',
        actionLabel: 'Inspect Trial Balance',
        modelAnswer: 'Total Debits = Total Credits; Assets = Liabilities + Equity.',
        examConnection: 'Clean Trial Balance agreement is the mandatory gate before preparing statutory financial statements.'
      },
      {
        id: 'mfg-6',
        order: 6,
        outcome: { kind: 'STATEMENTS_REVIEWED' },
        title: 'Review IFRS 18 Statements, ROCE & Gearing',
        workplaceTask: 'Inspect the Statement of Financial Position and verify how the $100,000 Industrial Term Loan impacts Gearing and Finance Costs.',
        accaChapter: 'Ch. 12 & 18 Capital Structure & Ratios',
        ifrsRef: 'IFRS 18 & IAS 1',
        targetTab: 'statements',
        actionLabel: 'Review Financial Statements',
        modelAnswer: 'Review Gearing = Non-Current Liabilities / (Equity + Non-Current Liabilities) and ROCE = Operating Profit / Capital Employed.',
        examConnection: 'ACCA FA Chapter 18 frequently compares capital-intensive manufacturers (higher gearing & NCA) with asset-light service/SaaS firms.'
      }
    ]
  }
};

/**
 * A specialisation the student can pick for their internship.
 *
 * `MONTH_END_CLOSE` is the company's own guided close: those steps quote
 * balances that only hold in that one scenario, so they are resolved from
 * `INTERNSHIP_MISSIONS` rather than from a shared track. Every other track
 * is written against accounts all three charts share (1100-1130, 1200, 1210,
 * 1290, 1900, 2100, 2110, 5300, 5400, 5500, 5800...) so a student who
 * switches workplace never inherits a step they cannot complete.
 */
export type TopicId =
  | 'MONTH_END_CLOSE'
  | 'DOUBLE_ENTRY'
  | 'CONTROLS'
  | 'NON_CURRENT_ASSETS'
  | 'REVENUE_INTANGIBLES'
  | 'REPORTING';

export interface TopicDef {
  id: TopicId;
  label: string;
  /** Where the track sits in the ACCA FA (2026-27) syllabus. */
  syllabusArea: string;
  blurb: string;
}

export const TOPICS: TopicDef[] = [
  {
    id: 'MONTH_END_CLOSE',
    label: 'Period-End Close',
    syllabusArea: 'Ch. 13-18 · Control, close & statements',
    blurb: "The company's own guided month-end close, written for your workplace."
  },
  {
    id: 'DOUBLE_ENTRY',
    label: 'Double Entry',
    syllabusArea: 'Ch. 2-6 · Source documents & ledgers',
    blurb: 'Post the source documents and prove the ledger balances.'
  },
  {
    id: 'CONTROLS',
    label: 'Control Accounts',
    syllabusArea: 'Ch. 13-15 · Control, suspense & bank rec',
    blurb: 'Reconcile the bank, park one-sided entries and clear suspense.'
  },
  {
    id: 'NON_CURRENT_ASSETS',
    label: 'Non-Current Assets',
    syllabusArea: 'Ch. 6-7 · IAS 16 property, plant & equipment',
    blurb: 'Depreciate, revalue, dispose of and impair long-lived assets.'
  },
  {
    id: 'REVENUE_INTANGIBLES',
    label: 'Revenue & Intangibles',
    syllabusArea: 'Ch. 8 & 15 · IAS 38 & IFRS 15',
    blurb: 'Recognise revenue, gate development spend and amortise.'
  },
  {
    id: 'REPORTING',
    label: 'Statements & Cash Flow',
    syllabusArea: 'Ch. 15 & 17 · IFRS 18 & IAS 7',
    blurb: 'Close the period and review the three primary statements.'
  }
];

export const TOPIC_TRACKS: Partial<Record<TopicId, MissionStep[]>> = {
  DOUBLE_ENTRY: [
    {
      id: 'de-1',
      order: 1,
      outcome: { kind: 'BANK_ALL_RECONCILED' },
      title: 'Match every line on the bank feed',
      workplaceTask:
        'Open the Bank Feed and work through each unmatched statement line. For every line, decide whether it settles a document already in the system or needs its own transaction, then post it. Nothing may be left unmatched — the cash balance is only as trustworthy as the feed behind it.',
      accaChapter: 'Ch. 13 Bank Reconciliations',
      ifrsRef: 'IAS 7',
      targetTab: 'bank-feed',
      actionLabel: 'Open Bank Feed',
      modelAnswer:
        'Each line is either matched to the invoice or bill it belongs to, or explained and posted on its own. When the last line is posted the feed holds no unmatched items and the cash account agrees to the statement.',
      examConnection:
        'A cash book and a bank statement are given, and you complete the reconciliation. The marks are for spotting which items sit on only one side — unpresented cheques and outstanding lodgements.'
    },
    {
      id: 'de-2',
      order: 2,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['INVOICE'] },
      title: 'Issue a credit sales invoice',
      workplaceTask:
        'Raise an invoice for goods or services supplied on credit. Enter the net amount, apply the sales tax rate this company uses, and confirm the total the customer will pay. A credit sale moves both revenue and the receivable — never just one of them.',
      accaChapter: 'Ch. 5 Sales & Purchases',
      ifrsRef: 'IFRS 15',
      targetTab: 'invoices',
      actionLabel: 'Open Invoices',
      modelAnswer:
        'The entry debits Trade Receivables (1210) and credits Sales Revenue (4000) for the net amount, with the tax element credited to Sales Tax Payable (2110). The invoice total is what the customer owes; only the net belongs in revenue.',
      examConnection:
        'Telling credit sales from cash sales, and trade receivables from other receivables, is a recurring Section A objective test and the usual opening task of a Section B question.'
    },
    {
      id: 'de-3',
      order: 3,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['BILL'] },
      title: 'Record a supplier purchase bill',
      workplaceTask:
        'Enter a bill from a supplier for goods or services bought on credit. Agree the net amount, tax and total to the supplier document you have been given, then post it so the cost lands in the correct period.',
      accaChapter: 'Ch. 5 Sales & Purchases',
      ifrsRef: 'IAS 1',
      targetTab: 'invoices',
      actionLabel: 'Open Bills',
      modelAnswer:
        'A credit purchase debits the expense (or inventory) and credits Trade Payables (2100) for the net amount, adding input tax where this company capitalises it. The obligation belongs to the period the goods or services were received, not to the date cash leaves.',
      examConnection:
        'Purchase transactions and the line between trade payables and accruals run through Section A and frequently open a Section B task.'
    },
    {
      id: 'de-4',
      order: 4,
      outcome: {
        kind: 'ALL_OF',
        outcomes: [
          { kind: 'JOURNAL_POSTED', sourceTypes: ['MANUAL'] },
          { kind: 'STATEMENT_BALANCED', requirePostings: true }
        ]
      },
      title: 'Post a balancing manual journal',
      workplaceTask:
        'Post a manual journal with equal debits and credits, then run the trial balance. If total debits and total credits disagree, the ledger is wrong and every statement built on it is wrong.',
      accaChapter: 'Ch. 6 Double Entry & the Trial Balance',
      ifrsRef: 'IAS 1',
      targetTab: 'ledger',
      actionLabel: 'Open Ledger',
      modelAnswer:
        'Every journal carries at least two lines whose debits equal their credits. Once posted, the trial balance agrees — which is necessary for correct statements, though not sufficient: five types of error leave a trial balance in agreement without being correct.',
      examConnection:
        'Know the five errors that leave a trial balance in agreement — omission, commission, principle, compensating and original entry. They are a standard Section A trap, and the Controls error lab names all five.',
      backOnTrackJournal: {
        reference: 'ACCR-BANK',
        date: '2025-12-31',
        description: 'Accrue December bank charges not yet invoiced',
        lines: [
          { accountCode: '5500', debit: 120, credit: 0 },
          { accountCode: '2130', debit: 0, credit: 120 }
        ]
      }
    },
    {
      id: 'de-5',
      order: 5,
      outcome: { kind: 'STATEMENTS_REVIEWED' },
      title: 'Review the resulting financial statements',
      workplaceTask:
        'Open the statement of financial position and the income statement. Confirm that assets equal liabilities plus equity, that revenue and expenses have landed in the right captions, and that nothing obvious is missing before you sign off.',
      accaChapter: 'Ch. 15 Financial Statements',
      ifrsRef: 'IFRS 18',
      targetTab: 'statements',
      actionLabel: 'Open Statements',
      modelAnswer:
        'The statements are a presentation of the ledger and nothing more. If the trial balance agreed before posting, the statement of financial position balances after it. Sign-off records that a person has looked — not that the numbers are right.',
      examConnection:
        'Format marks are given freely in Section B: know the order within the statement of financial position (non-current before current) and the IFRS 18 profit subtotal the examiner expects.'
    }
  ],

  CONTROLS: [
    {
      id: 'ctl-1',
      order: 1,
      outcome: { kind: 'BANK_ALL_RECONCILED' },
      title: 'Reconcile the bank account',
      workplaceTask:
        'Work the Bank Feed to completion. Match each statement line to the document it settles and explain the rest, so that the reconciled cash balance agrees to the bank statement without a plug.',
      accaChapter: 'Ch. 13 Bank Reconciliations',
      ifrsRef: 'IAS 7',
      targetTab: 'bank-feed',
      actionLabel: 'Open Bank Feed',
      modelAnswer:
        'Items already recorded are matched; items recorded only at the bank are explained and posted. Once nothing is unmatched, the ledger cash figure and the statement figure differ only by timing items that have genuinely not yet cleared.',
      examConnection:
        'Bank reconciliation is a guaranteed mark source. Start from the balance per the bank statement, add outstanding lodgements and deduct unpresented cheques to arrive at the balance per the cash book — the direction of each adjustment is where marks are lost.'
    },
    {
      id: 'ctl-2',
      order: 2,
      outcome: { kind: 'JOURNAL_TO_ACCOUNT', accountCodes: ['1900'] },
      title: 'Park a one-sided entry in suspense',
      workplaceTask:
        'A payment has been debited to expense with no corresponding credit, so the trial balance no longer agrees. Post a manual journal that parks the difference in the Suspense Account (1900) so the books agree again while you trace the cause.',
      accaChapter: 'Ch. 14 Suspense Accounts',
      ifrsRef: 'IAS 1',
      targetTab: 'ledger',
      actionLabel: 'Open Ledger',
      modelAnswer:
        'The difference is posted to the opposite side of suspense from the error. The trial balance agrees again, but suspense must not stay populated — a non-nil suspense balance at the end of the period is a disclosed error, not a fix.',
      examConnection:
        'Suspense is examined as a two-part answer: park it, then clear it to the correct account. Marks are awarded for the clearing entry, not for leaving the difference parked.',
      backOnTrackJournal: {
        reference: 'SUSP-PARK',
        date: '2025-12-31',
        description: 'Park unmatched utilities debit in suspense pending investigation',
        lines: [
          { accountCode: '5300', debit: 1240, credit: 0 },
          { accountCode: '1900', debit: 0, credit: 1240 }
        ]
      }
    },
    {
      id: 'ctl-3',
      order: 3,
      outcome: {
        kind: 'ALL_OF',
        outcomes: [
          { kind: 'JOURNAL_TO_ACCOUNT', accountCodes: ['1900'] },
          { kind: 'ACCOUNT_BALANCE', accountCode: '1900', equals: 0 }
        ]
      },
      title: 'Clear suspense back to nil',
      workplaceTask:
        'Having parked the difference, identify which account it truly belongs to and post the clearing entry. The Suspense Account must finish the period at zero — parked is not the same as resolved.',
      accaChapter: 'Ch. 14 Suspense Accounts',
      ifrsRef: 'IAS 1',
      targetTab: 'ledger',
      actionLabel: 'Open Ledger',
      modelAnswer:
        'Debit suspense and credit the account that should have received the original credit. Suspense returns to zero, the expense is stated correctly, and no error remains in the reporting figures.',
      examConnection:
        'A suspense account that is not cleared at the reporting date is an error the financial statements must disclose. Expect a follow-on mark asking what happens to the balance if it is left alone.',
      backOnTrackJournal: {
        reference: 'SUSP-CLEAR',
        date: '2025-12-31',
        description: 'Clear parked utilities difference to the bank account',
        lines: [
          { accountCode: '1900', debit: 1240, credit: 0 },
          { accountCode: '1200', debit: 0, credit: 1240 }
        ]
      }
    },
    {
      id: 'ctl-4',
      order: 4,
      outcome: { kind: 'JOURNAL_TO_ACCOUNT', accountCodes: ['1290'], direction: 'Cr' },
      title: 'Raise an allowance for doubtful debts',
      workplaceTask:
        'Review the receivables ledger and post an allowance against the balances you no longer expect to collect. The allowance is a contra asset — it reduces receivables without writing any customer off.',
      accaChapter: 'Ch. 15 Receivables',
      ifrsRef: 'IFRS 9',
      targetTab: 'ledger',
      actionLabel: 'Open Ledger',
      modelAnswer:
        'Debit Impairment & Write-Down Expense (5800) and credit Allowance for Doubtful Debts (1290). Receivables are presented net of the allowance, so the statement of financial position shows the amount you actually expect to collect.',
      examConnection:
        'The allowance reduces the carrying amount without touching the customer account. Writing the debt off is a separate, later entry that clears the individual receivable — confusing the two loses both marks.',
      backOnTrackJournal: {
        reference: 'ALLOW-DD',
        date: '2025-12-31',
        description: 'Allowance for doubtful debts at year end',
        lines: [
          { accountCode: '5800', debit: 300, credit: 0 },
          { accountCode: '1290', debit: 0, credit: 300 }
        ]
      }
    },
    {
      id: 'ctl-5',
      order: 5,
      outcome: { kind: 'STATEMENT_BALANCED', requirePostings: true },
      title: 'Prove the control accounts tie out',
      workplaceTask:
        'Open Controls & Suspense and run the tie-out. The receivables and payables control accounts must agree to their sub-ledgers, and the trial balance must still agree after everything you have posted.',
      accaChapter: 'Ch. 14 Control Accounts',
      ifrsRef: 'IAS 1',
      targetTab: 'controls',
      actionLabel: 'Open Controls',
      modelAnswer:
        'A control account total that disagrees with the list of individual balances means a posting bypassed the control account. The trial balance agreeing is the second gate: it proves debits equal credits, not that the analysis is right.',
      examConnection:
        'Control account questions usually hide one posting made only to the list. Add back the missing item to the control account — do not adjust every individual balance.'
    }
  ],

  NON_CURRENT_ASSETS: [
    {
      id: 'ppe-1',
      order: 1,
      outcome: { kind: 'ASSETS_DEPRECIATED' },
      title: 'Depreciate the register for the year',
      workplaceTask:
        'Open the Fixed Asset Register and run depreciation for the current year on every asset that has not already been charged. Depreciation is an allocation of cost, not a valuation — it stops the moment an asset is disposed of.',
      accaChapter: 'Ch. 6-7 Non-Current Assets',
      ifrsRef: 'IAS 16',
      targetTab: 'assets',
      actionLabel: 'Open Fixed Assets',
      modelAnswer:
        'Charge depreciation from the date of acquisition to the reporting date on the depreciable amount, using the method and residual value the asset is carried at. Accumulated depreciation rises and depreciation expense lands in profit or loss.',
      examConnection:
        'A partial-year charge is the classic trap: a machine bought mid-year is depreciated for the months actually held, not for the full twelve. Calculate the fraction before applying the rate.'
    },
    {
      id: 'ppe-2',
      order: 2,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['REVALUATION'] },
      title: 'Revalue a non-current asset',
      workplaceTask:
        'Revalue one non-current asset to its fair value. The uplift goes to revaluation surplus in equity, not to profit — an asset cannot be revalued up into income.',
      accaChapter: 'Ch. 6-7 Non-Current Assets',
      ifrsRef: 'IAS 16',
      targetTab: 'assets',
      actionLabel: 'Open Fixed Assets',
      modelAnswer:
        'Debit the asset (or its accumulated depreciation) and credit Revaluation Surplus (3200). The surplus sits in other comprehensive income and is presented within equity, so it never inflates profit for the period.',
      examConnection:
        'Revaluation gains go to OCI; revaluation losses go to profit or loss unless they reverse an earlier surplus. That asymmetry is examined directly.'
    },
    {
      id: 'ppe-3',
      order: 3,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['DISPOSAL'] },
      title: 'Dispose of an asset and compute the gain or loss',
      workplaceTask:
        'Record the disposal of a non-current asset at the proceeds received. Derecognise the cost and the accumulated depreciation, then compare the net proceeds with the carrying amount to find the gain or loss.',
      accaChapter: 'Ch. 6-7 Non-Current Assets',
      ifrsRef: 'IAS 16',
      targetTab: 'assets',
      actionLabel: 'Open Fixed Assets',
      modelAnswer:
        'Remove cost and accumulated depreciation, debit cash for the proceeds, and post the balancing figure to Gain/(Loss) on Disposal (4900). Proceeds above carrying amount give a gain; below give a loss.',
      examConnection:
        'The disposal gain or loss is the difference between proceeds and carrying amount — not between proceeds and cost. Depreciation up to the date of disposal is always brought up to date first.'
    },
    {
      id: 'ppe-4',
      order: 4,
      outcome: { kind: 'JOURNAL_TO_ACCOUNT', accountCodes: ['5800'], direction: 'Dr' },
      title: 'Write down an asset that is impaired',
      workplaceTask:
        'An asset no longer recovers its carrying amount through use or sale. Post the impairment so the asset is written down to its recoverable amount — the higher of fair value less costs of disposal and value in use.',
      accaChapter: 'Ch. 6-7 Non-Current Assets',
      ifrsRef: 'IAS 36',
      targetTab: 'ledger',
      actionLabel: 'Open Ledger',
      modelAnswer:
        'Debit Impairment & Write-Down Expense (5800) and credit the asset or its accumulated depreciation. The write-down is not reversed in profit or loss in later periods, whatever happens to fair value.',
      examConnection:
        'An impairment loss is recognised immediately in profit or loss. Unlike a revaluation, it never passes through other comprehensive income.',
      backOnTrackJournal: {
        reference: 'IMPAIR',
        date: '2025-12-31',
        description: 'Impairment write-down on a machine with no future economic benefit',
        lines: [
          { accountCode: '5800', debit: 4000, credit: 0 },
          { accountCode: '1100', debit: 0, credit: 4000 }
        ]
      }
    },
    {
      id: 'ppe-5',
      order: 5,
      outcome: { kind: 'STATEMENT_BALANCED', requirePostings: true },
      title: 'Present assets at carrying amount',
      workplaceTask:
        'Open the statement of financial position and check that each non-current asset is shown as cost less accumulated depreciation less any impairment. Then confirm the statement still balances after your asset postings.',
      accaChapter: 'Ch. 15 Financial Statements',
      ifrsRef: 'IFRS 18',
      targetTab: 'statements',
      actionLabel: 'Open Statements',
      modelAnswer:
        'Carrying amount is cost less accumulated depreciation less accumulated impairment losses. The register and the statement must tell the same story, and the statement of financial position must still balance once they do.',
      examConnection:
        'Marks are given for showing the components separately in the notes. A single net figure in the statement is acceptable; hiding the accumulated depreciation in the note is not.'
    }
  ],

  REVENUE_INTANGIBLES: [
    {
      id: 'rai-1',
      order: 1,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['REVENUE'] },
      title: 'Recognise revenue for a satisfied obligation',
      workplaceTask:
        'Open the revenue contract and release the amount earned in the period. Revenue is recognised as the performance obligation is satisfied — not when cash arrives and not when the contract is signed.',
      accaChapter: 'Ch. 15 Revenue Recognition',
      ifrsRef: 'IFRS 15',
      targetTab: 'revenue',
      actionLabel: 'Open Revenue',
      modelAnswer:
        'Debit the contract asset or receivable and credit revenue for the amount earned. Amounts billed ahead of performance sit in contract liabilities until the obligation is met.',
      examConnection:
        'IFRS 15 is a five-step model: identify the contract, identify the obligations, determine the transaction price, allocate it, recognise as each obligation is satisfied. Exam questions test step four and five hardest.'
    },
    {
      id: 'rai-2',
      order: 2,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['CAPITALISATION'] },
      title: 'Capitalise qualifying development expenditure',
      workplaceTask:
        'Assess a development spend against the IAS 38 criteria and, where all of them are met, capitalise it as an intangible asset. Capitalising costs that do not qualify overstates assets and overstates profit, because the expenditure never reaches the income statement.',
      accaChapter: 'Ch. 8 Intangible Assets',
      ifrsRef: 'IAS 38',
      targetTab: 'intangibles',
      actionLabel: 'Open Intangibles',
      modelAnswer:
        'Debit the intangible asset and credit cash or payables. Only expenditure that passes every one of the six IAS 38.57 criteria is capitalised: technical feasibility, intention to complete, ability to use or sell, how it will generate future benefits, availability of resources, and reliable measurement of the expenditure.',
      examConnection:
        'Research is always expensed; development is capitalised only when all six criteria are met. A question that lists five and omits one is designed to catch partial answers.'
    },
    {
      id: 'rai-3',
      order: 3,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['EXPENSE'] },
      title: 'Expense research spend that fails the gate',
      workplaceTask:
        'Take a research-phase spend through the IAS 38 test. Where a single criterion fails, expense it as incurred and record which criterion blocked capitalisation.',
      accaChapter: 'Ch. 8 Intangible Assets',
      ifrsRef: 'IAS 38',
      targetTab: 'intangibles',
      actionLabel: 'Open Intangibles',
      modelAnswer:
        'Debit research expense and credit cash or payables. The spend never reaches the statement of financial position, and the reason for expensing belongs in the working — examiners award the mark for naming the failed criterion.',
      examConnection:
        'State which criterion failed rather than writing "not qualifying". The named criterion is what earns the mark; the bare conclusion earns nothing.'
    },
    {
      id: 'rai-4',
      order: 4,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['DEPRECIATION'] },
      title: 'Amortise the intangible register',
      workplaceTask:
        'Run amortisation for the year across the intangible assets with a finite useful life. Amortise from the date the asset is available for use, and stop once the asset is fully written down.',
      accaChapter: 'Ch. 8 Intangible Assets',
      ifrsRef: 'IAS 38',
      targetTab: 'intangibles',
      actionLabel: 'Open Intangibles',
      modelAnswer:
        'Debit amortisation expense and credit accumulated amortisation on a straight-line basis over the shorter of useful life and legal life, unless another pattern better reflects consumption.',
      examConnection:
        'An indefinite-life intangible is not amortised but is tested for impairment annually. That pairing — no amortisation, mandatory impairment test — is a standard objective test.'
    },
    {
      id: 'rai-5',
      order: 5,
      outcome: { kind: 'STATEMENTS_REVIEWED' },
      title: 'Review revenue and intangible disclosures',
      workplaceTask:
        'Open the statements and confirm that revenue sits in the right subtotal, that intangible assets are shown at carrying amount, and that amortisation has reached profit or loss. Sign off once the story is consistent.',
      accaChapter: 'Ch. 15 Financial Statements',
      ifrsRef: 'IFRS 18',
      targetTab: 'statements',
      actionLabel: 'Open Statements',
      modelAnswer:
        'Revenue from contracts with customers appears within revenue; amortisation of intangibles appears within expenses. Carrying amounts are disclosed by class, with the amortisation charge for the period.',
      examConnection:
        'IFRS 18 requires operating profit and profit before financing and income taxes to be presented as specified subtotals. Place an item in the wrong category and the format marks go with it.'
    }
  ],

  REPORTING: [
    {
      id: 'rpt-1',
      order: 1,
      outcome: { kind: 'STATEMENT_BALANCED', requirePostings: true },
      title: 'Run the trial balance and prove it agrees',
      workplaceTask:
        'Open Period-End Close and run the trial balance. Total debits must equal total credits before any statement is prepared — a trial balance that does not agree makes every figure after it meaningless.',
      accaChapter: 'Ch. 6 Double Entry & the Trial Balance',
      ifrsRef: 'IAS 1',
      targetTab: 'period-end',
      actionLabel: 'Open Period-End',
      modelAnswer:
        'The trial balance extracts every ledger balance into debit and credit columns. Agreement proves that the double entry is complete; it does not prove that transactions were recorded in the right place or period.',
      examConnection:
        'Agreement of a trial balance is necessary but not sufficient. Expect a follow-on mark listing errors that leave it in agreement — omission, commission, principle, compensating and original entry.'
    },
    {
      id: 'rpt-2',
      order: 2,
      outcome: { kind: 'JOURNAL_POSTED', sourceTypes: ['MANUAL'] },
      title: 'Post the adjusting entries',
      workplaceTask:
        'Post the accruals, prepayments and depreciation needed to state the period correctly. Adjustments bring the ledger onto an accruals basis — they are not corrections of mistakes.',
      accaChapter: 'Ch. 9 Accruals & Prepayments',
      ifrsRef: 'IAS 1',
      targetTab: 'period-end',
      actionLabel: 'Open Period-End',
      modelAnswer:
        'Accrue costs consumed but not yet invoiced, reverse prepayments for the period they relate to, and charge depreciation. Each adjustment has a debit and a credit, and each one changes both the income statement and the statement of financial position.',
      examConnection:
        'Adjustment questions carry most of the marks in a Section B task. Work through the list in the order given and post one double entry per adjustment — partial entries lose half the marks.'
    },
    {
      id: 'rpt-3',
      order: 3,
      outcome: { kind: 'BANK_ALL_RECONCILED' },
      title: 'Reconcile the bank so cash is supported',
      workplaceTask:
        'Reconcile the bank account before signing off cash. Cash is the figure most exposed to error and the one an examiner will ask you to prove, so nothing may remain unmatched.',
      accaChapter: 'Ch. 13 Bank Reconciliations',
      ifrsRef: 'IAS 7',
      targetTab: 'bank-feed',
      actionLabel: 'Open Bank Feed',
      modelAnswer:
        'Every statement line is matched or explained, so the ledger cash figure is supported by the bank statement. Timing differences are the only items permitted to remain between the two.',
      examConnection:
        'Cash is the starting point of the cash flow statement. A bank reconciliation that does not agree makes the indirect-method operating section impossible to defend.'
    },
    {
      id: 'rpt-4',
      order: 4,
      outcome: { kind: 'ASSETS_DEPRECIATED' },
      title: 'Depreciate so assets are stated at carrying amount',
      workplaceTask:
        'Run the year’s depreciation before preparing the statements. Without it, non-current assets are overstated in the statement of financial position and profit before income tax is overstated by the same amount.',
      accaChapter: 'Ch. 6-7 Non-Current Assets',
      ifrsRef: 'IAS 16',
      targetTab: 'assets',
      actionLabel: 'Open Fixed Assets',
      modelAnswer:
        'Depreciation charges cost to profit over the asset’s useful life. The statement of financial position then shows cost less accumulated depreciation, and profit before income tax is stated after the charge.',
      examConnection:
        'Depreciation is the most common adjustment in an indirect-method cash flow question: it is added back because it reduced profit without using cash.'
    },
    {
      id: 'rpt-5',
      order: 5,
      outcome: { kind: 'STATEMENTS_REVIEWED' },
      title: 'Review all three primary statements',
      workplaceTask:
        'Open the statement of financial position, the income statement and the cash flow statement. Check that they agree with each other, then sign off the reporting pack.',
      accaChapter: 'Ch. 15 & 17 Financial Statements',
      ifrsRef: 'IFRS 18 & IAS 7',
      targetTab: 'statements',
      actionLabel: 'Open Statements',
      modelAnswer:
        'The three statements are one set of numbers seen three ways: profit reconciles to retained earnings, cash reconciles to the bank, and every transaction appears twice across the set. Sign-off confirms the cross-checks hold.',
      examConnection:
        'Cross-statement links carry marks: profit before income tax less tax gives profit for the period; profit for the period plus dividends gives the movement in retained earnings.'
    }
  ]
};

/**
 * The steps a student works through for a given topic at a given company.
 *
 * `MONTH_END_CLOSE` reads the company's own bespoke close. Every other track
 * comes from `TOPIC_TRACKS` and is identical across all three workplaces, so
 * switching topic or switching company never strands a step.
 */
export function stepsForTopic(slug: string, topic: TopicId): MissionStep[] {
  if (topic === 'MONTH_END_CLOSE') return INTERNSHIP_MISSIONS[slug]?.steps ?? [];
  return TOPIC_TRACKS[topic] ?? INTERNSHIP_MISSIONS[slug]?.steps ?? [];
}

export function evaluateMissionSteps(
  snapshot: LiveCompanySnapshot,
  topic: TopicId = 'MONTH_END_CLOSE'
): Record<string, boolean> {
  const steps = stepsForTopic(snapshot.slug, topic);
  if (steps.length === 0) return {};

  // Entries cancelled by a contra posting must not still count as work done:
  // posting an invoice and then reversing it should not satisfy a step that
  // asks for a journal. Balances below use every journal instead, because an
  // original and its reversal are both real and cancel each other exactly —
  // dropping one of the pair would report a balance the ledger does not have.
  const live = snapshot.journals.filter(j => !j.reversedBy);

  let ledger: Record<string, { balance: number }> | null = null;
  const balanceOf = (accountCode: string): number | null => {
    if (ledger === null) {
      try {
        ledger = computeGeneralLedger(snapshot.accounts, snapshot.journals);
      } catch {
        // A journal posting to an unknown code throws by design. A broken
        // ledger must not stop the mission panel rendering; it simply fails
        // every balance check, which is the honest answer.
        ledger = {};
      }
    }
    return ledger[accountCode] ? ledger[accountCode].balance : null;
  };

  const satisfies = (outcome: MissionOutcome): boolean => {
    switch (outcome.kind) {
      case 'BANK_ALL_RECONCILED':
        return (
          snapshot.bankTransactions.length > 0 &&
          snapshot.bankTransactions.every(tx => tx.status === 'RECONCILED')
        );
      case 'JOURNAL_POSTED':
        return live.some(j => outcome.sourceTypes.includes(j.sourceType));
      case 'ACCOUNT_BALANCE': {
        const balance = balanceOf(outcome.accountCode);
        if (balance === null) return false;
        return Math.abs(balance - outcome.equals) <= (outcome.tolerance ?? 0.005);
      }
      case 'ASSETS_DEPRECIATED':
        return (
          snapshot.fixedAssets.some(a => a.lastDepYear === 2025) ||
          live.some(j => j.sourceType === 'DEPRECIATION')
        );
      case 'STATEMENT_BALANCED':
        if (!snapshot.statements.isBalanced) return false;
        return outcome.requirePostings ? live.length > 0 : true;
      case 'STATEMENTS_REVIEWED':
        return snapshot.statementsReviewed;
      case 'JOURNAL_TO_ACCOUNT':
        return live.some(j =>
          j.lines.some(line => {
            if (!outcome.accountCodes.includes(line.accountCode)) return false;
            if (outcome.direction === undefined) return true;
            const amount =
              outcome.direction === 'Dr' ? Number(line.debit || 0) : Number(line.credit || 0);
            return amount > 0;
          })
        );
      case 'ALL_OF':
        return outcome.outcomes.every(satisfies);
    }
  };

  const status: Record<string, boolean> = {};
  for (const step of steps) {
    status[step.id] = satisfies(step.outcome);
  }
  return status;
}
