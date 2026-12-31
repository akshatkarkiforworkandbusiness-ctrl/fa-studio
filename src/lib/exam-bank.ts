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
  { id: 'Q15', topic: 'IAS 16 Straight-Line', q: 'Equipment costs $48,000, has a residual value of $3,000 and a 5-year life. What is the annual straight-line charge?', options: ['$9,600', '$8,600', '$9,000', '$10,000'], answer: 2, explanation: '($48,000 − $3,000) / 5 = $9,000 per year.' },
  { id: 'Q16', topic: 'Prepayments', q: 'Rent paid during the year was $18,000. Opening prepaid rent was $1,500 and closing prepaid rent was $2,300. What is the rent expense?', options: ['$18,800', '$17,200', '$16,400', '$18,000'], answer: 1, explanation: 'Paid $18,000 + opening prepaid $1,500 − closing prepaid $2,300 = $17,200.' },
  { id: 'Q17', topic: 'IAS 37 Recognition', q: 'When is a provision recognised under IAS 37?', options: ['Whenever a possible obligation exists', 'When a present obligation exists and a reliable estimate can be made', 'Whenever a future obligation is expected', 'Only when the amount is actually paid'], answer: 1, explanation: 'Recognition requires a present obligation arising from a past event, probable outflow, and a reliable estimate.' },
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
  { id: 'Q29', topic: 'Trial Balance Difference', q: 'A trial balance shows total debits of $86,400 and total credits of $84,930. How is the difference posted to Suspense?', options: ['Suspense debited $1,470', 'Suspense credited $1,470', 'Suspense credited $2,940', 'No suspense account needed'], answer: 1, explanation: 'Debits exceed credits by $1,470, so Suspense is credited $1,470 to make the totals agree.' },
  { id: 'Q30', topic: 'Errors — Cash Book', q: 'A payment of $640 was entered in the Cash Book as a debit instead of a credit. By how much is the Cash Book balance overstated?', options: ['$640 higher', '$640 lower', '$1,280 higher', '$1,280 lower'], answer: 2, explanation: 'It should have been Cr $640 but was Dr $640 — a $1,280 swing, so the balance is $1,280 too high.' },
  { id: 'Q31', topic: 'Dividends', q: 'A company has 200,000 ordinary shares of $1 each and pays a dividend of 4c per share. What is the total dividend?', options: ['$8,000', '$20,000', '$2,000', '$80,000'], answer: 0, explanation: '200,000 × $0.04 = $8,000.' },
  { id: 'Q32', topic: 'Loan Interest', q: 'A $250,000 6% loan note is outstanding for a full year. What is the interest charge?', options: ['$25,000', '$15,000', '$1,500', '$12,500'], answer: 1, explanation: '$250,000 × 6% = $15,000.' },
  { id: 'Q33', topic: 'Deferred Income', q: 'A customer pays $12,000 on 1 December for 12 months of service starting that day. How much revenue is earned by 31 December?', options: ['$12,000', '$11,000', '$10,000', '$1,000'], answer: 3, explanation: 'One month of twelve is earned: $12,000 / 12 = $1,000. The remaining $11,000 is deferred income.' },
  { id: 'Q34', topic: 'Bank Rec — Statement Balance', q: 'Cash Book balance $4,200 Dr; lodgements not yet credited $900; unpresented cheques $600. What is the bank statement balance?', options: ['$3,900', '$4,800', '$4,500', '$3,700'], answer: 0, explanation: '$4,200 − $900 + $600 = $3,900: the bank has not yet credited the lodgement, so the statement is $900 low, and has not yet debited the unpresented cheques, so it is $600 high.' },
  { id: 'Q35', topic: 'Conceptual Framework', q: 'Which of these is a QUALITATIVE CHARACTERISTIC of useful financial information?', options: ['Prudence', 'Faithful representation', 'Going concern', 'Business entity'], answer: 1, explanation: 'Faithful representation is a fundamental qualitative characteristic. Prudence and consistency are principles; going concern and business entity are assumptions.' },

  // Second question for every syllabus topic: each attempt draws one
  // question per topic, so retakes keep the same coverage without being
  // the same paper. Ids are stable — the review queue keys off them.
  { id: 'Q36', topic: 'IAS 2 Inventory', q: '1,000 units cost $12 each. 200 are damaged and can be sold for $4 each after a $1 repair each; the rest sell at $14. What is the inventory value?', options: ['$10,200', '$11,200', '$12,000', '$9,800'], answer: 0, explanation: 'Item by item: the damaged units go to NRV of $3 ($4 − $1), the rest stay at cost of $12. 200 × $3 + 800 × $12 = $10,200.' },
  { id: 'Q37', topic: 'IAS 16 Depreciation', q: 'A vehicle bought for $20,000 (residual $2,000) is depreciated at 30% reducing balance. What is its carrying amount after two full years?', options: ['$9,800', '$10,400', '$8,800', '$12,000'], answer: 0, explanation: 'Year 1: 30% × $20,000 = $6,000, so $14,000. Year 2: 30% × $14,000 = $4,200, so $9,800. The residual value only floors the final carrying amount; it does not enter the rate.' },
  { id: 'Q38', topic: 'Accruals', q: 'Opening wages accrual $2,400, wages paid during the year $60,000, closing accrual $3,600. What is the wages expense?', options: ['$61,200', '$58,800', '$60,000', '$64,800'], answer: 0, explanation: 'Paid $60,000 − opening accrual $2,400 + closing accrual $3,600 = $61,200.' },
  { id: 'Q39', topic: 'IAS 38 Intangibles', q: 'A purchased patent with a 10-year life cost $450,000 on 1 Jan 2025. What is the amortisation charge for 2025?', options: ['$45,000', '$450,000', '$22,500', '$90,000'], answer: 0, explanation: 'A purchased intangible with a finite useful life is amortised over that life: $450,000 / 10 = $45,000. (Only development cost is capitalised under the recognition criteria — this one was bought.)' },
  { id: 'Q40', topic: 'IAS 37 Provisions', q: 'A company faces a legal claim. It estimates a 70% chance of losing and can estimate the obligation at $50,000 reliably. How is it treated?', options: ['Recognise a $50,000 provision', 'Recognise a $35,000 provision', 'Disclose as a contingent liability', 'Recognise when paid'], answer: 0, explanation: 'Probable (more than 50%), a present obligation and a reliable estimate — all three recognition criteria are met, so the full $50,000 is recognised. The probability is not multiplied into the amount.' },
  { id: 'Q41', topic: 'Bank Reconciliation', q: 'Cash book balance $5,600 Dr; bank charges of $200 are on the statement but not in the cash book; unpresented cheques $900. What is the reconciled cash book balance?', options: ['$5,400', '$5,600', '$6,300', '$4,700'], answer: 0, explanation: 'Only items the bank knows about adjust the cash book: $5,600 − $200 = $5,400. The unpresented cheques belong in the statement-to-cash-book half of the reconciliation.' },
  { id: 'Q42', topic: 'Suspense Accounts', q: 'A repair bill of $750 was paid (credit to bank) but the debit was never posted. How is it corrected through suspense?', options: ['Dr Repairs $750 / Cr Suspense $750', 'Dr Suspense $750 / Cr Repairs $750', 'Dr Bank $750 / Cr Suspense $750', 'Dr Repairs $750 / Cr Bank $750'], answer: 0, explanation: 'Only the credit reached the books, so debits are $750 short — suspense carries a debit of $750. Debit Repairs $750 against it to clear it.' },
  { id: 'Q43', topic: 'IAS 10 Events', q: 'After the year end, a flood damages inventory held for sale. The flood did not exist at the reporting date. What is the treatment?', options: ['Adjust — write the inventory down in these statements', 'Non-adjusting — disclose if material', 'Adjust — recognise an insurance receivable only', 'Never disclosed under any circumstance'], answer: 1, explanation: 'The flood is a new condition arising after the reporting period, so it is non-adjusting (IAS 10). Disclose it if material; the year-end statements keep the pre-flood amounts.' },
  { id: 'Q44', topic: 'IAS 7 Cash Flows', q: 'Profit before tax $60,000, depreciation $9,000, gain on disposal $3,000, inventory increase $4,000, receivables decrease $2,000. What is cash generated from operations?', options: ['$64,000', '$67,000', '$60,000', '$74,000'], answer: 0, explanation: '$60,000 + $9,000 − $3,000 − $4,000 + $2,000 = $64,000: add non-cash depreciation, remove the non-operating gain, deduct the inventory build, add the receivable fall.' },
  { id: 'Q45', topic: 'Ratios (Ch. 18)', q: 'Revenue $240,000 (all on credit), closing receivables $34,000. What is the receivables collection period?', options: ['$51.7 days', '$48.7 days', '$44.1 days', '$36.5 days'], answer: 0, explanation: '($34,000 / $240,000) × 365 = 51.7 days. Using the average balance instead would give 48.7 days — the closing figure is the syllabus default.' },
  { id: 'Q46', topic: 'Accounting Equation', q: 'Assets fell from $120,000 to $108,000 and liabilities fell from $50,000 to $46,000. What happened to capital?', options: ['Fell by $8,000', 'Fell by $4,000', 'Rose by $8,000', 'Rose by $12,000'], answer: 0, explanation: 'Capital = assets − liabilities: $70,000 opening, $62,000 closing — capital fell by $8,000 (a loss or drawings).' },
  { id: 'Q47', topic: 'Cash Book', q: 'The bank account in the cash book is overdrawn by $1,300. A customer pays $600 directly into the bank. What is the new cash book balance?', options: ['$700 overdrawn', '$700 positive', '$1,900 overdrawn', '$1,300 overdrawn'], answer: 0, explanation: 'The direct receipt debits the cash book: −$1,300 + $600 = $700 still overdrawn.' },
  { id: 'Q48', topic: 'Discounts', q: 'A credit sale listed at $8,000 has a 25% trade discount and a 2% settlement discount for payment within terms. The customer pays within terms. What cash is received?', options: ['$5,880', '$6,000', '$5,856', '$7,840'], answer: 0, explanation: 'Trade discount first: $8,000 × 75% = $6,000 invoiced. Then 2% off for paying on time: $6,000 × 0.98 = $5,880. ($5,856 is what you get by applying both to the list price.)' },
  { id: 'Q49', topic: 'IAS 16 Disposals', q: 'An asset costing $25,000 with accumulated depreciation of $18,000 is given away with no proceeds. What is the P&L effect?', options: ['Loss of $7,000', 'No effect on profit', 'Loss of $18,000', 'Gain of $7,000'], answer: 0, explanation: 'Derecognise cost and accumulated depreciation; with no proceeds, the $7,000 carrying amount is a loss.' },
  { id: 'Q50', topic: 'IAS 16 Straight-Line', q: 'A building cost $500,000, has a residual value of $20,000 and a 40-year life. What is the annual straight-line charge?', options: ['$12,000', '$12,500', '$10,000', '$11,500'], answer: 0, explanation: '($500,000 − $20,000) / 40 = $12,000. The residual value is deducted before the cost is spread.' },
  { id: 'Q51', topic: 'Prepayments', q: 'Insurance of $4,800 was paid on 1 July for 12 months. The year end is 31 December. What is the insurance expense for the year?', options: ['$2,400', '$4,800', '$1,200', '$3,600'], answer: 0, explanation: 'Six of the twelve months fall in the year (July–December): $4,800 × 6/12 = $2,400. The other $2,400 is a prepayment at the year end.' },
  { id: 'Q52', topic: 'IAS 37 Recognition', q: 'A present obligation exists and an outflow is probable, but no reliable estimate of the amount can be made. What is the treatment?', options: ['Disclose as a contingent liability', 'Recognise at the best guess available', 'Recognise only when paid', 'Ignore it entirely'], answer: 0, explanation: 'Without a reliable estimate the recognition criteria fail (IAS 37.14), so no provision is recognised — disclose the probable obligation as a contingent liability.' },
  { id: 'Q53', topic: 'IAS 7 Interest Received', q: 'Interest received of $3,000 and interest paid of $1,800 during the year. Which presentation is correct under the IFRS 18 amendments to IAS 7?', options: ['Received: investing; paid: financing', 'Both operating', 'Both financing', 'Received: operating; paid: financing'], answer: 0, explanation: 'The amendments classify interest received as investing and interest paid as financing — they are not netted against each other.' },
  { id: 'Q54', topic: 'IAS 7 Interest Paid', q: 'Loan interest paid in cash during the year was $9,000; the finance cost in P&L is $9,500. What appears in the cash flow statement?', options: ['$9,000 financing outflow', '$9,500 financing outflow', '$9,000 operating outflow', '$500 financing outflow'], answer: 0, explanation: 'Cash flows show cash: $9,000 actually paid, classified as financing. The $500 increase in the accrual never moved cash.' },
  { id: 'Q55', topic: 'IAS 7 Investing', q: 'A company sells old plant for $15,000 cash; it had a carrying amount of $10,000. What appears in the cash flow statement?', options: ['$15,000 investing inflow', '$10,000 investing inflow', '$5,000 investing inflow', '$15,000 operating inflow'], answer: 0, explanation: 'Disposal proceeds are the cash received: $15,000 investing inflow. The $5,000 gain is removed in the operating reconciliation, not shown as a cash flow.' },
  { id: 'Q56', topic: 'IAS 7 Financing', q: 'The company receives $100,000 from a new share issue and pays $40,000 of dividends. What is the net financing cash flow?', options: ['$60,000 inflow', '$140,000 inflow', '$40,000 outflow', '$100,000 inflow'], answer: 0, explanation: 'Proceeds from shares are financing inflows ($100,000) and dividends paid are financing outflows ($40,000) — net $60,000 in.' },
  { id: 'Q57', topic: 'IAS 7 Indirect Method', q: 'Net profit $80,000, amortisation of intangibles $6,000, payables increase $3,000, receivables increase $5,000. What is cash generated from operations?', options: ['$84,000', '$88,000', '$82,000', '$94,000'], answer: 0, explanation: '$80,000 + $6,000 + $3,000 − $5,000 = $84,000 — payables rising release cash, receivables rising absorb it.' },
  { id: 'Q58', topic: 'Ratios — Gross Margin', q: 'Revenue is $180,000 and the gross profit margin is 40%. What is cost of sales?', options: ['$108,000', '$72,000', '$126,000', '$180,000'], answer: 0, explanation: 'A 40% margin means cost of sales is 60% of revenue: $180,000 × 0.6 = $108,000 (gross profit $72,000).' },
  { id: 'Q59', topic: 'Ratios — Liquidity', q: 'Current liabilities are $72,000 and the current ratio is 1.5:1. What are current assets?', options: ['$108,000', '$48,000', '$144,000', '$72,000'], answer: 0, explanation: 'Current assets = 1.5 × $72,000 = $108,000.' },
  { id: 'Q60', topic: 'Ratios — Acid Test', q: 'Current assets $80,000 (including inventory of $26,000), current liabilities $40,000. What is the acid test ratio?', options: ['1.35:1', '2.00:1', '1.30:1', '0.65:1'], answer: 0, explanation: '($80,000 − $26,000) / $40,000 = $54,000 / $40,000 = 1.35:1 — inventory is excluded because it converts to cash more slowly.' },
  { id: 'Q61', topic: 'Ratios — ROCE', q: 'Capital employed is $600,000 and ROCE is 12%. What is the operating profit?', options: ['$72,000', '$60,000', '$7,200', '$50,000'], answer: 0, explanation: 'ROCE = operating profit ÷ capital employed, so operating profit = 12% × $600,000 = $72,000.' },
  { id: 'Q62', topic: 'Ratios — Receivables Days', q: 'The receivables collection period is 45 days and annual credit revenue is $730,000. What are the receivables?', options: ['$90,000', '$73,000', '$109,500', '$18,000'], answer: 0, explanation: 'At $730,000 / 365 = $2,000 a day, 45 days = $90,000. (Equivalently: $730,000 × 45/365.)' },
  { id: 'Q63', topic: 'Errors of Principle', q: 'A $900 invoice for delivering goods to customers was debited to Non-current Assets. What is the effect?', options: ['Profit overstated $900, assets overstated $900', 'Profit understated $900, assets understated $900', 'No effect on profit', 'Profit overstated $900, assets correct'], answer: 0, explanation: 'Distribution cost capitalised as an asset: expenses are $900 too low (profit overstated) and assets $900 too high. The trial balance still agrees, so only the statements are wrong.' },
  { id: 'Q64', topic: 'Trial Balance Difference', q: 'Rent of $650 paid was credited to the bank but the debit was never posted. By how much does the trial balance differ, and how is it parked?', options: ['$650 — suspense credited $650', '$650 — suspense debited $650', '$1,300 — suspense credited $1,300', 'It does not differ'], answer: 0, explanation: 'Only the credit posted, so credits lead by $650: suspense is credited $650 to make the totals agree, then cleared by debiting rent.' },
  { id: 'Q65', topic: 'Errors — Cash Book', q: 'A receipt of $550 from a customer was credited in the cash book instead of debited. By how much is the cash book balance understated?', options: ['$1,100', '$550', '$1,100 overstated', '$550 overstated'], answer: 0, explanation: 'It should have added $550 but subtracted $550 — a $1,100 swing, so the balance is $1,100 too low.' },
  { id: 'Q66', topic: 'Dividends', q: 'A company has 500,000 shares of 25c each. It pays an interim dividend of 2c and a final dividend of 3c per share. What is the total dividend?', options: ['$25,000', '$15,000', '$10,000', '$125,000'], answer: 0, explanation: 'Total per share = 5c; 500,000 × $0.05 = $25,000.' },
  { id: 'Q67', topic: 'Loan Interest', q: 'A $400,000 bank loan bears interest at 7% per annum. The company repays $100,000 at the year end, after the interest charge. What is the interest for the year?', options: ['$28,000', '$21,000', '$35,000', '$7,000'], answer: 0, explanation: 'The repayment happens after the year’s charge, so interest runs on the full $400,000: 7% = $28,000.' },
  { id: 'Q68', topic: 'Deferred Income', q: 'A customer pays $18,000 on 1 October for 12 months of service starting that day. What revenue is earned by 31 December?', options: ['$4,500', '$18,000', '$13,500', '$6,000'], answer: 0, explanation: 'Three of twelve months (Oct–Dec): $18,000 × 3/12 = $4,500. The remaining $13,500 is deferred income.' },
  { id: 'Q69', topic: 'Bank Rec — Statement Balance', q: 'The bank statement shows $2,750. Deposits not yet credited are $450 and unpresented cheques are $300. What is the cash book balance?', options: ['$2,900', '$2,600', '$3,500', '$2,450'], answer: 0, explanation: 'The cash book already includes the $450 deposit and has already deducted the $300 cheques: $2,750 + $450 − $300 = $2,900.' },
  { id: 'Q70', topic: 'Conceptual Framework', q: 'Which of these is an ASSUMPTION underlying the conceptual framework?', options: ['Going concern', 'Faithful representation', 'Comparability', 'Materiality'], answer: 0, explanation: 'Going concern, accruals and the reporting entity are assumptions. Faithful representation and comparability are qualitative characteristics; materiality is a constraint.' }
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

