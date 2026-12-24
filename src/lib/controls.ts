/**
 * Controls an auditor actually tests.
 *
 * Four checks that catch the mistakes a trial balance cannot: a subsidiary
 * ledger that does not tie to its control account, a cash book that does not
 * agree with the bank, a tax return that does not agree with the tax payable
 * account, and postings that are individually balanced but wrong.
 *
 * Everything here is computed from balances and documents rather than typed
 * in, so a check either passes or it does not — there is no third state in
 * which a control looks satisfied because somebody filled in the number they
 * expected to see.
 */

import type { AccountDef, JournalEntryRecord } from './accounting-engine';
import { computeGeneralLedger } from './accounting-engine';
import { r2 } from './period-end';
import { DOCUMENT_TYPES } from './source-documents';
import type { DocumentType } from './source-documents';

// ---------------------------------------------------------------------------
// 1. Subsidiary ledger to control account
// ---------------------------------------------------------------------------

export interface SubLedgerItem {
  label: string;
  balance: number;
}

export interface ControlAccountTieOut {
  controlAccountCode: string;
  controlAccountName: string;
  /** Balance brought forward, which belongs to the listing but to no document. */
  openingBalance: number;
  /** Closing balance of the control account in its natural direction. */
  ledgerBalance: number;
  /** Individual customer or supplier balances. */
  items: SubLedgerItem[];
  /** Total of the named balances alone. */
  documentTotal: number;
  /** What the whole listing, opening balance included, comes to. */
  listingTotal: number;
  difference: number;
  agrees: boolean;
}

/**
 * Tie a subsidiary ledger to its control account.
 *
 * The opening balance is part of the listing even though no live document
 * explains it — a receivables ledger printed today includes balances brought
 * forward from before this period's invoices existed. Leaving it out would
 * report a difference that is not an error at all.
 */
export function computeControlAccountTieOut(input: {
  controlAccountCode: string;
  controlAccountName: string;
  openingBalance: number;
  ledgerBalance: number;
  items: SubLedgerItem[];
  tolerance?: number;
}): ControlAccountTieOut {
  const items = input.items.map(i => ({ label: i.label, balance: r2(i.balance) }));
  const documentTotal = r2(items.reduce((sum, i) => sum + i.balance, 0));
  const listingTotal = r2(input.openingBalance + documentTotal);
  const difference = r2(input.ledgerBalance - listingTotal);

  return {
    controlAccountCode: input.controlAccountCode,
    controlAccountName: input.controlAccountName,
    openingBalance: r2(input.openingBalance),
    ledgerBalance: r2(input.ledgerBalance),
    items,
    documentTotal,
    listingTotal,
    difference,
    agrees: Math.abs(difference) <= (input.tolerance ?? 0.005)
  };
}

/**
 * Aggregate open documents of one type into the named balances a subsidiary
 * ledger shows.
 *
 * Paid documents drop out — the control account was credited for them when
 * they were settled, so keeping them in the listing would create a
 * difference that does not exist.
 *
 * A credit or debit note is the opposite: it *reduces* the balance, and it
 * has to, because the journal it posted already moved the control account.
 * Leaving notes out of the listing while the control account includes them
 * is the one way this check can pass for the wrong reason — the two sides
 * would disagree by exactly the value handed back.
 */
export function documentSubLedger(
  documents: Array<{
    type: DocumentType;
    counterparty: string;
    totalAmount: number;
    status: string;
  }>,
  wanted: 'INVOICE' | 'BILL'
): SubLedgerItem[] {
  const reverses: DocumentType = wanted === 'INVOICE' ? 'CREDIT_NOTE' : 'DEBIT_NOTE';
  const totals = new Map<string, number>();
  for (const doc of documents) {
    const sign = doc.type === wanted ? 1 : doc.type === reverses ? -1 : 0;
    if (sign === 0) continue;
    // Only originals are settled by cash. A note is never "paid" — it is
    // applied — so it always counts, even against a document that has
    // already been settled, where the remainder is a refund due back.
    if (sign === 1 && doc.status !== 'OPEN') continue;
    totals.set(doc.counterparty, r2((totals.get(doc.counterparty) ?? 0) + sign * doc.totalAmount));
  }
  return [...totals.entries()]
    .map(([label, balance]) => ({ label, balance }))
    .sort((a, b) => b.balance - a.balance || a.label.localeCompare(b.label));
}

