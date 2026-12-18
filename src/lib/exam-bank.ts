/**
 * Server-only ACCA FA question bank.
 *
 * Paper structure mirrors the FA/FFA study guide (September 2026 – June 2027),
 * "Approach to examining the syllabus": a two-hour computer-based exam with
 * Section A of 35 two-mark objective test questions and Section B of two
 * 15-mark multi-task questions — one consolidations, one accounts
 * preparation — for 100 marks in total.
 *
 * Contains the marking key (`answer`, `expected`) and the worked solutions
 * (`explanation`, `working`). NONE of these may reach the browser — they are
 * served only through `/api/exam/questions`, which strips them, and consumed
 * by `/api/exam/submit` for grading.
 *
 * Keep this module out of client components: importing it anywhere in the
 * client graph would bundle the answers into the page source.
 */

export interface SectionAQuestion {
  id: string;
  topic: string;
  q: string;
  options: string[];
  /** Index of the correct option. Server-side only. */
  answer: number;
  /** Worked solution. Reveal only after submission. Server-side only. */
  explanation: string;
}

/** Which of the two 15-mark multi-task questions a part belongs to. */
export type SectionBGroupId = 'CONSOLIDATION' | 'ACCOUNTS';

export interface SectionBTask {
  id: string;
  task: SectionBGroupId;
  label: string;
  /** Mark value awarded for a correct figure. */
  marks: number;
  /** Correct figure. Server-side only. */
  expected: number;
  /** Worked solution. Reveal only after submission. Server-side only. */
  working: string;
}

/** Scenario text for each of the two Section B questions. */
export interface SectionBGroup {
  id: SectionBGroupId;
  title: string;
  scenario: string;
}

/** Shape returned to the browser: no answers, no worked solutions. */
export interface PublicSectionAQuestion {
  id: string;
  topic: string;
  q: string;
  options: string[];
}

export interface PublicSectionBTask {
  id: string;
  task: SectionBGroupId;
  label: string;
  marks: number;
}

export interface PublicSectionBGroup {
  id: SectionBGroupId;
  title: string;
  scenario: string;
}

