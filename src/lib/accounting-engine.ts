import { ACCT } from './account-codes';

/**
 * What an account is to the statements, beyond its code (F-14).
 *
 * The engine reads these instead of inferring relationships from code
 * arithmetic or account names, so a chart with non-sequential codes or
 * renamed accounts computes the same figures as one that does not.
 */
export type AccountRole =
  | 'SHARE_CAPITAL'
  | 'RETAINED_EARNINGS'
  | 'INVENTORY_CONTROL'
  | 'CASH';

export interface AccountDef {
  code: string;
  name: string;
  category: 'Asset' | 'Liability' | 'Equity' | 'Income' | 'Expense';
  subtype: string;
  normalSide: 'Dr' | 'Cr';
  openingDr: number;
  openingCr: number;
  /** On a contra account: the cost account it accumulates against. */
  accumOf?: string;
  /** The statement role this account plays, when it has one. */
  role?: AccountRole;
}

export interface JournalLineInput {
  accountCode: string;
  debit: number;
  credit: number;
}

export interface JournalEntryRecord {
  id: string;
  reference: string;
  date: string;
  description: string;
  sourceType: string;
  lines: JournalLineInput[];
  /** Set when a contra entry has cancelled this one. Never deleted. */
  reversedBy?: string | null;
  /** Set on a contra entry, pointing at the original it cancels. */
  reversalOf?: string | null;
}

export interface ComputedAccount extends AccountDef {
  entries: Array<{ reference: string; date: string; description: string; debit: number; credit: number }>;
  totalDr: number;
  totalCr: number;
  closingDr: number;
  closingCr: number;
  balance: number;
}

export interface FinancialStatements {
  revenue: number;
  cos: number;
  grossProfit: number;
  operatingExpenses: Array<{ code: string; name: string; amount: number }>;
  totalOpex: number;
  operatingProfit: number;
  investIncome: number;
  profitBeforeFinancing: number;
  financeCosts: number;
  /**
   * The gain or loss on disposal of a non-current asset (IAS 16.68).
   *
   * IFRS 18.47 gives the profit or loss five categories — operating,
   * investing, financing, income taxes and discontinued operations — and no
   * "other income and expenses" bucket. Disposing of an operating asset is
   * none of the last four, so the residual rule in IFRS 18.52 classifies it
   * as operating, which is why `operatingProfit` includes it. It still sits
   * below gross profit: that subtotal is struck before it.
   */
  otherIncome: number;
  /** IFRS 18: profit before income taxes. */
  profitBeforeIncomeTax: number;
  /** IFRS 18: income tax expense for the period. */
  incomeTaxExpense: number;
  netProfit: number;
  nonCurrentAssets: Array<{ name: string; cost: number; accumDep: number; nbv: number }>;
  totalNCA: number;
  currentAssets: Array<{ code: string; name: string; amount: number }>;
  totalCA: number;
  totalAssets: number;
  shareCapital: number;
  retainedEarningsOpen: number;
  retainedEarningsClose: number;
  /** IAS 16.39 reserve accumulated in other comprehensive income. */
  revaluationSurplus: number;
  totalEquity: number;
  nonCurrentLiabilities: Array<{ code: string; name: string; amount: number }>;
  totalNCL: number;
  currentLiabilities: Array<{ code: string; name: string; amount: number }>;
  totalCL: number;
  totalLiabilities: number;
  totalEquityAndLiabilities: number;
  isBalanced: boolean;
  ratios: {
    grossMargin: number;
    operatingMargin: number;
    roce: number;
    currentRatio: number;
    quickRatio: number;
    gearing: number;
  };
}

export interface BankFeedItem {
  id: string;
  date: string;
  description: string;
  reference: string;
  amount: number;
  status: 'UNMATCHED' | 'RECONCILED';
  matchedDocId?: string | null;
  matchedAccount?: string | null;
}

export interface OpenDocCandidate {
  id: string;
  type: 'INVOICE' | 'BILL';
  number: string;
  counterparty: string;
  totalAmount: number;
  status: 'OPEN' | 'PAID';
  /** Optional. Only used to break ties — the oldest open document settles first. */
  issueDate?: string;
  dueDate?: string;
}

export interface AutoMatchSuggestion {
  bankTxId: string;
  docId: string;
  docNumber: string;
  docType: 'INVOICE' | 'BILL';
  counterparty: string;
  confidence: 'EXACT' | 'HIGH';
  reason: string;
}