// ---------------------------------------------------------------------------
// 2. Bank reconciliation
// ---------------------------------------------------------------------------

export type BankRecSide = 'STATEMENT' | 'CASH_BOOK';

export type BankRecKind =
  | 'LODGE'
  | 'UNPRESENTED'
  | 'BANK_CREDIT'
  | 'BANK_CHARGE'
  | 'BOOK_ERROR';

export const BANK_REC_KINDS: Record<
  BankRecKind,
  { side: BankRecSide; label: string; explanation: string; defaultSign: 1 | -1 }
> = {
  LODGE: {
    side: 'STATEMENT',
    label: 'Lodgement in transit',
    explanation: 'Recorded as received in the cash book, but the bank has not credited it yet.',
    defaultSign: 1
  },
  UNPRESENTED: {
    side: 'STATEMENT',
    label: 'Unpresented payment',
    explanation: 'Recorded as paid in the cash book, but the cheque has not cleared.',
    defaultSign: -1
  },
  BANK_CREDIT: {
    side: 'CASH_BOOK',
    label: 'Bank credit not recorded',
    explanation: 'The bank has received it; the books have not been told.',
    defaultSign: 1
  },
  BANK_CHARGE: {
    side: 'CASH_BOOK',
    label: 'Bank charge not recorded',
    explanation: 'The bank has taken it; the books have not been told.',
    defaultSign: -1
  },
  BOOK_ERROR: {
    side: 'CASH_BOOK',
    label: 'Cash book error',
    explanation: 'The cash book itself is wrong and has to be corrected.',
    defaultSign: 1
  }
};

export interface BankReconciliationItem {
  id: string;
  description: string;
  /** Signed: positive increases the balance of the side it belongs to. */
  amount: number;
  kind: BankRecKind;
}

/**
 * Build a reconciling item with the sign its kind requires.
 *
 * Reconciling items are entered as amounts of money; which way they move the
 * balance follows from what kind of item they are. Making the caller supply
 * the sign as well invites a lodgement entered as a deduction, which then
 * "reconciles" for the wrong reason. A cash book error is the exception: it
 * is a correction, so its own sign says which way the cash book was wrong.
 */
export function bankRecItem(
  kind: BankRecKind,
  id: string,
  description: string,
  amount: number
): BankReconciliationItem {
  const magnitude =
    kind === 'BOOK_ERROR' ? r2(amount) : r2(Math.abs(amount) * BANK_REC_KINDS[kind].defaultSign);
  return { id, description, kind, amount: magnitude };
}

export interface BankReconciliationResult {
  cashBookBalance: number;
  statementBalance: number;
  items: BankReconciliationItem[];
  statementSideTotal: number;
  cashBookSideTotal: number;
  /** What the bank statement balance becomes once timing items are added. */
  adjustedStatement: number;
  /** What the cash book becomes once unrecorded items are posted. */
  adjustedCashBook: number;
  difference: number;
  agrees: boolean;
}

/**
 * Reconcile the cash book to the bank statement.
 *
 * Each item belongs to exactly one side. Timing differences — lodgements in
 * transit and unpresented payments — move the bank statement, because the
 * books are already right and the bank has yet to catch up. Items the bank
 * has processed but the books have not move the cash book, because here the
 * bank is right and the books are behind.
 */
export function buildBankReconciliation(input: {
  cashBookBalance: number;
  statementBalance: number;
  items: BankReconciliationItem[];
  tolerance?: number;
}): BankReconciliationResult {
  let statementSideTotal = 0;
  let cashBookSideTotal = 0;

  for (const item of input.items) {
    const side = BANK_REC_KINDS[item.kind].side;
    if (side === 'STATEMENT') statementSideTotal = r2(statementSideTotal + item.amount);
    else cashBookSideTotal = r2(cashBookSideTotal + item.amount);
  }

  const adjustedStatement = r2(input.statementBalance + statementSideTotal);
  const adjustedCashBook = r2(input.cashBookBalance + cashBookSideTotal);
  const difference = r2(adjustedStatement - adjustedCashBook);

  return {
    cashBookBalance: r2(input.cashBookBalance),
    statementBalance: r2(input.statementBalance),
    items: input.items,
    statementSideTotal,
    cashBookSideTotal,
    adjustedStatement,
    adjustedCashBook,
    difference,
    agrees: Math.abs(difference) <= (input.tolerance ?? 0.005)
  };
}

// ---------------------------------------------------------------------------
// 3. Sales tax return
// ---------------------------------------------------------------------------

