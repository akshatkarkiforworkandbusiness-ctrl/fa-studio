/**
 * Source documents and the double entry each one posts.
 *
 * There were two copies of this logic: the invoices API route built its
 * lines server-side, and the guest path in `AppShell` rebuilt them from
 * hard-coded account codes. They agreed by coincidence — and when credit
 * notes arrived there would have been three. One builder, used by both
 * paths, means the guest sandbox and a signed-in account cannot post the
 * same button differently.
 *
 * Four documents, two cycles, and each credit note is the exact mirror of
 * the document it reverses:
 *
 *   Sales invoice   Dr Receivables        Cr Revenue · Cr Sales Tax
 *   Credit note     Dr Revenue · Dr Sales Tax        Cr Receivables
 *
 *   Supplier bill   Dr Expense            Cr Payables
 *   Debit note      Dr Payables           Cr Expense
 *
 * A sales return has to give the output tax back — the tax was never owed,
 * because the sale that generated it did not happen — and a purchase return
 * has to take the capitalised input tax back out of the expense, because
 * the same USD ledger capitalises it rather than clearing it (unlike VAT).
 * Getting either backwards silently misstates the sales tax return, which
 * is why `controls.ts` nets credit notes against output tax rather than
 * ignoring them.
 */
import { ACCT } from './account-codes';
import { r2 } from './period-end';

export type DocumentType = 'INVOICE' | 'BILL' | 'CREDIT_NOTE' | 'DEBIT_NOTE';

/** The four types, in the order a cycle runs through them. */
export const DOCUMENT_TYPES: readonly DocumentType[] = [
  'INVOICE',
  'BILL',
  'CREDIT_NOTE',
  'DEBIT_NOTE'
];

export function isCreditNote(type: string): boolean {
  return type === 'CREDIT_NOTE';
}

export function isDebitNote(type: string): boolean {
  return type === 'DEBIT_NOTE';
}

/** A document that reduces another one rather than creating an obligation. */
export function isReversal(type: string): boolean {
  return isCreditNote(type) || isDebitNote(type);
}

export interface DocumentAmounts {
  netAmount: number;
  taxRate: number;
  taxAmount: number;
  totalAmount: number;
}

export interface DocumentLine {
  accountCode: string;
  debit: number;
  credit: number;
}

/**
 * Strike the totals for a document.
 *
 * Tax is computed on the net figure and rounded once, so the two paths that
 * call this cannot end up a cent apart — the guest path used to round
 * inline while the route used `round2`.
 */
export function documentAmounts(netAmount: number, taxRate: number): DocumentAmounts {
  const net = r2(netAmount);
  const rate = r2(taxRate);
  const taxAmount = r2((net * rate) / 100);
  return { netAmount: net, taxRate: rate, taxAmount, totalAmount: r2(net + taxAmount) };
}

/**
 * The double entry for a document.
 *
 * `accountCode` is the revenue account on the sales side and the expense
 * account on the purchase side — the same account on the original and on
 * the note that reverses it, so the two cancel to nil when a return is
 * matched against its invoice.
 */
export function buildDocumentJournal(
  type: DocumentType,
  amounts: DocumentAmounts,
  accountCode: string
): DocumentLine[] {
  const { netAmount, taxAmount, totalAmount } = amounts;

  switch (type) {
    case 'INVOICE':
      return [
        { accountCode: ACCT.RECEIVABLES, debit: totalAmount, credit: 0 },
        { accountCode, debit: 0, credit: netAmount },
        ...(taxAmount > 0 ? [{ accountCode: ACCT.SALES_TAX, debit: 0, credit: taxAmount }] : [])
      ];
    case 'CREDIT_NOTE':
      return [
        { accountCode, debit: netAmount, credit: 0 },
        ...(taxAmount > 0 ? [{ accountCode: ACCT.SALES_TAX, debit: taxAmount, credit: 0 }] : []),
        { accountCode: ACCT.RECEIVABLES, debit: 0, credit: totalAmount }
      ];
    case 'BILL':
      return [
        { accountCode, debit: totalAmount, credit: 0 },
        { accountCode: ACCT.PAYABLES, debit: 0, credit: totalAmount }
      ];
    case 'DEBIT_NOTE':
      return [
        { accountCode: ACCT.PAYABLES, debit: totalAmount, credit: 0 },
        { accountCode, debit: 0, credit: totalAmount }
      ];
  }
}

/**
 * Whether `code` is an account a document of `type` may post to.
 *
 * Sales documents credit Income — revenue is the only thing a sales
 * invoice creates. Purchase documents debit an expense, or Inventory when
 * the goods are held for resale: a manufacturer buying stock is the
 * ordinary case in these scenarios, and refusing it because the account
 * sits in Assets rather than Expenses would make the most common purchase
 * in the scenario impossible to record. The supplier bill screen has
 * offered Inventory as a choice all along; this is what makes the choice
 * mean something.
 */
export function acceptsAccount(type: DocumentType, category: string, code: string): boolean {
  if (type === 'INVOICE' || type === 'CREDIT_NOTE') return category === 'Income';
  return category === 'Expense' || code === ACCT.INVENTORY;
}

/** The sentence `acceptsAccount` rejects with, so both routes say the same thing. */
export function accountRejection(type: DocumentType, category: string, code: string): string {
  const expected =
    type === 'INVOICE' || type === 'CREDIT_NOTE'
      ? 'an Income'
      : 'an Expense or the Inventory';
  return `${documentLabel(type)} must post to ${expected} account — ${code} is a ${category} account.`;
}

/** Human label for a document type, used on buttons and journal descriptions. */
export function documentLabel(type: DocumentType): string {
  switch (type) {
    case 'INVOICE':
      return 'Sales Invoice';
    case 'BILL':
      return 'Supplier Bill';
    case 'CREDIT_NOTE':
      return 'Credit Note';
    case 'DEBIT_NOTE':
      return 'Debit Note';
  }
}

/** Short label for a table cell or a button. */
export function documentShortLabel(type: DocumentType): string {
  switch (type) {
    case 'INVOICE':
      return 'Invoice';
    case 'BILL':
      return 'Bill';
    case 'CREDIT_NOTE':
      return 'Credit note';
    case 'DEBIT_NOTE':
      return 'Debit note';
  }
}

/**
 * The journal source type a document posts under.
 *
 * Kept as a function so the API route and the guest path agree on the
 * string that `controls.ts` later matches on when it looks for a document's
 * posting.
 */
export function documentSourceType(type: DocumentType): string {
  return type;
}