export function validateJournalBalance(lines: JournalLineInput[]): { valid: boolean; totalDr: number; totalCr: number; error?: string } {
  const cleaned = lines.filter(l => (l.debit || 0) > 0 || (l.credit || 0) > 0);
  if (cleaned.length < 2) {
    return { valid: false, totalDr: 0, totalCr: 0, error: 'A double-entry journal requires at least 2 active lines.' };
  }
  const totalDr = Math.round(cleaned.reduce((s, l) => s + Number(l.debit || 0), 0) * 100) / 100;
  const totalCr = Math.round(cleaned.reduce((s, l) => s + Number(l.credit || 0), 0) * 100) / 100;
  if (Math.abs(totalDr - totalCr) > 0.005) {
    return { valid: false, totalDr, totalCr, error: `Debits ($${totalDr.toFixed(2)}) must equal Credits ($${totalCr.toFixed(2)}).` };
  }
  return { valid: true, totalDr, totalCr };
}

export interface LedgerOptions {
  /**
   * Leave year-end closing entries out of the balances.
   *
   * Closing relocates the period's result into retained earnings; it does not
   * change it. The financial statements report performance *for the period*,
   * so they are built from the ledger before closing — otherwise a closed year
   * would show a nil profit and a nil cash flow. The statement of financial
   * position is identical either way, because retained earnings is presented
   * as the opening balance plus profit for the period.
   */
  excludeClosing?: boolean;
}

export function computeGeneralLedger(
  accounts: AccountDef[],
  journals: JournalEntryRecord[],
  options: LedgerOptions = {}
): Record<string, ComputedAccount> {
  const map: Record<string, ComputedAccount> = {};

  // Closing entries are excluded from the reporting view, and so is the contra
  // that reverses one: dropping the original while keeping its reversal would
  // credit the result to retained earnings twice.
  const excluded = new Set<string>();
  if (options.excludeClosing) {
    const closingIds = new Set(
      journals.filter(j => j.sourceType === 'CLOSING').map(j => j.id)
    );
    for (const j of journals) {
      if (j.sourceType === 'CLOSING') excluded.add(j.id);
      else if (j.reversalOf && closingIds.has(j.reversalOf)) excluded.add(j.id);
    }
  }

  for (const acc of accounts) {
    const entries: ComputedAccount['entries'] = [];
    if (acc.openingDr > 0) {
      entries.push({ reference: 'OPEN', date: '2025-01-01', description: 'Opening Balance b/f', debit: acc.openingDr, credit: 0 });
    }
    if (acc.openingCr > 0) {
      entries.push({ reference: 'OPEN', date: '2025-01-01', description: 'Opening Balance b/f', debit: 0, credit: acc.openingCr });
    }
    map[acc.code] = {
      ...acc,
      entries,
      totalDr: acc.openingDr,
      totalCr: acc.openingCr,
      closingDr: 0,
      closingCr: 0,
      balance: 0
    };
  }

  for (const j of journals) {
    if (excluded.has(j.id)) continue;
    for (const line of j.lines) {
      const target = map[line.accountCode];
      if (!target) {
        // This used to `continue`, silently dropping the line. A journal whose
        // lines partly vanish still *renders* — as a Statement of Financial
        // Position that is out by exactly the dropped amount, with no error
        // anywhere. The API rejects unknown codes on write, so reaching here
        // means stored data is corrupt and the statements cannot be trusted.
        throw new Error(
          `Journal "${j.reference}" (${j.date}) posts to unknown account code ` +
            `"${line.accountCode}". Every line must belong to the company's chart of accounts.`
        );
      }
      const dr = Number(line.debit || 0);
      const cr = Number(line.credit || 0);
      target.totalDr += dr;
      target.totalCr += cr;
      target.entries.push({ reference: j.reference, date: j.date, description: j.description, debit: dr, credit: cr });
    }
  }

  for (const acc of Object.values(map)) {
    const net = Math.round((acc.totalDr - acc.totalCr) * 100) / 100;
    acc.closingDr = net > 0 ? net : 0;
    acc.closingCr = net < 0 ? Math.abs(net) : 0;
    // `|| 0` normalises negative zero: a nil credit-balance account would
    // otherwise report -0, which fails strict equality checks downstream.
    acc.balance = (acc.normalSide === 'Dr' ? net : -net) || 0;
  }

  return map;
}