export interface SalesTaxReturn {
  /** Output tax charged on sales invoices during the period. */
  outputTax: number;
  /** Tax charged on supplier bills — capitalised here, so never deducted. */
  inputTaxCapitalised: number;
  /** Output tax less recoverable input tax. Input tax is nil under US sales tax. */
  taxDue: number;
  openingBalance: number;
  amountsRemitted: number;
  /** What the Sales Tax Payable account ought to hold. */
  expectedControlBalance: number;
  controlAccountBalance: number;
  difference: number;
  agrees: boolean;
  basis: string;
}

const SALES_TAX_BASIS =
  'US sales tax is not a VAT regime: tax charged by a supplier is not recoverable, so it is ' +
  'capitalised into the cost of the purchase rather than debited back to Sales Tax Payable. ' +
  'Only output tax on sales is owed to the authority.';

/**
 * Documents whose entries have not reached the general ledger.
 *
 * A sales tax return is prepared from the sales made, not from the sales
 * somebody remembered to post. A document with no matching journal is
 * therefore a real difference between the return and the control account,
 * and naming the document explains the difference better than the number on
 * its own.
 */
export function unpostedDocuments<T extends { type: DocumentType; number: string }>(
  documents: T[],
  journals: JournalEntryRecord[]
): T[] {
  const kinds = new Set<string>(DOCUMENT_TYPES);
  const posted = new Set(
    journals.filter(j => kinds.has(j.sourceType)).map(j => `${j.sourceType}|${j.reference}`)
  );
  return documents.filter(d => !posted.has(`${d.type}|${d.number}`));
}

/**
 * Split a document list into output tax on sales and capitalised tax on
 * purchases.
 *
 * A sales return hands the output tax back, because the tax was computed on
 * a sale that no longer stands — and a purchase return takes the
 * capitalised input tax back out of the expense for the same reason. Netting
 * them off here is what makes the return agree with the control account
 * once returns exist; ignoring a credit note would leave the return
 * overstating what is owed and nobody able to say why.
 */
export function outputTaxFromDocuments(
  documents: Array<{ type: DocumentType; taxAmount: number }>
): { outputTax: number; inputTaxCapitalised: number } {
  let outputTax = 0;
  let inputTaxCapitalised = 0;
  for (const doc of documents) {
    const tax = r2(doc.taxAmount || 0);
    if (doc.type === 'INVOICE') outputTax = r2(outputTax + tax);
    else if (doc.type === 'CREDIT_NOTE') outputTax = r2(outputTax - tax);
    else if (doc.type === 'BILL') inputTaxCapitalised = r2(inputTaxCapitalised + tax);
    else inputTaxCapitalised = r2(inputTaxCapitalised - tax);
  }
  return { outputTax, inputTaxCapitalised };
}

/**
 * Reconcile a sales tax return to the Sales Tax Payable control account.
 *
 * The return says what is owed; the control account says what the books say
 * is owed. They are two independent answers to the same question, so a
 * difference means one of them is wrong — which is the whole reason to run
 * both and compare.
 */
export function computeSalesTaxReturn(input: {
  openingBalance: number;
  outputTax: number;
  inputTaxCapitalised: number;
  amountsRemitted: number;
  controlAccountBalance: number;
  tolerance?: number;
}): SalesTaxReturn {
  const outputTax = r2(input.outputTax);
  const taxDue = r2(outputTax);
  const expectedControlBalance = r2(input.openingBalance + outputTax - input.amountsRemitted);
  const difference = r2(input.controlAccountBalance - expectedControlBalance);

  return {
    outputTax,
    inputTaxCapitalised: r2(input.inputTaxCapitalised),
    taxDue,
    openingBalance: r2(input.openingBalance),
    amountsRemitted: r2(input.amountsRemitted),
    expectedControlBalance,
    controlAccountBalance: r2(input.controlAccountBalance),
    difference,
    agrees: Math.abs(difference) <= (input.tolerance ?? 0.005),
    basis: SALES_TAX_BASIS
  };
}

// ---------------------------------------------------------------------------
// 4. Errors and the suspense account
// ---------------------------------------------------------------------------

export type ErrorType =
  | 'OMISSION'
  | 'COMMISSION'
  | 'PRINCIPLE'
  | 'COMPENSATING'
  | 'ORIGINAL_ENTRY';

