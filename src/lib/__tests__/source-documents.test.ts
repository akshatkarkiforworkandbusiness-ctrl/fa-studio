import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDocumentJournal,
  documentAmounts,
  documentLabel,
  documentSourceType,
  isReversal
} from '../source-documents';
import type { DocumentLine, DocumentType } from '../source-documents';
import { ACCT } from '../account-codes';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';

const ALL: DocumentType[] = ['INVOICE', 'BILL', 'CREDIT_NOTE', 'DEBIT_NOTE'];

function total(lines: DocumentLine[], side: 'debit' | 'credit'): number {
  return Math.round(lines.reduce((s, l) => s + l[side], 0) * 100) / 100;
}

function netByAccount(lines: DocumentLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) out[l.accountCode] = Math.round(((out[l.accountCode] ?? 0) + l.debit - l.credit) * 100) / 100;
  return out;
}

test('every document posts a balanced entry', () => {
  for (const type of ALL) {
    const amounts = documentAmounts(4321.09, type === 'BILL' || type === 'DEBIT_NOTE' ? 0 : 20);
    const lines = buildDocumentJournal(type, amounts, '4000');
    assert.ok(lines.length >= 2, `${type} posted only ${lines.length} line(s)`);
    assert.equal(
      total(lines, 'debit'),
      total(lines, 'credit'),
      `${type} does not balance: Dr ${total(lines, 'debit')} vs Cr ${total(lines, 'credit')}`
    );
  }
});

test('a credit note is the exact mirror of the invoice it reverses', () => {
  // The two entries are struck on the same accounts with the sides swapped,
  // so an invoice and its credit note cancel to nil — which is what "the
  // sale did not happen" has to mean on the ledger.
  const invoice = documentAmounts(10_000, 20);
  const credit = documentAmounts(10_000, 20);

  const a = netByAccount(buildDocumentJournal('INVOICE', invoice, '4000'));
  const b = netByAccount(buildDocumentJournal('CREDIT_NOTE', credit, '4000'));
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);

  for (const key of keys) {
    const net = Math.round(((a[key] ?? 0) + (b[key] ?? 0)) * 100) / 100;
    assert.equal(net, 0, `invoice + credit note leaves ${net} on ${key}`);
  }
});

test('a debit note is the exact mirror of the bill it reverses', () => {
  const bill = documentAmounts(6_400, 0);
  const note = documentAmounts(6_400, 0);

  const a = netByAccount(buildDocumentJournal('BILL', bill, '5000'));
  const b = netByAccount(buildDocumentJournal('DEBIT_NOTE', note, '5000'));
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);

  for (const key of keys) {
    const net = Math.round(((a[key] ?? 0) + (b[key] ?? 0)) * 100) / 100;
    assert.equal(net, 0, `bill + debit note leaves ${net} on ${key}`);
  }
});

test('a credit note gives the output tax back rather than leaving it owed', () => {
  const amounts = documentAmounts(10_000, 20);
  const lines = buildDocumentJournal('CREDIT_NOTE', amounts, '4000');

  const tax = lines.find(l => l.accountCode === ACCT.SALES_TAX);
  assert.ok(tax, 'a credit note must touch Sales Tax Payable');
  assert.equal(tax.debit, amounts.taxAmount, 'the tax must come back as a debit');
  assert.equal(tax.credit, 0);
  assert.ok(amounts.taxAmount > 0);

  // It reduces the liability the invoice created, rather than adding to it.
  const invoiceTax = buildDocumentJournal('INVOICE', documentAmounts(10_000, 20), '4000').find(
    l => l.accountCode === ACCT.SALES_TAX
  );
  assert.ok(invoiceTax);
  assert.equal(invoiceTax.credit, tax.debit);
});

test('a purchase return takes capitalised input tax back out of the expense', () => {
  // Under US sales tax the input tax is capitalised into the expense, not
  // cleared to a payable — so the reversal has to unwind the expense in
  // full, tax included, or the debit note would leave a residue behind.
  const amounts = documentAmounts(5_000, 8);
  const bill = buildDocumentJournal('BILL', amounts, '5000');
  const note = buildDocumentJournal('DEBIT_NOTE', amounts, '5000');

  const billExpense = bill.find(l => l.accountCode === '5000');
  const noteExpense = note.find(l => l.accountCode === '5000');
  assert.ok(billExpense && noteExpense);
  assert.equal(noteExpense.credit, billExpense.debit);

  // No line anywhere touches a recoverable input-tax account, because the
  // USD ledger never credits one in the first place.
  for (const l of note) assert.notEqual(l.accountCode, ACCT.SALES_TAX);
});

test('a zero-rated document carries no tax line at all', () => {
  const amounts = documentAmounts(2_500, 0);
  assert.equal(amounts.taxAmount, 0);
  const lines = buildDocumentJournal('INVOICE', amounts, '4000');
  assert.equal(lines.length, 2, 'a zero-rated invoice must not post a tax line');
  assert.ok(!lines.some(l => l.accountCode === ACCT.SALES_TAX));
});

test('totals are struck once, so the two posting paths cannot drift', () => {
  // The guest path used to round inline while the API route used round2.
  // A cent of disagreement between them would show up as a control account
  // that does not tie, and only for guests.
  const a = documentAmounts(3333.335, 20);
  const b = documentAmounts(3333.335, 20);
  assert.deepEqual(a, b);
  assert.equal(a.taxAmount, Math.round(a.netAmount * 20) / 100);
  assert.equal(a.totalAmount, Math.round((a.netAmount + a.taxAmount) * 100) / 100);
  assert.equal(
    Math.round((a.netAmount + a.taxAmount) * 100) / 100,
    a.totalAmount,
    'the total must be net plus tax, exact to the cent rather than carried as a float'
  );
});

test('every account a document can post to exists in all three charts', () => {
  const codes = new Set<string>();
  for (const type of ALL) {
    for (const line of buildDocumentJournal(type, documentAmounts(1_000, 20), '4000')) {
      codes.add(line.accountCode);
    }
  }
  // The revenue/expense side is chosen by the user, so probe a sample of
  // real ones as well as the control accounts the builder picks itself.
  codes.add('4000');
  codes.add('5000');

  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const chart = new Set(scenario.accounts.map(a => a.code));
    for (const code of codes) {
      assert.ok(chart.has(code), `${scenario.slug} has no account ${code}`);
    }
  }
});

test('labels and source types stay in step with the four documents', () => {
  for (const type of ALL) {
    assert.equal(documentSourceType(type), type);
    assert.ok(documentLabel(type).length > 0);
    assert.equal(isReversal(type), type === 'CREDIT_NOTE' || type === 'DEBIT_NOTE');
  }
  assert.notEqual(documentLabel('CREDIT_NOTE'), documentLabel('INVOICE'));
});
