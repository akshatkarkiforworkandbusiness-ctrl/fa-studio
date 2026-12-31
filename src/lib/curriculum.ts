import type { PracticeTopic } from './practice-lab';

export interface StandardRef {
  code: string;
  title: string;
  chapter: string;
  category: 'Assets' | 'Statements' | 'Liabilities' | 'Groups';
  summary: string;
  practicalTip: string;
  examTip: string;
  url: string;
  extraUrl?: string;
  extraLabel?: string;
  /**
   * The Journal Lab topics this standard is mastered against — the
   * simulation where its accounting actually happens. Mastery is earned by
   * doing the work in the lab, never by clicking the card: a standard
   * without a faithful simulation here (cash flow, consolidation) is
   * assessed by the exam instead and says so, rather than being handed a
   * badge the product never saw anyone earn.
   */
  practiceTopics?: PracticeTopic[];
}

export const IFRS_STANDARDS: StandardRef[] = [
  {
    code: 'IFRS 18',
    title: 'Presentation and Disclosure in Financial Statements',
    chapter: 'Ch. 15 & Future Standard',
    category: 'Statements',
    summary: 'Issued April 2024 and effective 1 January 2027 (replaces IAS 1). Requires defined Operating, Investing, and Financing categories in the Statement of Profit or Loss, mandatory Operating Profit subtotal, and MPM disclosures.',
    practicalTip: 'Map your Chart of Accounts into Operating, Investing, and Financing buckets early so comparative reporting is seamless.',
    examTip: 'IFRS 18 changes presentation and disclosure—not how profit or assets are measured. Toggle the IFRS 18 view in Financial Statements!',
    practiceTopics: ['MIXED'],
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ifrs-18-presentation-and-disclosure-in-financial-statements/',
    extraUrl: 'https://www.accaglobal.com/gb/en/student/exam-support-resources/fundamentals-exams-study-resources/f7/technical-articles/ifrs-18.html',
    extraLabel: 'ACCA IFRS 18 Technical Article'
  },
  {
    code: 'IAS 2',
    title: 'Inventories',
    chapter: 'Ch. 5 (Inventory)',
    category: 'Assets',
    summary: 'Measure inventory at the lower of Cost and Net Realisable Value (NRV). Permitted cost formulas are FIFO and Weighted Average Cost; LIFO is prohibited.',
    practicalTip: 'Review slow-moving or damaged SKUs line-by-line at stocktake rather than in aggregate to capture NRV write-downs.',
    examTip: 'Include carriage inwards in inventory cost; expense carriage outwards as a distribution cost.',
    practiceTopics: ['INVENTORY'],
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ias-2-inventories/'
  },
  {
    code: 'IAS 16',
    title: 'Property, Plant and Equipment',
    chapter: 'Ch. 6 & 7 (Non-Current Assets)',
    category: 'Assets',
    summary: 'Capitalise purchase price plus directly attributable costs (delivery, installation, testing). Depreciate systematically over useful life using Straight-Line or Reducing Balance.',
    practicalTip: 'Maintain a Fixed Asset Register linking each asset tag to cost, accumulated depreciation, useful life, and carrying amount.',
    examTip: 'Revaluation surpluses go to Other Comprehensive Income (Equity), not Profit or Loss.',
    practiceTopics: ['NON_CURRENT_ASSETS'],
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ias-16-property-plant-and-equipment/'
  },
  {
    code: 'IAS 38',
    title: 'Intangible Assets',
    chapter: 'Ch. 8 (Intangibles)',
    category: 'Assets',
    summary: 'Expense all research costs as incurred. Capitalise development costs once all 6 technical & commercial feasibility criteria are met, then amortise over useful life.',
    practicalTip: 'In SaaS companies, track sprint hours separately for research vs. capitalisable product development.',
    examTip: 'Internally generated goodwill and brands are never capitalised.',
    practiceTopics: ['NON_CURRENT_ASSETS'],
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ias-38-intangible-assets/'
  },
  {
    code: 'IFRS 15',
    title: 'Revenue from Contracts with Customers',
    chapter: 'Ch. 15 (Revenue)',
    category: 'Statements',
    summary: 'Five-step model: identify contract, identify performance obligations, determine transaction price, allocate price, and recognise revenue as control transfers.',
    practicalTip: 'For annual SaaS subscriptions paid upfront, record Deferred Revenue (Contract Liability) and release 1/12th monthly.',
    examTip: 'Always exclude sales tax collected on behalf of tax authorities from revenue.',
    practiceTopics: ['REVENUE'],
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ifrs-15-revenue-from-contracts-with-customers/'
  },
  {
    code: 'IAS 7',
    title: 'Statement of Cash Flows',
    chapter: 'Ch. 17 (Cash Flows)',
    category: 'Statements',
    summary: 'Splits cash flows into Operating, Investing, and Financing activities. Indirect method adjusts Operating Profit for non-cash items and working capital movements.',
    practicalTip: 'Monitor Operating Cash Flow alongside net profit to spot working-capital cash crunches early.',
    examTip: 'Increase in Receivables or Inventory = Cash Outflow (−); Increase in Payables = Cash Inflow (+).',
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ias-7-statement-of-cash-flows/'
  },
  {
    code: 'IAS 37',
    title: 'Provisions, Contingent Liabilities & Contingent Assets',
    chapter: 'Ch. 11 (Provisions)',
    category: 'Liabilities',
    summary: 'Recognise a provision when there is a present obligation from a past event, a probable outflow (>50%), and a reliable estimate. Disclose as a contingent liability any possible obligation, or a present obligation that is not probable (≤50%).',
    practicalTip: 'Review warranty claim rates and legal letters each quarter to update best estimates.',
    examTip: 'Never recognise contingent assets unless virtually certain.',
    practiceTopics: ['PROVISIONS'],
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ias-37-provisions-contingent-liabilities-and-contingent-assets/'
  },
  {
    code: 'IAS 10',
    title: 'Events after the Reporting Period',
    chapter: 'Ch. 15 (Post-Year-End)',
    category: 'Liabilities',
    summary: 'Adjusting events confirm conditions existing at the reporting date (e.g., customer insolvency); non-adjusting events arise afterwards and are disclosed if material.',
    practicalTip: 'Maintain a post-balance-sheet review log until the Board authorises financial statements for issue.',
    examTip: 'Dividends proposed after year-end are non-adjusting events.',
    practiceTopics: ['ACCRUALS'],
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ias-10-events-after-the-reporting-period/'
  },
  {
    code: 'IFRS 3 & IFRS 10',
    title: 'Business Combinations & Consolidated Financial Statements',
    chapter: 'Ch. 19 & 20 (Groups)',
    category: 'Groups',
    summary: 'IFRS 10 requires consolidating controlled subsidiaries line-by-line; IFRS 3 governs Goodwill = Consideration + NCI − Fair Value of Net Assets Acquired.',
    practicalTip: 'Eliminate 100% of intra-group balances and unrealised profit in inventory (PURP).',
    examTip: 'Check who sold the goods for PURP: Parent → Sub reduces Group RE only; Sub → Parent splits across Group RE and NCI.',
    url: 'https://www.ifrs.org/issued-standards/list-of-standards/ifrs-10-consolidated-financial-statements/',
    extraUrl: 'https://www.ifrs.org/issued-standards/list-of-standards/ifrs-3-business-combinations/',
    extraLabel: 'IFRS 3 Standard'
  }
];