export const ACCA_EXAM_SECTION_A: SectionAQuestion[] = [
  { id: 'Q1', topic: 'IAS 2 Inventory', q: 'An entity holds 500 units purchased at $18 each. They can now be sold for $19 each after $3/unit repackaging. What is the IAS 2 inventory value?', options: ['$9,000', '$8,000', '$9,500', '$7,500'], answer: 1, explanation: 'NRV = $19 − $3 = $16. Lower of Cost ($18) and NRV ($16) × 500 = $8,000.' },
  { id: 'Q2', topic: 'IAS 16 Depreciation', q: 'A machine cost $60,000 on 1 Jan 2024 (residual $6,000). At 25% reducing balance, what is the depreciation charge for 2025?', options: ['$15,000', '$11,250', '$10,125', '$10,800'], answer: 1, explanation: '2024 = 25% × $60,000 = $15,000 (NBV $45,000). 2025 = 25% × $45,000 = $11,250.' },
  { id: 'Q3', topic: 'Accruals', q: 'Opening electricity accrual $900, cash paid $7,400, closing accrual $1,150. What is the 2025 expense?', options: ['$7,150', '$7,650', '$9,450', '$7,400'], answer: 1, explanation: '$7,400 − $900 + $1,150 = $7,650.' },
  { id: 'Q4', topic: 'IAS 38 Intangibles', q: 'Research spend $120,000 + Development spend $250,000 ($180,000 incurred after criteria met). How much is expensed to P&L?', options: ['$120,000', '$190,000', '$370,000', '$70,000'], answer: 1, explanation: 'All research ($120k) + pre-criteria development ($70k) = $190,000 expensed.' },
  { id: 'Q5', topic: 'IAS 37 Provisions', q: 'A company faces a $100,000 lawsuit with a 35% probability of losing. How is it treated under IAS 37?', options: ['Recognise $100,000 provision', 'Recognise $35,000 provision', 'Disclose as contingent liability', 'Ignore completely'], answer: 2, explanation: '35% is possible (not probable >50%) → disclose as a contingent liability.' },
  { id: 'Q6', topic: 'Bank Reconciliation', q: 'Bank statement is $3,200 overdrawn; unpresented cheques $1,400; outstanding lodgements $2,100. Reconciled Cash Book balance?', options: ['$2,500 overdrawn', '$3,900 overdrawn', '$2,500 positive', '$6,700 overdrawn'], answer: 0, explanation: '−$3,200 + $2,100 − $1,400 = −$2,500 ($2,500 overdrawn).' },
  { id: 'Q7', topic: 'Suspense Accounts', q: 'A $225 credit purchase of stationery was debited to BOTH Stationery and Trade Payables. What journal clears Suspense?', options: ['Dr Suspense $450 / Cr Trade Payables $450', 'Dr Trade Payables $450 / Cr Suspense $450', 'Dr Suspense $225 / Cr Trade Payables $225', 'Dr Stationery $225 / Cr Payables $225'], answer: 0, explanation: 'Debiting Payables instead of crediting created a $450 Cr shortfall → Dr Suspense $450, Cr Payables $450.' },
  { id: 'Q8', topic: 'IAS 10 Events', q: 'Which post-year-end event is an ADJUSTING event under IAS 10?', options: ['Warehouse fire on 18 Jan', 'Customer owing $40k at year-end declared bankrupt on 20 Jan', 'Final dividend proposed on 15 Feb', 'Restructuring announced on 1 Feb'], answer: 1, explanation: 'Customer insolvency confirms the receivable was already impaired at year-end.' },
  { id: 'Q9', topic: 'IAS 7 Cash Flows', q: 'Operating Profit $95,000, Depreciation $18,000, Inventory increase $12,000, Payables increase $7,000. Cash generated from operations?', options: ['$108,000', '$118,000', '$94,000', '$132,000'], answer: 0, explanation: '$95k + $18k − $12k + $7k = $108,000.' },
  { id: 'Q10', topic: 'Ratios (Ch. 18)', q: 'Revenue $400,000, Gross Margin 30%, Closing Inventory $42,000. Inventory holding period (365 days)?', options: ['38.3 days', '54.8 days', '127.8 days', '46.5 days'], answer: 1, explanation: 'COS = $280,000. ($42,000 / $280,000) × 365 = 54.8 days.' },

  { id: 'Q11', topic: 'Accounting Equation', q: 'A business has assets of $84,000 and liabilities of $31,000. What is the capital?', options: ['$115,000', '$31,000', '$53,000', '$84,000'], answer: 2, explanation: 'Assets − Liabilities = Capital → $84,000 − $31,000 = $53,000.' },
  { id: 'Q12', topic: 'Cash Book', q: 'The Cash Book shows $5,000 Dr. Bank charges of $180 appear on the statement but not in the Cash Book. What is the adjusted balance?', options: ['$5,180', '$4,820', '$180', '$4,640'], answer: 1, explanation: 'Bank charges reduce cash: $5,000 − $180 = $4,820.' },
  { id: 'Q13', topic: 'Discounts', q: 'Goods listed at $250 are sold with a 20% trade discount. A further 5% settlement discount applies only if paid within terms. What is the amount invoiced?', options: ['$250', '$190', '$225', '$200'], answer: 3, explanation: 'Trade discount is deducted before invoicing: $250 × 80% = $200. The settlement discount only applies on payment.' },
  { id: 'Q14', topic: 'IAS 16 Disposals', q: 'A machine costing $90,000 with accumulated depreciation of $62,000 is sold for $35,000 cash. What is the result?', options: ['Gain of $7,000', 'Gain of $35,000', 'Loss of $7,000', 'Gain of $28,000'], answer: 0, explanation: 'NBV = $90,000 − $62,000 = $28,000. Proceeds $35,000 − NBV $28,000 = gain of $7,000.' },
  { id: 'Q15', topic: 'IAS 16 Depreciation', q: 'Equipment costs $48,000, has a residual value of $3,000 and a 5-year life. What is the annual straight-line charge?', options: ['$9,600', '$8,600', '$9,000', '$10,000'], answer: 2, explanation: '($48,000 − $3,000) / 5 = $9,000 per year.' },
  { id: 'Q16', topic: 'Prepayments', q: 'Rent paid during the year was $18,000. Opening prepaid rent was $1,500 and closing prepaid rent was $2,300. What is the rent expense?', options: ['$18,800', '$17,200', '$16,400', '$18,000'], answer: 1, explanation: 'Paid $18,000 + opening prepaid $1,500 − closing prepaid $2,300 = $17,200.' },
  { id: 'Q17', topic: 'IAS 37 Provisions', q: 'When is a provision recognised under IAS 37?', options: ['Whenever a possible obligation exists', 'When a present obligation exists and a reliable estimate can be made', 'Whenever a future obligation is expected', 'Only when the amount is actually paid'], answer: 1, explanation: 'Recognition requires a present obligation arising from a past event, probable outflow, and a reliable estimate.' },
  { id: 'Q18', topic: 'IAS 7 Interest Received', q: 'Under the IFRS 18 amendments to IAS 7, how is interest RECEIVED classified?', options: ['Operating', 'Financing', 'Investing', 'Disclosed as a non-cash item'], answer: 2, explanation: 'Interest received is an investing cash flow.' },
  { id: 'Q19', topic: 'IAS 7 Interest Paid', q: 'Under the IFRS 18 amendments to IAS 7, how is interest PAID classified?', options: ['Operating', 'Financing', 'Investing', 'Not disclosed'], answer: 1, explanation: 'Interest paid is a financing cash flow.' },
  { id: 'Q20', topic: 'IAS 7 Investing', q: 'A company pays cash to buy plant machinery. Where is this reported?', options: ['Operating outflow', 'Investing outflow', 'Financing outflow', 'Non-cash investing and financing'], answer: 1, explanation: 'Acquiring a non-current asset is an investing cash outflow.' },
  { id: 'Q21', topic: 'IAS 7 Financing', q: 'A company receives cash from issuing ordinary shares. Where is this reported?', options: ['Operating inflow', 'Investing inflow', 'Financing inflow', 'Investing outflow'], answer: 2, explanation: 'Proceeds from issuing equity are a financing cash inflow.' },
  { id: 'Q22', topic: 'IAS 7 Indirect Method', q: 'Operating profit $120,000, depreciation $25,000, receivables decrease $8,000, payables decrease $5,000. What is cash generated from operations?', options: ['$138,000', '$158,000', '$143,000', '$148,000'], answer: 3, explanation: '$120,000 + $25,000 + $8,000 − $5,000 = $148,000.' },
  { id: 'Q23', topic: 'Ratios — Gross Margin', q: 'Revenue is $500,000 and cost of sales is $340,000. What is the gross profit margin?', options: ['32%', '68%', '34%', '30%'], answer: 0, explanation: 'Gross profit = $160,000. $160,000 / $500,000 = 32%.' },
  { id: 'Q24', topic: 'Ratios — Liquidity', q: 'Current assets are $96,000 and current liabilities are $48,000. What is the current ratio?', options: ['1.0:1', '2.0:1', '0.5:1', '1.5:1'], answer: 1, explanation: '$96,000 / $48,000 = 2.0:1.' },
  { id: 'Q25', topic: 'Ratios — Acid Test', q: 'Current assets $96,000 (including inventory of $30,000), current liabilities $48,000. What is the acid test ratio?', options: ['2.0:1', '1.75:1', '1.38:1', '0.63:1'], answer: 2, explanation: '($96,000 − $30,000) / $48,000 = $66,000 / $48,000 = 1.38:1.' },
  { id: 'Q26', topic: 'Ratios — ROCE', q: 'Operating profit is $72,000 and capital employed is $480,000. What is ROCE?', options: ['6.7%', '20%', '12%', '15%'], answer: 3, explanation: '$72,000 / $480,000 = 15%.' },
  { id: 'Q27', topic: 'Ratios — Receivables Days', q: 'Credit revenue is $720,000 and closing receivables are $90,000. What is the receivables collection period?', options: ['45.6 days', '40.6 days', '50.6 days', '8.0 days'], answer: 0, explanation: '($90,000 / $720,000) × 365 = 45.6 days.' },
  { id: 'Q28', topic: 'Errors of Principle', q: 'A $340 purchase of office equipment was debited to Office Expenses. What is the effect?', options: ['Profit understated by $340 and assets understated by $340', 'Profit overstated by $340 and assets overstated by $340', 'Profit overstated by $340 and assets understated by $340', 'No effect on profit'], answer: 0, explanation: 'Expenses are $340 too high (profit understated) and assets $340 too low. The trial balance still agrees, so only the statements are wrong.' },
  { id: 'Q29', topic: 'Suspense Accounts', q: 'A trial balance shows total debits of $86,400 and total credits of $84,930. How is the difference posted to Suspense?', options: ['Suspense debited $1,470', 'Suspense credited $1,470', 'Suspense credited $2,940', 'No suspense account needed'], answer: 1, explanation: 'Debits exceed credits by $1,470, so Suspense is credited $1,470 to make the totals agree.' },
  { id: 'Q30', topic: 'Errors — Cash Book', q: 'A payment of $640 was entered in the Cash Book as a debit instead of a credit. By how much is the Cash Book balance overstated?', options: ['$640 higher', '$640 lower', '$1,280 higher', '$1,280 lower'], answer: 2, explanation: 'It should have been Cr $640 but was Dr $640 — a $1,280 swing, so the balance is $1,280 too high.' },
  { id: 'Q31', topic: 'Dividends', q: 'A company has 200,000 ordinary shares of $1 each and pays a dividend of 4c per share. What is the total dividend?', options: ['$8,000', '$20,000', '$2,000', '$80,000'], answer: 0, explanation: '200,000 × $0.04 = $8,000.' },
  { id: 'Q32', topic: 'Loan Interest', q: 'A $250,000 6% loan note is outstanding for a full year. What is the interest charge?', options: ['$25,000', '$15,000', '$1,500', '$12,500'], answer: 1, explanation: '$250,000 × 6% = $15,000.' },
  { id: 'Q33', topic: 'Deferred Income', q: 'A customer pays $12,000 on 1 December for 12 months of service starting that day. How much revenue is earned by 31 December?', options: ['$12,000', '$11,000', '$10,000', '$1,000'], answer: 3, explanation: 'One month of twelve is earned: $12,000 / 12 = $1,000. The remaining $11,000 is deferred income.' },
  { id: 'Q34', topic: 'Bank Reconciliation', q: 'Cash Book balance $4,200 Dr; lodgements not yet credited $900; unpresented cheques $600. What is the bank statement balance?', options: ['$3,900', '$4,800', '$4,500', '$3,700'], answer: 0, explanation: '$4,200 − $900 + $600 = $3,900: the bank has not yet credited the lodgement, so the statement is $900 low, and has not yet debited the unpresented cheques, so it is $600 high.' },
  { id: 'Q35', topic: 'Conceptual Framework', q: 'Which of these is a QUALITATIVE CHARACTERISTIC of useful financial information?', options: ['Prudence', 'Faithful representation', 'Going concern', 'Business entity'], answer: 1, explanation: 'Faithful representation is a fundamental qualitative characteristic. Prudence and consistency are principles; going concern and business entity are assumptions.' }
];