/** Sum an account's balance in its natural direction. */
const safeSum = (s: number, a: ComputedAccount): number => s + a.balance;

/**
 * Amount at which a current-asset account is presented.
 *
 * The allowance for doubtful debts is a contra current asset: it carries a
 * credit balance by nature, so its balance is presented as a *deduction*
 * from assets rather than an addition. The statement of financial position
 * and the working-capital walk in the cash flow statement must agree on
 * that, so they share this one helper instead of each guessing.
 */
export function currentAssetAmount(a: { subtype: string; balance: number }): number {
  return (a.subtype === 'CA_Contra' ? -a.balance : a.balance) || 0;
}

/** `2025-12-31` → `31 December 2025` — the statements' own date language. */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  return `${d} ${months[m - 1]} ${y}`;
}

/**
 * Which presentation a set of statements opens on (F-09).
 *
 * IFRS 18 applies to annual reporting periods beginning on or after
 * 1 January 2027; earlier application is permitted. So a year ended in
 * 2025 is an IAS 1 year by default — opening it on IFRS 18 without
 * saying so would teach that the standard already applies, and a learner
 * would carry the wrong effective date into the exam. The toggle still
 * offers both, because the syllabus examines IFRS 18 and seeing it early
 * is the point of the toggle; what changes is the default and the label.
 */
export type PresentationMode = 'ias1' | 'ifrs18';

export function defaultPresentationFor(fiscalYearEnd: string): PresentationMode {
  // The reporting period is the calendar year ending on this date — true
  // of every scenario the product ships — so IFRS 18 governs it once the
  // period reaches 1 January 2027, the date the standard applies from.
  return fiscalYearEnd >= '2027-01-01' ? 'ifrs18' : 'ias1';
}

/**
 * True when IFRS 18 is being shown for a period it does not yet apply to
 * — early adoption, which the standard permits and which an entity must
 * then disclose. The statement pack labels it rather than hiding it.
 */
export function isEarlyAdoption(fiscalYearEnd: string, mode: PresentationMode): boolean {
  return mode === 'ifrs18' && fiscalYearEnd < '2027-01-01';
}

/**
 * The disclosure itself, in the pack's own words: what IFRS 18 is doing
 * here, that early application is permitted, and what a real adopter
 * would disclose. Null when nothing needs saying.
 */
export function earlyAdoptionNote(fiscalYearEnd: string, mode: PresentationMode): string | null {
  if (!isEarlyAdoption(fiscalYearEnd, mode)) return null;
  return (
    `IFRS 18 applies to annual reporting periods beginning on or after 1 January 2027, so the year ended ` +
    `${longDate(fiscalYearEnd)} would normally be presented under IAS 1. This pack applies IFRS 18 early — ` +
    'the standard permits earlier application, and an entity that adopts early discloses that fact, the ' +
    'periods presented and the reason. Shown here as an illustrative early-adoption presentation for exam preparation.'
  );
}