export interface ErrorTypeDetail {
  id: ErrorType;
  name: string;
  definition: string;
  /**
   * Whether the trial balance still agrees with the error in place. It does
   * for all five — that is the lesson. A trial balance proves only that
   * debits equal credits, never that they were posted to the right places.
   */
  trialBalanceAgrees: boolean;
  howToSpot: string;
}

export const ERROR_TYPES: ErrorTypeDetail[] = [
  {
    id: 'OMISSION',
    name: 'Error of omission',
    definition: 'The transaction is not recorded at all, on either side.',
    trialBalanceAgrees: true,
    howToSpot:
      'Agree the bank statement and the sales and purchase day books to the ledger. Anything on the source document with no corresponding entry was never posted.'
  },
  {
    id: 'COMMISSION',
    name: 'Error of commission',
    definition: 'Posted to the wrong account, but within the same class — an electricity bill charged to telephone.',
    trialBalanceAgrees: true,
    howToSpot:
      'Read the account descriptions behind an unusual balance. Both accounts are expenses, so the totals still agree and only the analysis is wrong.'
  },
  {
    id: 'PRINCIPLE',
    name: 'Error of principle',
    definition: 'Posted to the wrong class altogether — repairs charged to an asset account instead of an expense.',
    trialBalanceAgrees: true,
    howToSpot:
      'Compare the balance sheet and income statement effect. Capitalising a repair overstates assets and overstates profit, because the expense that should have been charged is missing — while the trial balance stays in agreement.'
  },
  {
    id: 'COMPENSATING',
    name: 'Compensating error',
    definition: 'Two errors of equal size in different places that cancel each other in the totals.',
    trialBalanceAgrees: true,
    howToSpot:
      'Look for two accounts that are both wrong by the same amount. The totals agree, so only a detailed account-by-account check finds them.'
  },
  {
    id: 'ORIGINAL_ENTRY',
    name: 'Error of original entry',
    definition: 'A wrong figure used in the first place, posted to both sides — $1,240 recorded as $1,420.',
    trialBalanceAgrees: true,
    howToSpot:
      'Cast the subsidiary ledgers and compare their totals with the control accounts. Both sides of the entry are wrong by the same amount, so the trial balance cannot see it.'
  }
];

export interface ErrorLab {
  accounts: AccountDef[];
  /** The journals exactly as they should have been posted. */
  correct: JournalEntryRecord[];
}

export interface SuspectAccount {
  accountCode: string;
  name: string;
  /** What the error did to this account's balance. */
  effect: string;
}

export interface ErrorInjection {
  type: ErrorType;
  detail: ErrorTypeDetail;
  /** The journals as posted, with the error in place. */
  posted: JournalEntryRecord[];
  /** Accounts whose balances the error distorts. */
  suspectAccounts: SuspectAccount[];
  diagnosis: string;
  /** Difference the error leaves between total debits and total credits. */
  suspenseAmount: number;
  trialBalanceAgrees: boolean;
}

/**
 * A small self-contained ledger for demonstrating errors.
 *
 * The error lab runs on its own books rather than the company's: injecting a
 * deliberate mistake into a real set of accounts would make every control in
 * this file report a genuine failure, and would knock the internship missions
 * off their expected balances. Journals here are never posted anywhere.
 */