export const SECTION_B_GROUPS: SectionBGroup[] = [
  {
    id: 'CONSOLIDATION',
    title: 'Question 1 — Meridian Group: Consolidated SOFP (15 Marks)',
    scenario:
      'On 1 Jan 2025, Apex Co acquired 80% of Nova Co for $420,000. At acquisition, Nova Co had Share Capital $200,000, Retained Earnings $150,000, Land FV uplift $50,000, and NCI FV $95,000. During 2025, Nova earned $80,000 profit (Apex individual closing RE $310,000). Apex sold goods to Nova for $40,000 at 25% markup on cost (50% unsold at year-end). Year-end Receivables: Apex $90,000, Nova $60,000 (includes $15,000 intra-group).'
  },
  {
    id: 'ACCOUNTS',
    title: 'Question 2 — Riverstone Trading: Sole Trader Accounts (15 Marks)',
    scenario:
      'Riverstone Trading is a sole trader. Its trial balance at 31 December 2025 shows: Revenue $412,000; Purchases $268,000; Opening inventory $24,000; Rent paid $18,000; Wages paid $57,600; Equipment cost $60,000; Accumulated depreciation $18,000; Drawings $14,000; Trade receivables $60,000; Cash at bank $14,400; Capital b/f $86,000. A physical count values closing inventory at $26,400. Rent includes $1,500 prepaid at year end, wages are $2,400 in arrears, and depreciation is charged at 10% on cost.'
  }
];