export function computeFinancialStatements(ledger: Record<string, ComputedAccount>): FinancialStatements {
  const all = Object.values(ledger);

  const revenue = all.filter(a => a.subtype === 'OP_INC').reduce((s, a) => s + a.balance, 0);
  const cos = all.filter(a => a.subtype === 'COS').reduce((s, a) => s + a.balance, 0);
  const grossProfit = revenue - cos;

  const operatingExpenses = all
    .filter(a => a.subtype === 'OPEX')
    .map(a => ({ code: a.code, name: a.name, amount: a.balance }));
  const totalOpex = operatingExpenses.reduce((s, e) => s + e.amount, 0);

  // A gain or loss on disposing of an operating non-current asset is not
  // investing (the asset does not generate a return independently of the
  // business), not financing, not tax and not discontinued — so the residual
  // rule in IFRS 18.52 classifies it as operating. It therefore has to sit
  // above the operating profit subtotal, and profit or loss before financing
  // and income taxes (IFRS 18.71) picks it up through operating profit
  // rather than through a category of its own.
  const otherIncome = all.filter(a => a.subtype === 'OTHER').reduce(safeSum, 0);
  const operatingProfit = grossProfit - totalOpex + otherIncome;
  const investIncome = all.filter(a => a.subtype === 'INV_INC').reduce((s, a) => s + a.balance, 0);
  const profitBeforeFinancing = operatingProfit + investIncome;
  const financeCosts = all.filter(a => a.subtype === 'FIN').reduce(safeSum, 0);
  // The gap between these two subtotals is the financing category alone.
  const profitBeforeIncomeTax = profitBeforeFinancing - financeCosts;
  // IFRS 18 requires income tax to be presented as its own category between
  // profit before income taxes and profit for the period. Accounts with
  // subtype 'TAX' feed it; charts that carry no income tax account simply
  // report zero rather than omitting the category.
  const incomeTaxExpense = all.filter(a => a.subtype === 'TAX').reduce(safeSum, 0);
  const netProfit = profitBeforeIncomeTax - incomeTaxExpense;

  // The pairing is declared on the contra account (accumOf), never
  // inferred: code + 10 paired the right accounts only while every chart
  // happened to number them that way (F-14).
  const ncaCosts = all.filter(a => a.subtype === 'NCA');
  const nonCurrentAssets = ncaCosts.map(costAcc => {
    const accumAcc = all.find(a => a.subtype === 'NCA_Contra' && a.accumOf === costAcc.code);
    const accumDep = accumAcc ? accumAcc.balance : 0;
    return {
      name: costAcc.name.replace(/\s*-\s*Cost$/i, ''),
      cost: costAcc.balance,
      accumDep,
      nbv: costAcc.balance - accumDep
    };
  });
  const totalNCA = nonCurrentAssets.reduce((s, a) => s + a.nbv, 0);

  const currentAssets = all
    .filter(a => a.subtype === 'CA' || a.subtype === 'CA_Contra')
    .map(a => ({ code: a.code, name: a.name, amount: currentAssetAmount(a) }));
  const totalCA = currentAssets.reduce((s, a) => s + a.amount, 0);
  const totalAssets = totalNCA + totalCA;

  const shareCapital = all.find(a => a.role === 'SHARE_CAPITAL')?.balance ?? 0;
  const retainedEarningsOpen = all.find(a => a.role === 'RETAINED_EARNINGS')?.balance ?? 0;
  const retainedEarningsClose = retainedEarningsOpen + netProfit;
  // Revaluation surplus is equity accumulated in other comprehensive income,
  // not in retained earnings, so it is presented as its own component. Without
  // it the equation would stop balancing the moment an asset is revalued.
  const revaluationSurplus = all.filter(a => a.subtype === 'REVAL').reduce(safeSum, 0);
  const totalEquity = shareCapital + retainedEarningsClose + revaluationSurplus;

  const nonCurrentLiabilities = all
    .filter(a => a.subtype === 'NCL')
    .map(a => ({ code: a.code, name: a.name, amount: a.balance }));
  const totalNCL = nonCurrentLiabilities.reduce((s, l) => s + l.amount, 0);

  const currentLiabilities = all
    .filter(a => a.subtype === 'CL')
    .map(a => ({ code: a.code, name: a.name, amount: a.balance }));
  const totalCL = currentLiabilities.reduce((s, l) => s + l.amount, 0);

  const totalLiabilities = totalNCL + totalCL;
  const totalEquityAndLiabilities = totalEquity + totalLiabilities;
  const isBalanced = Math.abs(totalAssets - totalEquityAndLiabilities) < 0.01;

  const inventory = all.find(a => a.role === 'INVENTORY_CONTROL')?.balance ?? 0;
  const capEmployed = totalEquity + totalNCL;

  return {
    revenue,
    cos,
    grossProfit,
    operatingExpenses,
    totalOpex,
    operatingProfit,
    investIncome,
    profitBeforeFinancing,
    financeCosts,
    otherIncome,
    profitBeforeIncomeTax,
    incomeTaxExpense,
    netProfit,
    nonCurrentAssets,
    totalNCA,
    currentAssets,
    totalCA,
    totalAssets,
    shareCapital,
    retainedEarningsOpen,
    retainedEarningsClose,
    revaluationSurplus,
    totalEquity,
    nonCurrentLiabilities,
    totalNCL,
    currentLiabilities,
    totalCL,
    totalLiabilities,
    totalEquityAndLiabilities,
    isBalanced,
    ratios: {
      grossMargin: revenue > 0 ? (grossProfit / revenue) * 100 : 0,
      operatingMargin: revenue > 0 ? (operatingProfit / revenue) * 100 : 0,
      roce: capEmployed > 0 ? (operatingProfit / capEmployed) * 100 : 0,
      currentRatio: totalCL > 0 ? totalCA / totalCL : 0,
      quickRatio: totalCL > 0 ? (totalCA - inventory) / totalCL : 0,
      gearing: capEmployed > 0 ? (totalNCL / capEmployed) * 100 : 0
    }
  };
}

