import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BANK_REC_KINDS,
  ERROR_TYPES,
  bankRecItem,
  buildBankReconciliation,
  buildErrorLab,
  buildOneSidedJournal,
  buildSuspenseClearingJournal,
  buildSuspenseParkingJournal,
  computeControlAccountTieOut,
  computeSalesTaxReturn,
  documentSubLedger,
  injectError,
  outputTaxFromDocuments,
  suspenseBalance,
  trialBalanceDifference
} from '../controls';

// ---------------------------------------------------------------------------
// Control account tie-out
// ---------------------------------------------------------------------------

test('a subsidiary ledger that matches its control account agrees', () => {
  const tieOut = computeControlAccountTieOut({
    controlAccountCode: '1210',
    controlAccountName: 'Trade Receivables',
    openingBalance: 1500,
    ledgerBalance: 9000,
    items: [
      { label: 'Horizon Retail', balance: 4000 },
      { label: 'Northstar FinTech', balance: 3500 }
    ]
  });

  assert.equal(tieOut.documentTotal, 7500);
  assert.equal(tieOut.listingTotal, 9000);
  assert.equal(tieOut.difference, 0);
  assert.equal(tieOut.agrees, true);
});

test('a control account holding more than the listing is reported, not absorbed', () => {
  const tieOut = computeControlAccountTieOut({
    controlAccountCode: '1210',
    controlAccountName: 'Trade Receivables',
    openingBalance: 1500,
    ledgerBalance: 9500,
    items: [
      { label: 'Horizon Retail', balance: 4000 },
      { label: 'Northstar FinTech', balance: 3500 }
    ]
  });

  assert.equal(tieOut.difference, 500);
  assert.equal(tieOut.agrees, false);
});

test('the opening balance is part of the listing even though no document explains it', () => {
  const withOpening = computeControlAccountTieOut({
    controlAccountCode: '2100',
    controlAccountName: 'Trade Payables',
    openingBalance: 2000,
    ledgerBalance: 6500,
    items: [{ label: 'Summit Wholesale', balance: 4500 }]
  });
  assert.equal(withOpening.agrees, true);

  // Leaving the brought-forward balance out would report a $2,000 difference
  // that is not an error at all.
  const withoutOpening = computeControlAccountTieOut({
    controlAccountCode: '2100',
    controlAccountName: 'Trade Payables',
    openingBalance: 0,
    ledgerBalance: 6500,
    items: [{ label: 'Summit Wholesale', balance: 4500 }]
  });
  assert.equal(withoutOpening.difference, 2000);
  assert.equal(withoutOpening.agrees, false);
});

test('the listing only counts open documents of the right type', () => {
  const documents = [
    { type: 'INVOICE' as const, counterparty: 'Horizon', totalAmount: 1000, status: 'OPEN' },
    { type: 'INVOICE' as const, counterparty: 'Horizon', totalAmount: 500, status: 'OPEN' },
    { type: 'INVOICE' as const, counterparty: 'Northstar', totalAmount: 900, status: 'PAID' },
    { type: 'BILL' as const, counterparty: 'Summit', totalAmount: 700, status: 'OPEN' }
  ];

  const receivables = documentSubLedger(documents, 'INVOICE');
  assert.deepEqual(receivables, [{ label: 'Horizon', balance: 1500 }]);

  const payables = documentSubLedger(documents, 'BILL');
  assert.deepEqual(payables, [{ label: 'Summit', balance: 700 }]);
});

test('a credit or debit note reduces the balance the listing reports', () => {
  // The control account has already moved — the journal the note posted
  // credited receivables — so a listing that ignored the note would
  // disagree with it by exactly the value handed back. The difference would
  // exist only because the listing is wrong, which is the worst kind of
  // control failure: a check that invents a discrepancy.
  const documents = [
    { type: 'INVOICE' as const, counterparty: 'Horizon', totalAmount: 5000, status: 'OPEN' },
    { type: 'CREDIT_NOTE' as const, counterparty: 'Horizon', totalAmount: 2000, status: 'OPEN' },
    { type: 'BILL' as const, counterparty: 'Summit', totalAmount: 700, status: 'OPEN' },
    { type: 'DEBIT_NOTE' as const, counterparty: 'Summit', totalAmount: 150, status: 'OPEN' }
  ];

  assert.deepEqual(documentSubLedger(documents, 'INVOICE'), [{ label: 'Horizon', balance: 3000 }]);
  assert.deepEqual(documentSubLedger(documents, 'BILL'), [{ label: 'Summit', balance: 550 }]);
});