/**
 * The syllabus blueprint: every topic Section A examines, in bank order,
 * each with exactly two questions behind it. Every attempt draws one
 * question per topic, so coverage is identical from sitting to sitting
 * while the questions themselves change.
 */
export const SECTION_A_TOPICS: string[] = [...new Set(ACCA_EXAM_SECTION_A.map(q => q.topic))];

/** One question per blueprint topic — asserted in `exam-session.test.ts`. */
export const SECTION_A_PAPER_SIZE = SECTION_A_TOPICS.length;

/**
 * The paper as the browser may see it: marking key stripped, and — when
 * `sectionAIds` is given — only the questions actually handed out. A
 * retake must not be able to read the whole bank before sitting it.
 */
export function publicExamQuestions(sectionAIds?: readonly string[]) {
  const byId = new Map(ACCA_EXAM_SECTION_A.map(q => [q.id, q]));
  const sectionA = (sectionAIds
    ? sectionAIds.map(id => byId.get(id)).filter((q): q is SectionAQuestion => !!q)
    : ACCA_EXAM_SECTION_A
  ).map(({ answer: _a, explanation: _e, ...q }) => q);
  return {
    sectionA,
    sectionB: ACCA_EXAM_SECTION_B.map(({ expected: _x, working: _w, ...t }) => t),
    sectionBGroups: SECTION_B_GROUPS,
    maxScore: EXAM_MAX_SCORE,
    passMark: EXAM_PASS_MARK
  };
}

/**
 * Section B marks for the numeric worksheet — both MTQs are fixed for
 * every candidate, so only Section A varies between attempts.
 */
export function gradeSectionB(answersB: Record<string, number | string>): number {
  let score = 0;
  for (const t of ACCA_EXAM_SECTION_B) {
    const raw = answersB[t.id];
    if (raw === undefined || raw === null || raw === '') continue;
    const value = Number(raw);
    if (Number.isFinite(value) && Math.round(value) === t.expected) score += t.marks;
  }
  return score;
}

/** Worked solutions for a graded paper — Section A restricted to what was sat. */
export function solutionsFor(sectionAIds: readonly string[]) {
  const byId = new Map(ACCA_EXAM_SECTION_A.map(q => [q.id, q]));
  return {
    sectionA: sectionAIds
      .map(id => byId.get(id))
      .filter((q): q is SectionAQuestion => !!q)
      .map(q => ({ id: q.id, answer: q.answer, explanation: q.explanation })),
    sectionB: ACCA_EXAM_SECTION_B.map(t => ({ id: t.id, expected: t.expected, working: t.working }))
  };
}