export function buildErrorLab(): ErrorLab {
  const accounts: AccountDef[] = [
    { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 8000, openingCr: 0 },
    { code: '1210', name: 'Trade Receivables', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 6000, openingCr: 0 },
    { code: '1120', name: 'Fixtures & Fittings', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
    { code: '1900', name: 'Suspense', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
    { code: '2100', name: 'Trade Payables', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 2000 },
    { code: '4000', name: 'Sales Revenue', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 15000 },
    { code: '5100', name: 'Salaries & Wages', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 3000, openingCr: 0 },
    { code: '5300', name: 'Utilities & Store Ops', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 }
  ];

  const correct: JournalEntryRecord[] = [
    {
      id: 'lab-1',
      reference: 'RCPT-01',
      date: '2025-12-15',
      description: 'Receipt from a credit customer',
      sourceType: 'MANUAL',
      lines: [
        { accountCode: '1200', debit: 5000, credit: 0 },
        { accountCode: '1210', debit: 0, credit: 5000 }
      ]
    },
    {
      id: 'lab-2',
      reference: 'BILL-UTIL',
      date: '2025-12-18',
      description: 'December utilities bill',
      sourceType: 'MANUAL',
      lines: [
        { accountCode: '5300', debit: 1240, credit: 0 },
        { accountCode: '1200', debit: 0, credit: 1240 }
      ]
    },
    {
      id: 'lab-3',
      reference: 'PAYROLL',
      date: '2025-12-20',
      description: 'December payroll',
      sourceType: 'MANUAL',
      lines: [
        { accountCode: '5100', debit: 3000, credit: 0 },
        { accountCode: '1200', debit: 0, credit: 3000 }
      ]
    },
    {
      id: 'lab-4',
      reference: 'INV-01',
      date: '2025-12-22',
      description: 'Credit sale',
      sourceType: 'MANUAL',
      lines: [
        { accountCode: '1210', debit: 2500, credit: 0 },
        { accountCode: '4000', debit: 0, credit: 2500 }
      ]
    }
  ];

  return { accounts, correct };
}

/** Total debits less total credits across a set of journals. */
export function trialBalanceDifference(journals: JournalEntryRecord[]): number {
  let debits = 0;
  let credits = 0;
  for (const journal of journals) {
    for (const line of journal.lines) {
      debits += Number(line.debit || 0);
      credits += Number(line.credit || 0);
    }
  }
  return r2(debits - credits);
}

function balancesOf(
  accounts: AccountDef[],
  journals: JournalEntryRecord[]
): Record<string, number> {
  try {
    const ledger = computeGeneralLedger(accounts, journals);
    return Object.fromEntries(Object.entries(ledger).map(([code, acc]) => [code, acc.balance]));
  } catch {
    // A journal posting to a code outside the chart throws by design; a broken
    // lab should degrade to "nothing to report" rather than crash the panel.
    return {};
  }
}

function withAmount(journal: JournalEntryRecord, amount: number): JournalEntryRecord {
  return {
    ...journal,
    lines: journal.lines.map(line => ({
      ...line,
      debit: line.debit > 0 ? amount : line.debit,
      credit: line.credit > 0 ? amount : line.credit
    }))
  };
}

function withDebitAccount(journal: JournalEntryRecord, accountCode: string): JournalEntryRecord {
  return {
    ...journal,
    lines: journal.lines.map(line => (line.debit > 0 ? { ...line, accountCode } : line))
  };
}

/**
 * Post the error into the lab and report what it does.
 *
 * The suspects are found by computing both ledgers and comparing balances —
 * not by asserting which accounts the error touches. That way the report
 * stays correct if the lab changes, and an error that disturbs an account
 * nobody expected shows up anyway.
 */
export function injectError(type: ErrorType, lab: ErrorLab): ErrorInjection {
  const detail = ERROR_TYPES.find(d => d.id === type);
  if (!detail) throw new Error(`Unknown error type ${type}.`);

  let posted: JournalEntryRecord[];

  switch (type) {
    case 'OMISSION':
      // The utilities bill never reaches the books at all.
      posted = lab.correct.filter(j => j.reference !== 'BILL-UTIL');
      break;

    case 'COMMISSION':
      // Right class, wrong account: an expense charged to another expense.
      posted = lab.correct.map(j =>
        j.reference === 'BILL-UTIL' ? withDebitAccount(j, '5100') : j
      );
      break;

    case 'PRINCIPLE':
      // Wrong class: an expense capitalised as an asset.
      posted = lab.correct.map(j =>
        j.reference === 'BILL-UTIL' ? withDebitAccount(j, '1120') : j
      );
      break;

    case 'ORIGINAL_ENTRY':
      // $1,240 transposed to $1,420 on both sides of the same entry.
      posted = lab.correct.map(j =>
        j.reference === 'BILL-UTIL' ? withAmount(j, 1420) : j
      );
      break;

    case 'COMPENSATING':
      // Two misstatements of $100 in opposite directions: totals unaffected,
      // four accounts wrong.
      posted = lab.correct.map(j => {
        if (j.reference === 'BILL-UTIL') return withAmount(j, 1340);
        if (j.reference === 'INV-01') return withAmount(j, 2400);
        return j;
      });
      break;
  }

  const correctBalances = balancesOf(lab.accounts, lab.correct);
  const postedBalances = balancesOf(lab.accounts, posted);

  const suspectAccounts: SuspectAccount[] = [];
  for (const account of lab.accounts) {
    const before = correctBalances[account.code];
    const after = postedBalances[account.code];
    if (before === undefined || after === undefined) continue;
    const drift = r2(after - before);
    if (drift === 0) continue;
    suspectAccounts.push({
      accountCode: account.code,
      name: account.name,
      effect: `${drift > 0 ? 'overstated' : 'understated'} by $${Math.abs(drift).toLocaleString('en-US')}`
    });
  }

  const suspenseAmount = r2(
    trialBalanceDifference(posted) - trialBalanceDifference(lab.correct)
  );

  return {
    type,
    detail,
    posted,
    suspectAccounts,
    diagnosis: detail.definition,
    suspenseAmount,
    trialBalanceAgrees: Math.abs(suspenseAmount) <= 0.005
  };
}

// ---------------------------------------------------------------------------
// Suspense
// ---------------------------------------------------------------------------

/** Balance sitting in the suspense account, in its natural direction. */
export function suspenseBalance(
  accounts: AccountDef[],
  journals: JournalEntryRecord[],
  accountCode = '1900'
): number {
  const balances = balancesOf(accounts, journals);
  return balances[accountCode] ?? 0;
}

/**
 * Record only one side of a transaction.
 *
 * This is the case a suspense account exists for: total debits and total
 * credits no longer agree, and the difference has nowhere to go. None of the
 * five classic errors does this — each keeps the trial balance in agreement,
 * which is exactly why a balanced trial balance proves less than it appears
 * to. The entry is deliberately unbalanced and is never posted to a company;
 * it is the lab's demonstration.
 */
export function buildOneSidedJournal(input: {
  reference: string;
  date: string;
  description: string;
  accountCode: string;
  amount: number;
}): JournalEntryRecord {
  const amount = Math.abs(input.amount);
  if (amount <= 0) throw new Error('A one-sided posting needs an amount.');
  return {
    id: `suspense-${Date.now()}`,
    reference: input.reference,
    date: input.date,
    description: input.description,
    sourceType: 'MANUAL',
    lines: [{ accountCode: input.accountCode, debit: amount, credit: 0 }]
  };
}

/**
 * Balance a trial difference by parking it in suspense.
 *
 * One side of a transaction was posted and the other was not, so the
 * difference has nowhere else to go. Parking it makes the books agree again
 * without pretending the transaction has been found — suspense is a holding
 * place, not a correction.
 */
export function buildSuspenseParkingJournal(input: {
  reference: string;
  date: string;
  /** Total debits less total credits. Positive means a credit is missing. */
  difference: number;
  suspenseAccountCode: string;
}): JournalEntryRecord | null {
  const difference = r2(input.difference);
  if (Math.abs(difference) <= 0.005) return null;

  const amount = Math.abs(difference);
  const debitsExceed = difference > 0;

  return {
    id: `park-${Date.now()}`,
    reference: input.reference,
    date: input.date,
    description:
      `Trial balance difference of $${amount.toLocaleString('en-US')} parked in suspense pending investigation`,
    sourceType: 'MANUAL',
    lines: debitsExceed
      ? [
          { accountCode: input.suspenseAccountCode, debit: 0, credit: amount }
        ]
      : [
          { accountCode: input.suspenseAccountCode, debit: amount, credit: 0 }
        ]
  };
}

/**
 * Take suspense back to nil once the difference has been traced to the
 * account it belongs in.
 */
export function buildSuspenseClearingJournal(input: {
  reference: string;
  date: string;
  /** Balance in the suspense account in its natural direction. */
  suspenseBalance: number;
  suspenseAccountCode: string;
  /** Where the difference actually belongs once it has been found. */
  offsetAccountCode: string;
}): JournalEntryRecord | null {
  const balance = r2(input.suspenseBalance);
  if (Math.abs(balance) <= 0.005) return null;

  const amount = Math.abs(balance);
  const suspenseIsDebit = balance > 0;

  return {
    id: `clear-${Date.now()}`,
    reference: input.reference,
    date: input.date,
    description:
      `Suspense cleared — difference of $${amount.toLocaleString('en-US')} traced to ` +
      input.offsetAccountCode,
    sourceType: 'MANUAL',
    lines: suspenseIsDebit
      ? [
          { accountCode: input.offsetAccountCode, debit: amount, credit: 0 },
          { accountCode: input.suspenseAccountCode, debit: 0, credit: amount }
        ]
      : [
          { accountCode: input.suspenseAccountCode, debit: amount, credit: 0 },
          { accountCode: input.offsetAccountCode, debit: 0, credit: amount }
        ]
  };
}