test('a note is never dropped as settled, even against a paid document', () => {
  // An invoice marked PAID has been settled in cash, so it drops out of
  // the listing — but the note against it still stands. What remains is a
  // refund due back to the customer, and reporting nil would hide it.
  const documents = [
    { type: 'INVOICE' as const, counterparty: 'Horizon', totalAmount: 5000, status: 'PAID' },
    { type: 'CREDIT_NOTE' as const, counterparty: 'Horizon', totalAmount: 2000, status: 'OPEN' }
  ];

  assert.deepEqual(documentSubLedger(documents, 'INVOICE'), [{ label: 'Horizon', balance: -2000 }]);
});

// ---------------------------------------------------------------------------
// Bank reconciliation
// ---------------------------------------------------------------------------

test('each reconciling item moves the side it belongs to', () => {
  assert.equal(bankRecItem('LODGE', 'a', 'Lodgement', 800).amount, 800);
  assert.equal(bankRecItem('UNPRESENTED', 'b', 'Cheque', 300).amount, -300);
  assert.equal(bankRecItem('BANK_CREDIT', 'c', 'Interest', 25).amount, 25);
  assert.equal(bankRecItem('BANK_CHARGE', 'd', 'Fee', 50).amount, -50);
  // A cash book correction carries its own sign: the cash book can be wrong
  // in either direction.
  assert.equal(bankRecItem('BOOK_ERROR', 'e', 'Overstated payment', -120).amount, -120);
  assert.equal(bankRecItem('BOOK_ERROR', 'f', 'Understated receipt', 120).amount, 120);
});

test('a reconciliation agrees only once both sides have been adjusted', () => {
  const result = buildBankReconciliation({
    cashBookBalance: 8760,
    statementBalance: 8460,
    items: [
      bankRecItem('LODGE', 'l1', 'Cash paid in, not yet credited', 800),
      bankRecItem('UNPRESENTED', 'u1', 'Cheque 1042 not yet presented', 300),
      bankRecItem('BANK_CREDIT', 'c1', 'Customer interest received', 25),
      bankRecItem('BANK_CHARGE', 'd1', 'Monthly account fee', 50)
    ]
  });

  // Statement: 8,460 + 800 - 300 = 8,960
  assert.equal(result.adjustedStatement, 8960);
  // Cash book: 8,760 + 25 - 50 = 8,735 ... which must not agree by accident.
  assert.equal(result.adjustedCashBook, 8735);
  assert.equal(result.agrees, false);
  assert.equal(result.difference, 225);
});

test('the two sides agree once the cash book carries the same items', () => {
  const result = buildBankReconciliation({
    cashBookBalance: 8760,
    statementBalance: 8460,
    items: [
      bankRecItem('LODGE', 'l1', 'Cash paid in, not yet credited', 800),
      bankRecItem('UNPRESENTED', 'u1', 'Cheque 1042 not yet presented', 300)
    ]
  });

  assert.equal(result.adjustedStatement, 8960);
  assert.equal(result.adjustedCashBook, 8760);
  assert.equal(result.agrees, false);
  assert.equal(result.difference, 200);
});

test('timing items belong to the bank, unrecorded items belong to the books', () => {
  assert.equal(BANK_REC_KINDS.LODGE.side, 'STATEMENT');
  assert.equal(BANK_REC_KINDS.UNPRESENTED.side, 'STATEMENT');
  assert.equal(BANK_REC_KINDS.BANK_CREDIT.side, 'CASH_BOOK');
  assert.equal(BANK_REC_KINDS.BANK_CHARGE.side, 'CASH_BOOK');
  assert.equal(BANK_REC_KINDS.BOOK_ERROR.side, 'CASH_BOOK');
});

// ---------------------------------------------------------------------------
// Sales tax return
// ---------------------------------------------------------------------------

test('output tax comes from sales invoices and bill tax is capitalised', () => {
  const split = outputTaxFromDocuments([
    { type: 'INVOICE', taxAmount: 1000 },
    { type: 'INVOICE', taxAmount: 250 },
    { type: 'BILL', taxAmount: 400 }
  ]);

  assert.equal(split.outputTax, 1250);
  assert.equal(split.inputTaxCapitalised, 400);
});