export const ACCA_EXAM_SECTION_B: SectionBTask[] = [
  { id: 'MTQ-1', task: 'CONSOLIDATION', label: '1. Goodwill at Acquisition (1 Jan 2025, Full Goodwill Method)', expected: 115000, marks: 3, working: '$420,000 + $95,000 − ($200,000 + $150,000 + $50,000) = $115,000.' },
  { id: 'MTQ-2', task: 'CONSOLIDATION', label: '2. Provision for Unrealised Profit (PURP) in Closing Inventory', expected: 4000, marks: 3, working: '50% × (25/125 × $40,000) = $4,000.' },
  { id: 'MTQ-3', task: 'CONSOLIDATION', label: '3. Non-Controlling Interest (NCI) as at 31 December 2025', expected: 111000, marks: 3, working: '$95,000 + 20% × $80,000 = $111,000.' },
  { id: 'MTQ-4', task: 'CONSOLIDATION', label: '4. Consolidated Group Retained Earnings as at 31 December 2025', expected: 370000, marks: 3, working: '$310,000 + 80% × $80,000 − $4,000 = $370,000.' },
  { id: 'MTQ-5', task: 'CONSOLIDATION', label: '5. Consolidated Trade Receivables as at 31 December 2025', expected: 135000, marks: 3, working: '$90,000 + $60,000 − $15,000 = $135,000.' },

  { id: 'MTQ-6', task: 'ACCOUNTS', label: '1. Cost of sales', expected: 265600, marks: 3, working: 'Opening inventory $24,000 + Purchases $268,000 − Closing inventory $26,400 = $265,600.' },
  { id: 'MTQ-7', task: 'ACCOUNTS', label: '2. Gross profit', expected: 146400, marks: 3, working: 'Revenue $412,000 − Cost of sales $265,600 = $146,400.' },
  { id: 'MTQ-8', task: 'ACCOUNTS', label: '3. Rent expense for the year (after prepayment)', expected: 16500, marks: 3, working: 'Rent paid $18,000 − Prepaid $1,500 = $16,500.' },
  { id: 'MTQ-9', task: 'ACCOUNTS', label: '4. Depreciation charge for the year', expected: 6000, marks: 3, working: '10% × $60,000 cost = $6,000. The $18,000 accumulated depreciation is the brought-forward balance and is not part of the charge.' },
  { id: 'MTQ-10', task: 'ACCOUNTS', label: '5. Closing capital at 31 December 2025', expected: 135900, marks: 3, working: 'Expenses = rent $16,500 + wages ($57,600 + $2,400 = $60,000) + depreciation $6,000 = $82,500. Net profit = $146,400 − $82,500 = $63,900. Capital $86,000 + $63,900 − Drawings $14,000 = $135,900.' }
];

/**
 * Max score for the full paper: 35 × 2-mark OTQs (70) + two 15-mark MTQs
 * (30) = 100 marks, matching the ACCA FA two-hour CBE.
 */
export const EXAM_MAX_SCORE = 100;
export const EXAM_PASS_MARK = 0.5;

/** Questions with the marking key and solutions removed — safe to send to a browser. */
export function publicExamQuestions() {
  return {
    sectionA: ACCA_EXAM_SECTION_A.map(({ answer: _a, explanation: _e, ...q }) => q),
    sectionB: ACCA_EXAM_SECTION_B.map(({ expected: _x, working: _w, ...t }) => t),
    sectionBGroups: SECTION_B_GROUPS,
    maxScore: EXAM_MAX_SCORE,
    passMark: EXAM_PASS_MARK
  };
}