export function calculateAnnualDepreciation(asset: {
  cost: number;
  residualValue: number;
  usefulLifeYrs: number;
  method: 'STRAIGHT_LINE' | 'REDUCING_BALANCE';
  ratePercent: number;
  accumulatedDep: number;
}): number {
  const nbv = Math.max(0, asset.cost - asset.accumulatedDep);
  if (nbv <= asset.residualValue) return 0;

  let charge = 0;
  if (asset.method === 'STRAIGHT_LINE') {
    charge = (asset.cost - asset.residualValue) / Math.max(1, asset.usefulLifeYrs);
  } else {
    charge = nbv * (asset.ratePercent / 100);
  }
  const capped = Math.min(charge, nbv - asset.residualValue);
  return Math.round(capped * 100) / 100;
}

export function suggestBankFeedMatches(
  bankTransactions: BankFeedItem[],
  openDocs: OpenDocCandidate[]
): Record<string, AutoMatchSuggestion> {
  const suggestions: Record<string, AutoMatchSuggestion> = {};
  const openOnly = openDocs.filter(d => d.status === 'OPEN');

  for (const tx of bankTransactions) {
    if (tx.status === 'RECONCILED') continue;
    const isInflow = tx.amount > 0;
    const absAmt = Math.abs(tx.amount);
    const ref = tx.reference.trim().toLowerCase();
    const desc = tx.description.trim().toLowerCase();

    // Every document that could legitimately settle this line. This used to be
    // a bare `.find()` — "the first open document with the right total" — so
    // whenever two open invoices shared a total, the wrong one was reconciled
    // and marked PAID with no warning.
    const candidates = openOnly.filter(doc => {
      const sideMatches = (isInflow && doc.type === 'INVOICE') || (!isInflow && doc.type === 'BILL');
      return sideMatches && Math.abs(doc.totalAmount - absAmt) < 0.01;
    });
    if (candidates.length === 0) continue;

    const score = (doc: OpenDocCandidate): number => {
      const number = doc.number.trim().toLowerCase();
      const party = doc.counterparty.trim().toLowerCase();
      let s = 0;
      // Strongest evidence: the statement line quotes the document number.
      if (number && (ref.includes(number) || desc.includes(number))) s += 100;
      // Then: the counterparty is named in the narrative.
      if (party && (desc.includes(party) || ref.includes(party))) s += 60;
      else if (party.split(/\s+/).some(w => w.length > 3 && desc.includes(w))) s += 30;
      return s;
    };

    const ranked = [...candidates].sort((a, b) => {
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      // Equal evidence: settle the oldest document first (FIFO), then by
      // document number so the suggestion is deterministic across renders.
      if ((a.dueDate ?? '') !== (b.dueDate ?? '')) return (a.dueDate ?? '') < (b.dueDate ?? '') ? -1 : 1;
      if ((a.issueDate ?? '') !== (b.issueDate ?? '')) return (a.issueDate ?? '') < (b.issueDate ?? '') ? -1 : 1;
      return a.number.localeCompare(b.number);
    });

    const match = ranked[0];
    const exact = score(match) >= 100;

    suggestions[tx.id] = {
      bankTxId: tx.id,
      docId: match.id,
      docNumber: match.number,
      docType: match.type,
      counterparty: match.counterparty,
      confidence: exact ? 'EXACT' : 'HIGH',
      reason: exact
        ? `Exact amount ($${absAmt.toLocaleString()}) & reference match to ${match.number}`
        : `Matching ${match.type.toLowerCase()} amount ($${absAmt.toLocaleString()}) for ${match.counterparty}` +
          (ranked.length > 1 ? ` (${ranked.length} equal-amount candidates, oldest chosen)` : '')
    };
  }
  return suggestions;
}

/* ------------------------------------------------------------------ *
 * IAS 7 — Statement of cash flows
 * ------------------------------------------------------------------ */