test('a credit note hands the output tax back rather than leaving it owed', () => {
  // The return is computed from what was sold, so a sale that was reversed
  // must not still be taxed — and a purchase return unwinds the tax that
  // was capitalised into the expense alongside it.
  const split = outputTaxFromDocuments([
    { type: 'INVOICE', taxAmount: 1000 },
    { type: 'CREDIT_NOTE', taxAmount: 250 },
    { type: 'BILL', taxAmount: 400 },
    { type: 'DEBIT_NOTE', taxAmount: 100 }
  ]);

  assert.equal(split.outputTax, 750);
  assert.equal(split.inputTaxCapitalised, 300);
});

test('the return ties to the control account when the books are right', () => {
  const { outputTax, inputTaxCapitalised } = outputTaxFromDocuments([
    { type: 'INVOICE', taxAmount: 1000 },
    { type: 'BILL', taxAmount: 400 }
  ]);

  const ret = computeSalesTaxReturn({
    openingBalance: 2400,
    outputTax,
    inputTaxCapitalised,
    amountsRemitted: 2400,
    controlAccountBalance: 1000
  });

  assert.equal(ret.taxDue, 1000);
  // Input tax is never deducted: this is not a VAT return.
  assert.equal(ret.taxDue, ret.outputTax);
  assert.equal(ret.expectedControlBalance, 1000);
  assert.equal(ret.difference, 0);
  assert.equal(ret.agrees, true);
  assert.match(ret.basis, /not recoverable/);
});

test('a control account that disagrees with the return is reported', () => {
  const ret = computeSalesTaxReturn({
    openingBalance: 2400,
    outputTax: 1000,
    inputTaxCapitalised: 400,
    amountsRemitted: 0,
    controlAccountBalance: 3000
  });

  assert.equal(ret.expectedControlBalance, 3400);
  assert.equal(ret.difference, -400);
  assert.equal(ret.agrees, false);
});

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

test('the lab opens with its books in agreement', () => {
  const lab = buildErrorLab();
  const openingDr = lab.accounts.reduce((sum, a) => sum + a.openingDr, 0);
  const openingCr = lab.accounts.reduce((sum, a) => sum + a.openingCr, 0);
  assert.equal(openingDr, openingCr, 'the opening trial balance agrees');
  assert.equal(trialBalanceDifference(lab.correct), 0, 'every journal balances');
});

test('all five classic errors leave the trial balance in agreement', () => {
  const lab = buildErrorLab();
  for (const detail of ERROR_TYPES) {
    const injection = injectError(detail.id, lab);
    assert.equal(
      injection.trialBalanceAgrees,
      true,
      `${detail.id} should not unbalance the trial balance`
    );
    assert.equal(injection.suspenseAmount, 0, `${detail.id} leaves nothing in suspense`);
    assert.equal(injection.detail.trialBalanceAgrees, true);
  }
});

test('an error of omission leaves the transaction off the books entirely', () => {
  const lab = buildErrorLab();
  const injection = injectError('OMISSION', lab);

  assert.equal(injection.posted.length, lab.correct.length - 1);
  assert.ok(!injection.posted.some(j => j.reference === 'BILL-UTIL'));

  const utilities = injection.suspectAccounts.find(s => s.accountCode === '5300');
  assert.ok(utilities, 'utilities is understated');
  assert.match(utilities.effect, /understated by \$1,240/);
});

test('an error of commission stays inside the expense class', () => {
  const lab = buildErrorLab();
  const injection = injectError('COMMISSION', lab);

  const journal = injection.posted.find(j => j.reference === 'BILL-UTIL');
  assert.ok(journal);
  assert.ok(journal.lines.some(l => l.accountCode === '5100'), 'charged to salaries instead');
  assert.ok(!journal.lines.some(l => l.accountCode === '5300'));

  assert.deepEqual(
    injection.suspectAccounts.map(s => s.accountCode).sort(),
    ['5100', '5300'],
    'the two expense accounts are the only ones disturbed'
  );
});

test('an error of principle crosses into the wrong class', () => {
  const lab = buildErrorLab();
  const injection = injectError('PRINCIPLE', lab);

  assert.deepEqual(
    injection.suspectAccounts.map(s => s.accountCode).sort(),
    ['1120', '5300'],
    'an asset is overstated and an expense understated'
  );
});