/**
 * Jurisdiction context: how IFRS as issued by the IASB actually lands in a
 * real reporting jurisdiction.
 *
 * This is deliberately kept separate from IFRS_STANDARDS. ACCA FA examines
 * IFRS as issued by the IASB; a converged national standard is not the same
 * thing, and a student who conflates the two will answer exam questions
 * wrongly. Nothing here is examinable — it exists so that "IFRS" in this app
 * is not mistaken for a single global rulebook.
 */
export interface JurisdictionNote {
  code: string;
  title: string;
  summary: string;
  facts: Array<{ label: string; value: string }>;
  caveat: string;
  url: string;
  extraUrl?: string;
  extraLabel?: string;
}

export const JURISDICTION_NOTES: JurisdictionNote[] = [
  {
    code: 'NFRS 2024 (Nepal)',
    title: 'Nepal: converged, not adopted',
    summary:
      'Nepal does not apply IFRS as issued by the IASB. The Accounting Standards Board, Nepal issues Nepal Financial Reporting Standards (NFRS), developed in line with IFRS. NFRS 2024 replaced NFRS 2018 completely and is the framework for listed companies, banks and financial institutions, and other entities with public accountability or economic significance.',
    facts: [
      { label: 'Standard-setter', value: 'ASB Nepal, formed July 2002 under the Nepal Chartered Accountants Act 1997' },
      { label: 'NFRS 2024 contents', value: '25 Nepal Accounting Standards, 16 NFRS, 15 IFRICs, 5 SICs, a Preface and the Conceptual Framework' },
      { label: 'IFRS 9 modification', value: 'Banks may use a loss allowance based on the higher of NFRS 9 or the regulatory requirement' },
      { label: 'SMEs', value: 'NFRS for SMEs voluntary from 17 July 2023, mandatory from 16 July 2024' },
      { label: 'Converging now', value: 'NFRS 18 and NFRS 19, converged with IFRS 18 and IFRS 19' },
      { label: 'Translation', value: 'Not translated into the local language' }
    ],
    caveat:
      'Not ACCA FA examinable. The FA exam examines IFRS as issued by the IASB — NFRS is converged with it, not identical to it, and a difference in your jurisdiction is a difference you apply at work, not in the exam.',
    url: 'https://www.ifrs.org/use-around-the-world/use-of-ifrs-standards-by-jurisdiction/view-jurisdiction/nepal/',
    extraUrl: 'http://www.asbnepal.gov.np',
    extraLabel: 'ASB Nepal'
  },
  {
    code: 'Nepal tax rates 2083/84',
    title: 'FY 2083/84: 17 July 2026 – 16 July 2027',
    summary:
      'Nepal runs its fiscal year on the Bikram Sambat calendar, from 1 Shrawan to the last day of Asar. The Finance Act 2083, authenticated on 14 July 2026, sets the rates below for FY 2083/84. Rates live in Schedule 1 of the Income Tax Act 2058 and are amended by each year\'s Finance Act, so a prior-year table is never safe to rely on.',
    facts: [
      { label: 'General companies', value: '25%' },
      { label: 'Banks, insurers, telecom, tobacco, alcohol, petroleum', value: '30%' },
      { label: 'Special (manufacturing) industries', value: '20%' },
      { label: 'Income sent abroad by a foreign PE', value: '5%' },
      { label: 'VAT', value: '13%' },
      { label: 'Governing law', value: 'Schedule 1, Income Tax Act 2058, as amended by Finance Act 2083' }
    ],
    caveat:
      'Context only — this platform reports in USD and does not apply Nepali tax rates. Use it to see how a headline rate differs from an effective rate once sector concessions and export incentives are applied.',
    url: 'https://www.pradhanlaw.com/file-upload/files/P&A%20Client%20Briefing%20-%20Income%20Tax%20Rates%202083-84%20(2026-27%20AD).pdf',
    extraUrl: 'https://ird.gov.np/content/13608/income-tax-rate-for-the-entity-for/',
    extraLabel: 'Nepal IRD'
  }
];

//
// The ACCA FA exam question bank (questions, marking key and worked
// solutions) moved to ./exam-bank.ts so that answers are never bundled into
// the client. It reaches the browser (answers stripped) via
// GET /api/exam/questions and is graded server-side by POST /api/exam/submit.