export interface CashFlowLine {
  label: string;
  amount: number;
  /** Renders the line as a sub-total rather than a movement. */
  emphasis?: 'subtotal' | 'total';
  /**
   * Marks the line as an exception to investigate rather than a normal
   * part of the schedule — the operating section's unexplained remainder.
   * Orthogonal to `emphasis`: it is a movement, just one that should not
   * have been needed.
   */
  flagged?: boolean;
}

export interface CashFlowSection {
  id: 'OPERATING' | 'INVESTING' | 'FINANCING';
  title: string;
  lines: CashFlowLine[];
  subtotalLabel: string;
  subtotal: number;
}

export interface CashFlowStatement {
  sections: CashFlowSection[];
  openingCash: number;
  closingCash: number;
  netChange: number;
  /**
   * True when the three section subtotals add up to the movement in cash
   * over the period. Every cash-affecting journal is classified into exactly
   * one section, so this holds by construction — it exists as an explicit
   * check rather than an assumption.
   */
  isReconciled: boolean;
  /**
   * The operating section's unexplained remainder: cash the reconciliation
   * schedule above could not account for. Zero when the walk explains the
   * section. Not a balancing figure to trust — anything else is an
   * exception to investigate, and the line renders flagged.
   */
  residual: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * IAS 7.6 cash and cash equivalents.
 *
 * Recognised by role, not by name (F-14): matching /cash|bank/i against
 * account names stopped being safe the moment a chart could name its cash
 * account anything else — and returning no cash account empties the
 * statement of cash flows instead of failing loudly.
 */
function isCashAccount(a: { role?: AccountRole }): boolean {
  return a.role === 'CASH';
}

/** Opening balance restated in the account's natural direction. */
function naturalOpening(a: AccountDef): number {
  const net = a.openingDr - a.openingCr;
  return a.normalSide === 'Dr' ? net : -net;
}

type CashCategory = 'OPERATING' | 'INVESTING' | 'FINANCING';

/**
 * Route a cash-affecting journal to one of the three IAS 7 categories from
 * the accounts it touches on the non-cash side.
 *
 * IFRS 18's amendments to IAS 7 fix interest paid as Financing and interest
 * received as Investing, which is why FIN and INV_INC are tested here rather
 * than left to fall through to Operating.
 */
function classifyCashJournal(contraSubtypes: Set<string>): CashCategory {
  if (contraSubtypes.has('NCL') || contraSubtypes.has('EQ') || contraSubtypes.has('FIN')) return 'FINANCING';
  if (contraSubtypes.has('NCA') || contraSubtypes.has('NCA_Contra') || contraSubtypes.has('INV_INC')) return 'INVESTING';
  return 'OPERATING';
}

function cashFlowLabel(contraSubtypes: Set<string>, cashDelta: number): string {
  if (contraSubtypes.has('INV_INC')) return 'Interest received';
  if (contraSubtypes.has('FIN')) return 'Interest paid';
  if (contraSubtypes.has('EQ')) {
    return cashDelta > 0 ? 'Proceeds from issue of share capital' : 'Dividends and other equity distributions';
  }
  if (contraSubtypes.has('NCL')) {
    return cashDelta > 0 ? 'Proceeds from borrowings' : 'Repayment of borrowings';
  }
  return cashDelta > 0 ? 'Proceeds from disposal of non-current assets' : 'Purchase of non-current assets';
}

/** Presentation order for the two sections whose lines are built from journals. */
const INVESTING_ORDER = [
  'Interest received',
  'Purchase of non-current assets',
  'Proceeds from disposal of non-current assets'
];
const FINANCING_ORDER = [
  'Proceeds from issue of share capital',
  'Proceeds from borrowings',
  'Repayment of borrowings',
  'Dividends and other equity distributions',
  'Interest paid'
];

function orderedLines(bucket: Map<string, number>, order: string[]): CashFlowLine[] {
  const labels = [...order, ...[...bucket.keys()].filter(k => !order.includes(k))];
  return labels.filter(k => bucket.has(k)).map(k => ({ label: k, amount: bucket.get(k)! }));
}

/**
 * Build the IAS 7 statement of cash flows.
 *
 * The three section subtotals come from classifying every journal that moves
 * cash, which means they sum to the movement in cash by construction. The
 * operating section is then *presented* using the indirect method — starting
 * from operating profit, adding back the non-cash depreciation charge and
 * restating working capital — and any amount that presentation does not
 * explain is shown on its own line rather than being quietly absorbed.
 */
export function computeCashFlowStatement(
  ledger: Record<string, ComputedAccount>,
  journals: JournalEntryRecord[],
  statements: FinancialStatements
): CashFlowStatement {
  const all = Object.values(ledger);
  const cashAccounts = all.filter(isCashAccount);

  const openingCash = r2(cashAccounts.reduce((s, a) => s + naturalOpening(a), 0));
  const closingCash = r2(cashAccounts.reduce((s, a) => s + a.balance, 0));
  const netChange = r2(closingCash - openingCash);

  let operatingCash = 0;
  let taxesPaidCash = 0;
  const investing = new Map<string, number>();
  const financing = new Map<string, number>();

  // The share of the disposal result that never arrived as operating cash,
  // accumulated across journals. The walk deducts/adds it back by name
  // (IAS 7.20(b)–(c)) instead of letting the residual absorb it silently.
  let disposalResult = 0;

  for (const j of journals) {
    let cashDelta = 0;
    const contra = new Set<string>();
    // This journal's own movement on the disposal account: credit less
    // debit, so positive is a gain and negative a loss.
    let gainOnDisposal = 0;

    for (const line of j.lines) {
      const account = ledger[line.accountCode];
      // computeGeneralLedger throws on an unknown code before we get here;
      // skipping keeps this function total if it is ever called directly.
      if (!account) continue;
      const dr = Number(line.debit || 0);
      const cr = Number(line.credit || 0);
      if (isCashAccount(account)) cashDelta = r2(cashDelta + dr - cr);
      else contra.add(account.subtype);
      if (line.accountCode === ACCT.DISPOSAL_GAIN_LOSS) {
        gainOnDisposal = r2(gainOnDisposal + cr - dr);
      }
    }

    // No net movement of cash: an accrual, a depreciation charge, or a
    // transfer between two cash accounts.
    const hasCash = Math.abs(cashDelta) >= 0.005;
    const category = hasCash ? classifyCashJournal(contra) : 'OPERATING';

    // A gain/(loss) on the disposal account that did NOT arrive through an
    // operating cash journal is not operating profit's cash: a disposal's
    // proceeds are investing, and a revaluation or scrapping entry has no
    // cash at all. It still sits in operating profit through other income,
    // so the walk takes it back out below. The share that DID come in with
    // operating cash is real operating cash and stays where it is.
    if (gainOnDisposal !== 0 && (!hasCash || category !== 'OPERATING')) {
      disposalResult = r2(disposalResult + gainOnDisposal);
    }

    if (!hasCash) continue;

    if (category === 'OPERATING') {
      operatingCash = r2(operatingCash + cashDelta);
      if (contra.has('TAX')) taxesPaidCash = r2(taxesPaidCash + cashDelta);
      continue;
    }
    const bucket = category === 'INVESTING' ? investing : financing;
    const label = cashFlowLabel(contra, cashDelta);
    bucket.set(label, r2((bucket.get(label) ?? 0) + cashDelta));
  }

  // ---- Operating section, indirect method (IAS 7.20) ----
  const movement = (a: ComputedAccount) => r2(a.balance - naturalOpening(a));
  const movementOf = (accounts: ComputedAccount[]) => r2(accounts.reduce((s, a) => s + movement(a), 0));

  // A contra current asset is presented as a deduction, so its movement runs
  // the other way: an increase in the allowance reduces assets, and the
  // working-capital walk must see that reduction rather than a phantom rise.
  const assetMovement = (a: ComputedAccount) => {
    const m = movement(a);
    return a.subtype === 'CA_Contra' ? -m : m;
  };
  const assetMovementOf = (accounts: ComputedAccount[]) =>
    r2(accounts.reduce((s, a) => s + assetMovement(a), 0));

  const isNonCashCA = (a: ComputedAccount) =>
    (a.subtype === 'CA' || a.subtype === 'CA_Contra') && !isCashAccount(a);
  const receivables = all.filter(a => isNonCashCA(a) && /receiv|allowance|doubtful/i.test(a.name));
  const inventory = all.filter(a => isNonCashCA(a) && /inventor/i.test(a.name));
  const otherCA = all.filter(a => isNonCashCA(a) && !/receiv|allowance|doubtful|inventor/i.test(a.name));
  const payables = all.filter(a => a.subtype === 'CL' && /^trade payabl/i.test(a.name));
  const otherCL = all.filter(a => a.subtype === 'CL' && !/^trade payabl/i.test(a.name));

  // A rise in a current asset ties cash up; a rise in a current liability
  // releases it.
  const workingCapital = r2(
    -assetMovementOf(receivables) - assetMovementOf(inventory) - assetMovementOf(otherCA) +
    movementOf(payables) + movementOf(otherCL)
  );
  const depreciation = r2(ledger[ACCT.DEPRECIATION_EXPENSE]?.balance ?? 0);
  const taxesPaid = r2(taxesPaidCash);

  const operatingLines: CashFlowLine[] = [
    { label: 'Operating profit', amount: r2(statements.operatingProfit) }
  ];
  if (Math.abs(depreciation) >= 0.005) {
    operatingLines.push({ label: 'Depreciation and amortisation', amount: depreciation });
  }

  // IAS 7.20(b)–(c): gains on disposal are deducted from profit and losses
  // added back. This is the share of the disposal account that never came
  // in as operating cash (collected above), named on the schedule so a
  // student sees the required adjustment instead of a balancing figure
  // quietly carrying it.
  const disposalAdjustment = r2(-disposalResult);
  if (Math.abs(disposalAdjustment) >= 0.005) {
    operatingLines.push({
      label:
        disposalResult > 0
          ? 'Gain on disposal of non-current assets'
          : 'Loss on disposal of non-current assets',
      amount: disposalAdjustment
    });
  }

  const wcMovements: Array<[string, number]> = [
    ['(Increase)/decrease in trade receivables', r2(-assetMovementOf(receivables))],
    ['(Increase)/decrease in inventory', r2(-assetMovementOf(inventory))],
    ['(Increase)/decrease in other current assets', r2(-assetMovementOf(otherCA))],
    ['Increase/(decrease) in trade payables', r2(movementOf(payables))],
    ['Increase/(decrease) in other current liabilities', r2(movementOf(otherCL))]
  ];
  for (const [label, amount] of wcMovements) {
    if (Math.abs(amount) >= 0.005) operatingLines.push({ label, amount });
  }

  const cashGenerated = r2(statements.operatingProfit + depreciation + disposalAdjustment + workingCapital);
  operatingLines.push({ label: 'Cash generated from operations', amount: cashGenerated, emphasis: 'subtotal' });

  if (Math.abs(taxesPaid) >= 0.005) {
    operatingLines.push({ label: 'Income taxes paid', amount: taxesPaid });
  }

  // Anything the indirect-method walk above cannot explain — a cash payment
  // for something that never passed through operating profit or a working
  // capital account — is surfaced here so the section still adds up. Flagged,
  // not normalised: the schedule should explain the section, and a remainder
  // means an adjustment is missing. A plausible label is how a classification
  // error survives review.
  const residual = r2(operatingCash - r2(cashGenerated + taxesPaid));
  if (Math.abs(residual) >= 0.005) {
    operatingLines.push({ label: 'Other operating cash flows', amount: residual, flagged: true });
  }

  const sections: CashFlowSection[] = [
    {
      id: 'OPERATING',
      title: 'Cash flows from operating activities',
      lines: operatingLines,
      subtotalLabel: 'Net cash from operating activities',
      subtotal: r2(operatingCash)
    },
    {
      id: 'INVESTING',
      title: 'Cash flows from investing activities',
      lines: orderedLines(investing, INVESTING_ORDER),
      subtotalLabel: 'Net cash used in investing activities',
      subtotal: r2([...investing.values()].reduce((s, v) => s + v, 0))
    },
    {
      id: 'FINANCING',
      title: 'Cash flows from financing activities',
      lines: orderedLines(financing, FINANCING_ORDER),
      subtotalLabel: 'Net cash from financing activities',
      subtotal: r2([...financing.values()].reduce((s, v) => s + v, 0))
    }
  ];

  const subtotalSum = r2(sections.reduce((s, sec) => s + sec.subtotal, 0));

  return {
    sections,
    openingCash,
    closingCash,
    netChange,
    residual,
    isReconciled: Math.abs(subtotalSum - netChange) < 0.01
  };
}