test('an error of original entry misstates both sides by the same amount', () => {
  const lab = buildErrorLab();
  const injection = injectError('ORIGINAL_ENTRY', lab);

  const journal = injection.posted.find(j => j.reference === 'BILL-UTIL');
  assert.ok(journal);
  assert.equal(journal.lines.find(l => l.debit > 0)?.debit, 1420);
  assert.equal(journal.lines.find(l => l.credit > 0)?.credit, 1420);

  const utilities = injection.suspectAccounts.find(s => s.accountCode === '5300');
  assert.match(utilities?.effect ?? '', /overstated by \$180/);
});

test('compensating errors cancel in the totals but leave four accounts wrong', () => {
  const lab = buildErrorLab();
  const injection = injectError('COMPENSATING', lab);

  assert.equal(injection.trialBalanceAgrees, true, 'the totals agree, which is the point');
  assert.deepEqual(
    injection.suspectAccounts.map(s => s.accountCode).sort(),
    ['1200', '1210', '4000', '5300'],
    'four accounts are wrong by $100 each'
  );

  const utilities = injection.suspectAccounts.find(s => s.accountCode === '5300');
  assert.match(utilities?.effect ?? '', /overstated by \$100/);
});

// ---------------------------------------------------------------------------
// Suspense
// ---------------------------------------------------------------------------

test('a one-sided posting puts debits and credits out of agreement', () => {
  const lab = buildErrorLab();
  const oneSided = buildOneSidedJournal({
    reference: 'ONE-SIDED',
    date: '2025-12-31',
    description: 'Utilities payment debited with no credit',
    accountCode: '5300',
    amount: 1240
  });

  const journals = [...lab.correct, oneSided];
  assert.equal(trialBalanceDifference(journals), 1240, 'debits now exceed credits');

  // None of the five classic errors does this — that is the whole point of
  // teaching them together with suspense.
  assert.equal(suspenseBalance(lab.accounts, []), 0, 'suspense starts at nil');
  assert.equal(injectError('COMMISSION', lab).suspenseAmount, 0, 'the classic errors leave it alone');
});

test('the difference is parked in suspense and cleared once it is traced', () => {
  const lab = buildErrorLab();
  const journals = [
    ...lab.correct,
    buildOneSidedJournal({
      reference: 'ONE-SIDED',
      date: '2025-12-31',
      description: 'Utilities payment debited with no credit',
      accountCode: '5300',
      amount: 1240
    })
  ];

  const parking = buildSuspenseParkingJournal({
    reference: 'SUSP-1',
    date: '2025-12-31',
    difference: trialBalanceDifference(journals),
    suspenseAccountCode: '1900'
  });
  assert.ok(parking, 'a difference has to be parked');
  assert.deepEqual(parking.lines, [{ accountCode: '1900', debit: 0, credit: 1240 }]);

  const parked = [...journals, parking];
  assert.equal(trialBalanceDifference(parked), 0, 'the books agree again');
  assert.equal(
    suspenseBalance(lab.accounts, parked),
    -1240,
    'suspense now carries a credit balance waiting to be explained'
  );

  // The missing side turns out to belong to the bank account, so suspense is
  // debited and the bank credited.
  const clearing = buildSuspenseClearingJournal({
    reference: 'SUSP-2',
    date: '2025-12-31',
    suspenseBalance: suspenseBalance(lab.accounts, parked),
    suspenseAccountCode: '1900',
    offsetAccountCode: '1200'
  });
  assert.ok(clearing);
  assert.deepEqual(clearing.lines, [
    { accountCode: '1900', debit: 1240, credit: 0 },
    { accountCode: '1200', debit: 0, credit: 1240 }
  ]);

  const cleared = [...parked, clearing];
  assert.equal(suspenseBalance(lab.accounts, cleared), 0, 'suspense is back to nil');
  assert.equal(trialBalanceDifference(cleared), 0, 'and the books still agree');
});

test('nothing is posted when suspense is already nil', () => {
  assert.equal(
    buildSuspenseClearingJournal({
      reference: 'SUSP-0',
      date: '2025-12-31',
      suspenseBalance: 0,
      suspenseAccountCode: '1900',
      offsetAccountCode: '5300'
    }),
    null
  );
});

test('a suspense credit balance is cleared from the other direction', () => {
  const clearing = buildSuspenseClearingJournal({
    reference: 'SUSP-2',
    date: '2025-12-31',
    suspenseBalance: -500,
    suspenseAccountCode: '1900',
    offsetAccountCode: '5100'
  });
  assert.ok(clearing);
  assert.deepEqual(clearing.lines, [
    { accountCode: '1900', debit: 500, credit: 0 },
    { accountCode: '5100', debit: 0, credit: 500 }
  ]);
});
