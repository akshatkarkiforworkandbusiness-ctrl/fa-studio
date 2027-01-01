import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import {
  computeCashFlowStatement,
  computeFinancialStatements,
  computeGeneralLedger,
  validateJournalBalance,
  type AccountDef,
  type JournalEntryRecord
} from '../accounting-engine';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';
import {
  buildAccrualJournal,
  buildAccrualReversal,
  buildAllowanceJournal,
  buildClosingJournal,
  buildDisposalJournal,
  buildPrepaymentReleaseJournal,
  buildPrepaymentSchedule,
  buildRevaluationJournal,
  buildWriteDownJournal,
  computeInventoryWriteDown,
  computeProvisionSchedule,
  computeReceivablesAllowance,
  isYearClosed,
  prepaymentBalanceAt,
  r2
} from '../period-end';

const journal = (draft: NonNullable<ReturnType<typeof buildClosingJournal>>): JournalEntryRecord => ({
  id: `j-${draft.reference}`,
  ...draft
});

/* ------------------------------------------------------------------ *
 * 1. Year-end closing
 * ------------------------------------------------------------------ */

test('Closing the year balances, and retained earnings moves by exactly the profit', () => {
  for (const sc of MULTI_COMPANY_SCENARIOS) {
    const openLedger = computeGeneralLedger(sc.accounts, []);
    const before = computeFinancialStatements(openLedger);

    const draft = buildClosingJournal(openLedger, sc.fiscalYearEnd);
    assert.ok(draft, `${sc.slug} should have nominal balances to close`);

    const check = validateJournalBalance(draft.lines);
    assert.ok(check.valid, `${sc.slug} closing entry must balance — ${check.error}`);

    // Every nominal account that carries a balance is closed — a nil account
    // needs no line.
    const nominalCodes = sc.accounts
      .filter(a => (a.category === 'Income' || a.category === 'Expense') && Math.abs(openLedger[a.code].balance) >= 0.005)
      .map(a => a.code);
    const closedCodes = draft.lines.map(l => l.accountCode);
    assert.ok(nominalCodes.length > 0, `${sc.slug} should have nominal balances to close`);
    for (const code of nominalCodes) {
      assert.ok(closedCodes.includes(code), `${sc.slug}: ${code} should be closed`);
    }

    const closedLedger = computeGeneralLedger(sc.accounts, [journal(draft)]);

    // The statement of financial position reads identically either way:
    // closing relocates the result, it does not change it.
    const after = computeFinancialStatements(
      computeGeneralLedger(sc.accounts, [journal(draft)], { excludeClosing: true })
    );
    assert.equal(after.totalAssets, before.totalAssets, `${sc.slug} total assets unchanged`);
    assert.equal(after.totalEquity, before.totalEquity, `${sc.slug} total equity unchanged`);
    assert.ok(after.isBalanced, `${sc.slug} must stay balanced after closing`);

    // And the ledger agrees: retained earnings now carries the period result.
    assert.equal(r2(closedLedger['3100'].balance), r2(before.retainedEarningsClose));

    // Nominal accounts are nil in the post-closing trial balance.
    for (const code of nominalCodes) {
      assert.ok(
        Math.abs(closedLedger[code].balance) < 0.005,
        `${sc.slug}: ${code} should be nil after closing, found ${closedLedger[code].balance}`
      );
    }
  }
});

test('A closed year reports its performance, not a nil result', () => {
  const sc = MULTI_COMPANY_SCENARIOS[0];
  const openLedger = computeGeneralLedger(sc.accounts, []);
  const before = computeFinancialStatements(openLedger);
  const draft = buildClosingJournal(openLedger, sc.fiscalYearEnd)!;
  const journals = [journal(draft)];

  // Statements are struck before closing...
  const reporting = computeFinancialStatements(
    computeGeneralLedger(sc.accounts, journals, { excludeClosing: true })
  );
  assert.equal(reporting.netProfit, before.netProfit);
  assert.ok(reporting.revenue > 0, 'revenue must not vanish once the year is closed');
  assert.equal(reporting.totalAssets, before.totalAssets);

  // ...while the workbench ledger shows the post-closing trial balance.
  const workbench = computeGeneralLedger(sc.accounts, journals);
  assert.ok(
    Math.abs(workbench[sc.accounts.find(a => a.category === 'Income')!.code].balance) < 0.005
  );

  // The cash flow must still explain the period's cash, not show zeros.
  const reportingCashFlow = computeCashFlowStatement(
    computeGeneralLedger(sc.accounts, journals, { excludeClosing: true }),
    journals,
    reporting
  );
  const workbenchCashFlow = computeCashFlowStatement(workbench, journals, reporting);
  assert.ok(reportingCashFlow.isReconciled, 'cash flow must reconcile after closing');
  assert.equal(reportingCashFlow.closingCash, workbenchCashFlow.closingCash);
});

test('The period lock is derived from the closing entry and released by reversing it', () => {
  const sc = MULTI_COMPANY_SCENARIOS[1];
  const openLedger = computeGeneralLedger(sc.accounts, []);
  const draft = buildClosingJournal(openLedger, sc.fiscalYearEnd)!;
  const entry = journal(draft);

  assert.equal(isYearClosed([]), false);
  assert.equal(isYearClosed([entry]), true);

  // Reversing the entry reopens the year — no second flag to keep in step.
  // The contra entry is a separate REVERSAL entry; the closing entry itself
  // carries the pointer to what cancelled it.
  assert.equal(isYearClosed([{ ...entry, reversedBy: 'contra-1' }]), false);

  // The reporting ledger ignores a closing entry that has been reversed.
  const reporting = computeGeneralLedger(
    sc.accounts,
    [{ ...entry, reversedBy: 'contra-1' }],
    { excludeClosing: true }
  );
  assert.ok(
    Math.abs(reporting['3100'].balance - openLedger['3100'].balance) < 0.005,
    'a reversed closing entry must not move retained earnings'
  );
});

test('Property: a closing entry always balances whatever the nominal balances are', () => {
  const account = fc.record({
    code: fc.string({ minLength: 4, maxLength: 4, unit: fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9') }),
    name: fc.string({ maxLength: 20 }),
    category: fc.constantFrom('Income' as const, 'Expense' as const),
    subtype: fc.constantFrom('OP_INC', 'OPEX', 'COS', 'FIN'),
    normalSide: fc.constantFrom('Dr' as const, 'Cr' as const),
    openingDr: fc.integer({ min: 0, max: 10_000_000 }).map(n => n / 100),
    openingCr: fc.integer({ min: 0, max: 10_000_000 }).map(n => n / 100)
  });

  fc.assert(
    fc.property(fc.array(account, { minLength: 1, maxLength: 12 }), accounts => {
      const codes = new Set<string>();
      const unique = accounts.filter(a => (codes.has(a.code) ? false : (codes.add(a.code), true)));
      const ledger = computeGeneralLedger(unique as AccountDef[], []);
      const draft = buildClosingJournal(ledger, '2025-12-31');
      if (!draft) return true; // nothing to close
      const check = validateJournalBalance(draft.lines);
      assert.ok(check.valid, `closing entry must balance — ${check.error}`);
      // It is a compound entry: two sides minimum, one line per nominal account.
      assert.ok(draft.lines.length >= 2);
      return true;
    }),
    { numRuns: 200 }
  );
});

/* ------------------------------------------------------------------ *
 * 2. Accruals and prepayments
 * ------------------------------------------------------------------ */

test('An accrual is balanced and its reversing entry nets to nil', () => {
  const accrual = buildAccrualJournal({
    expenseAccount: '5300',
    amount: 1450,
    date: '2025-12-31',
    reference: 'ACCR-DEC-UTIL',
    description: 'December utilities accrued but not yet invoiced'
  });
  assert.ok(validateJournalBalance(accrual.lines).valid);
  assert.equal(accrual.lines.find(l => l.accountCode === '5300')!.debit, 1450);
  assert.equal(accrual.lines.find(l => l.accountCode === '2130')!.credit, 1450);

  const reversal = buildAccrualReversal(accrual);
  assert.ok(validateJournalBalance(reversal.lines).valid);
  assert.equal(reversal.lines.find(l => l.accountCode === '2130')!.debit, 1450);
  assert.equal(reversal.lines.find(l => l.accountCode === '5300')!.credit, 1450);

  // Accrued + reversed = nothing: the estimate never leaves a residue.
  const ledger = computeGeneralLedger(
    MULTI_COMPANY_SCENARIOS[0].accounts,
    [{ id: 'a', ...accrual }, { id: 'r', ...reversal }]
  );
  assert.equal(ledger['2130'].balance, MULTI_COMPANY_SCENARIOS[0].accounts.find(a => a.code === '2130')!.openingCr);
  assert.equal(ledger['5300'].balance, MULTI_COMPANY_SCENARIOS[0].accounts.find(a => a.code === '5300')!.openingDr);
});

test('A prepayment schedule releases exactly the amount prepaid', () => {
  // 2,400 over 12 months: the naive 200.01 x 11 + remainder trap.
  const schedule = buildPrepaymentSchedule({ amount: 2400, startMonth: '2025-01', months: 12 });
  assert.equal(schedule.length, 12);
  assert.equal(schedule[0].period, '2025-01');
  assert.equal(schedule[11].period, '2025-12');
  assert.equal(r2(schedule.reduce((s, r) => s + r.amount, 0)), 2400);

  // An amount that does not divide evenly must still sum exactly.
  const odd = buildPrepaymentSchedule({ amount: 1000, startMonth: '2025-10', months: 3 });
  assert.equal(r2(odd.reduce((s, r) => s + r.amount, 0)), 1000);
  assert.equal(odd[0].amount, 333.33);
  assert.equal(odd[2].amount, 333.34);

  // Unexpired balance falls to nil at the end of the coverage period.
  assert.equal(prepaymentBalanceAt(schedule, '2024-12'), 2400);
  assert.equal(prepaymentBalanceAt(schedule, '2025-06'), 1200);
  assert.equal(prepaymentBalanceAt(schedule, '2026-01'), 0);

  const release = buildPrepaymentReleaseJournal({
    release: odd[0],
    expenseAccount: '5200',
    date: '2025-10-31',
    reference: 'PP-2025-10'
  });
  assert.ok(validateJournalBalance(release.lines).valid);
  assert.equal(release.lines.find(l => l.accountCode === '5200')!.debit, 333.33);
  assert.equal(release.lines.find(l => l.accountCode === '1230')!.credit, 333.33);
});

/* ------------------------------------------------------------------ *
 * 3. Receivables allowance
 * ------------------------------------------------------------------ */

test('The allowance is struck by percentage and by ageing', () => {
  const percent = computeReceivablesAllowance({
    method: 'PERCENT',
    receivableBalance: 52800,
    percent: 5
  });
  assert.equal(percent.allowance, 2640);
  assert.equal(percent.basis, 52800);

  const aged = computeReceivablesAllowance({
    method: 'AGING',
    receivableBalance: 0,
    buckets: [
      { label: 'Not yet due', amount: 30000, ratePercent: 0 },
      { label: '1–30 days past due', amount: 15000, ratePercent: 2.5 },
      { label: '31–60 days past due', amount: 5000, ratePercent: 10 },
      { label: 'Over 60 days past due', amount: 2800, ratePercent: 50 }
    ]
  });
  assert.equal(aged.basis, 52800);
  // 375 + 500 + 1,400
  assert.equal(aged.allowance, 2275);
  assert.equal(r2(aged.rows.reduce((s, r) => s + r.allowance, 0)), 2275);

  // Rates and amounts are capped rather than allowed to produce NaN.
  const clamped = computeReceivablesAllowance({
    method: 'PERCENT',
    receivableBalance: 1000,
    percent: -20
  });
  assert.equal(clamped.allowance, 0);
});

test('Posting the allowance moves the account to its target and stops when it is there', () => {
  const up = buildAllowanceJournal({
    targetAllowance: 2640,
    currentBalance: 0,
    date: '2025-12-31',
    reference: 'ALLOW-2025',
    description: 'Loss allowance on trade receivables'
  });
  assert.ok(up);
  assert.ok(validateJournalBalance(up.lines).valid);
  assert.equal(up.lines.find(l => l.accountCode === '5800')!.debit, 2640);
  assert.equal(up.lines.find(l => l.accountCode === '1290')!.credit, 2640);

  // Releasing part of an over-provided allowance reverses the direction.
  const down = buildAllowanceJournal({
    targetAllowance: 2000,
    currentBalance: 2640,
    date: '2025-12-31',
    reference: 'ALLOW-REV',
    description: 'Release of excess allowance'
  });
  assert.ok(down);
  assert.ok(validateJournalBalance(down.lines).valid);
  assert.equal(down.lines.find(l => l.accountCode === '1290')!.debit, 640);
  assert.equal(down.lines.find(l => l.accountCode === '5800')!.credit, 640);

  // Already at target: no nil journal.
  assert.equal(
    buildAllowanceJournal({
      targetAllowance: 2640,
      currentBalance: 2640,
      date: '2025-12-31',
      reference: 'X',
      description: 'X'
    }),
    null
  );
});

test('The allowance is a deduction from assets and the cash flow still reconciles', () => {
  const accounts: AccountDef[] = [
    { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 1000, openingCr: 0, role: 'CASH' },
    { code: '1210', name: 'Trade Receivables', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 5000, openingCr: 0 },
    { code: '1290', name: 'Allowance for Doubtful Debts', category: 'Asset', subtype: 'CA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
    { code: '2100', name: 'Trade Payables', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
    { code: '3000', name: 'Ordinary Share Capital', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 6000, role: 'SHARE_CAPITAL' },
    { code: '4000', name: 'Sales', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
    { code: '5800', name: 'Impairment & Write-Down Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 }
  ];

  const writeDown: JournalEntryRecord = {
    id: 'wd',
    reference: 'ECL-2025',
    date: '2025-12-31',
    description: 'Expected credit loss allowance',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '5800', debit: 500, credit: 0 },
      { accountCode: '1290', debit: 0, credit: 500 }
    ]
  };

  const ledger = computeGeneralLedger(accounts, [writeDown]);
  const statements = computeFinancialStatements(ledger);

  // The allowance reduces assets rather than adding to them.
  const allowance = statements.currentAssets.find(c => c.code === '1290')!;
  assert.equal(allowance.amount, -500);
  assert.equal(statements.totalCA, 5500);
  assert.ok(statements.isBalanced);

  // The charge is non-cash: the indirect method must add it straight back,
  // so operating cash is nil and no unexplained residual appears.
  const cashFlow = computeCashFlowStatement(ledger, [writeDown], statements);
  assert.ok(cashFlow.isReconciled, 'cash flow must reconcile after a non-cash write-down');
  assert.equal(cashFlow.sections[0].subtotal, 0);
  const residual = cashFlow.sections[0].lines.find(l => l.label === 'Other operating cash flows');
  assert.equal(residual, undefined, 'a non-cash impairment must not surface as an unexplained residual');
});

/* ------------------------------------------------------------------ *
 * 4. IAS 2 — net realisable value
 * ------------------------------------------------------------------ */

test('IAS 2 writes each item down to NRV without offsetting gains against losses', () => {
  const result = computeInventoryWriteDown([
    { code: 'A', name: 'Widget A', cost: 10000, nrv: 12000 },
    { code: 'B', name: 'Widget B', cost: 8000, nrv: 6500 },
    { code: 'C', name: 'Widget C', cost: 4000, nrv: 4000 }
  ]);

  assert.equal(result.totalCost, 22000);
  assert.equal(result.totalNRV, 22500);
  // Only B is impaired; A's unrealised gain may not offset it (IAS 2.29).
  assert.equal(result.writeDown, 1500);
  assert.ok(result.isImpaired);
  assert.equal(result.lines.find(l => l.code === 'A')!.shortfall, 0);
  assert.equal(result.lines.find(l => l.code === 'B')!.shortfall, 1500);

  const journal = buildWriteDownJournal(result, {
    date: '2025-12-31',
    reference: 'NRV-2025',
    description: 'Inventory written down to net realisable value'
  });
  assert.ok(journal);
  assert.ok(validateJournalBalance(journal.lines).valid);
  assert.equal(journal.lines.find(l => l.accountCode === '5800')!.debit, 1500);
  assert.equal(journal.lines.find(l => l.accountCode === '1220')!.credit, 1500);

  // Nothing impaired: no journal to post.
  assert.equal(
    buildWriteDownJournal(computeInventoryWriteDown([{ code: 'A', name: 'A', cost: 10, nrv: 20 }]), {
      date: '2025-12-31',
      reference: 'X',
      description: 'X'
    }),
    null
  );
});

/* ------------------------------------------------------------------ *
 * 5. IAS 37 — discounted provisions
 * ------------------------------------------------------------------ */

test('A provision is recognised at present value and unwinds to the outflow', () => {
  const result = computeProvisionSchedule({
    estimatedAmount: 12000,
    discountRatePercent: 10,
    years: 3
  });

  // 12,000 / 1.1^3 = 9,015.78
  assert.equal(result.presentValue, 9015.78);
  assert.equal(result.schedule.length, 3);
  assert.equal(result.schedule[0].openingPV, 9015.78);
  assert.equal(result.schedule[0].interest, 901.58);
  assert.equal(result.schedule[2].closingPV, 12000, 'the schedule must unwind back to the cash outflow');

  // Interest charged over the life is exactly the difference between the
  // outflow and the amount recognised — to the cent, not approximately.
  assert.equal(result.totalInterest, r2(12000 - 9015.78));

  // Each row carries the provision forward at present value.
  for (let i = 1; i < result.schedule.length; i++) {
    assert.equal(result.schedule[i].openingPV, result.schedule[i - 1].closingPV);
  }

  // No discount rate means present value equals the outflow.
  const undiscounted = computeProvisionSchedule({ estimatedAmount: 5000, discountRatePercent: 0, years: 4 });
  assert.equal(undiscounted.presentValue, 5000);
  assert.equal(undiscounted.totalInterest, 0);
  assert.equal(undiscounted.schedule[3].closingPV, 5000);
});

/* ------------------------------------------------------------------ *
 * 6. IAS 16 — disposals and revaluations
 * ------------------------------------------------------------------ */

test('A disposal recognises the gain over net book value and clears both accounts', () => {
  // Cost 10,000, accum 8,000 -> NBV 2,000; proceeds 5,000 -> gain 3,000.
  const gain = buildDisposalJournal({
    cost: 10000,
    accumulatedDep: 8000,
    proceeds: 5000,
    costAccount: '1100',
    accumAccount: '1110',
    gainLossAccount: '4900'
  });
  assert.equal(gain.netBookValue, 2000);
  assert.equal(gain.gainOrLoss, 3000);
  assert.ok(validateJournalBalance(gain.lines).valid);
  assert.equal(gain.lines.find(l => l.accountCode === '1200')!.debit, 5000);
  assert.equal(gain.lines.find(l => l.accountCode === '1110')!.debit, 8000);
  assert.equal(gain.lines.find(l => l.accountCode === '1100')!.credit, 10000);
  assert.equal(gain.lines.find(l => l.accountCode === '4900')!.credit, 3000);

  // Same asset, sold for 1,000 -> loss of 1,000.
  const loss = buildDisposalJournal({
    cost: 10000,
    accumulatedDep: 8000,
    proceeds: 1000,
    costAccount: '1100',
    accumAccount: '1110',
    gainLossAccount: '4900'
  });
  assert.equal(loss.gainOrLoss, -1000);
  assert.ok(validateJournalBalance(loss.lines).valid);
  assert.equal(loss.lines.find(l => l.accountCode === '4900')!.debit, 1000);

  // A fully depreciated asset scrapped for nothing: no gain and no loss,
  // but the entry still clears cost against accumulated depreciation.
  const scrap = buildDisposalJournal({
    cost: 4000,
    accumulatedDep: 4000,
    proceeds: 0,
    costAccount: '1100',
    accumAccount: '1110',
    gainLossAccount: '4900'
  });
  assert.equal(scrap.gainOrLoss, 0);
  assert.ok(validateJournalBalance(scrap.lines).valid);
  assert.equal(scrap.lines.length, 2);
});

test('A disposal leaves the trial balance and the balance sheet reconciled', () => {
  const sc = MULTI_COMPANY_SCENARIOS[2];
  // Cost 220,000 against the 20,000 of accumulated depreciation the ledger
  // already carries: NBV 200,000 sold for 190,000 is a 10,000 loss.
  const disposal = buildDisposalJournal({
    cost: 220000,
    accumulatedDep: 20000,
    proceeds: 190000,
    costAccount: '1120',
    accumAccount: '1130',
    gainLossAccount: '4900'
  });

  const entry: JournalEntryRecord = {
    id: 'disp',
    reference: 'DISP-BLD',
    date: '2025-12-31',
    description: 'Disposal of Assembly Plant Building',
    sourceType: 'MANUAL',
    lines: disposal.lines
  };

  const ledger = computeGeneralLedger(sc.accounts, [entry]);
  const statements = computeFinancialStatements(ledger);

  assert.ok(statements.isBalanced, 'a disposal must not unbalance the statement of financial position');
  assert.equal(statements.otherIncome, -10000);
  // Both the cost and the accumulated depreciation account are cleared, so
  // the register cannot keep depreciating an asset that has been sold.
  const building = statements.nonCurrentAssets.find(a => a.name.includes('Building'))!;
  assert.equal(building.cost, 0);
  assert.equal(building.accumDep, 0);
  assert.equal(building.nbv, 0);

  const cashFlow = computeCashFlowStatement(ledger, [entry], statements);
  assert.ok(cashFlow.isReconciled);
  const investing = cashFlow.sections[1];
  assert.equal(
    investing.lines.find(l => l.label === 'Proceeds from disposal of non-current assets')?.amount,
    190000
  );
});

test('An upward revaluation goes to OCI and a downward one to profit or loss', () => {
  const sc = MULTI_COMPANY_SCENARIOS[0];

  const up = buildRevaluationJournal({
    cost: 40000,
    accumulatedDep: 8000,
    fairValue: 45000,
    costAccount: '1100',
    accumAccount: '1110',
    surplusAccount: '3200',
    lossAccount: '4900'
  });
  assert.equal(up.previousCarryingAmount, 32000);
  assert.equal(up.direction, 'SURPLUS');
  assert.equal(up.revaluationAmount, 13000);
  assert.ok(validateJournalBalance(up.lines).valid);

  const upEntry: JournalEntryRecord = {
    id: 'reval',
    reference: 'REVAL-VEH',
    date: '2025-12-31',
    description: 'Revaluation of Electric Delivery Van #1',
    sourceType: 'MANUAL',
    lines: up.lines
  };

  const upLedger = computeGeneralLedger(sc.accounts, [upEntry]);
  const upStatements = computeFinancialStatements(upLedger);
  assert.ok(upStatements.isBalanced, 'a revaluation must not unbalance the statement of financial position');
  assert.equal(upStatements.revaluationSurplus, 13000);
  assert.equal(upStatements.totalEquity, upStatements.shareCapital + upStatements.retainedEarningsClose + 13000);
  // Carrying amount is restated to fair value and accumulated depreciation is nil.
  const van = upStatements.nonCurrentAssets.find(a => a.name.includes('Delivery Vehicles'))!;
  assert.equal(van.nbv, 45000);
  assert.equal(van.accumDep, 0);
  // The surplus is other comprehensive income, not profit for the period.
  assert.equal(upStatements.netProfit, computeFinancialStatements(computeGeneralLedger(sc.accounts, [])).netProfit);

  const down = buildRevaluationJournal({
    cost: 40000,
    accumulatedDep: 8000,
    fairValue: 28000,
    costAccount: '1100',
    accumAccount: '1110',
    surplusAccount: '3200',
    lossAccount: '4900'
  });
  assert.equal(down.direction, 'DEFICIT');
  assert.equal(down.revaluationAmount, -4000);
  assert.ok(validateJournalBalance(down.lines).valid);

  const downEntry: JournalEntryRecord = { ...upEntry, lines: down.lines };
  const downStatements = computeFinancialStatements(computeGeneralLedger(sc.accounts, [downEntry]));
  assert.ok(downStatements.isBalanced);
  assert.equal(downStatements.revaluationSurplus, 0, 'a downward revaluation may not create a negative surplus');
  assert.equal(downStatements.otherIncome, -4000);
});

/* ------------------------------------------------------------------ *
 * 7. Closing is safe under arbitrary nominal activity
 * ------------------------------------------------------------------ */

test('Property: closing keeps assets equal to liabilities plus equity', () => {
  const opening = MULTI_COMPANY_SCENARIOS[0].accounts;

  const line = fc.record({
    code: fc.constantFrom('4000', '4100', '5000', '5100', '5700'),
    debit: fc.integer({ min: 0, max: 500000 }).map(n => n / 100),
    credit: fc.integer({ min: 0, max: 500000 }).map(n => n / 100)
  });
  // A journal is a list of lines; a posting run is a list of journals.
  const journalArb = fc.array(line, { minLength: 1, maxLength: 4 });
  const runArb = fc.array(journalArb, { minLength: 1, maxLength: 4 });

  fc.assert(
    fc.property(runArb, journals => {
      const entries: JournalEntryRecord[] = journals
        .map((lines, i) => {
          const totalDr = r2(lines.reduce((s, l) => s + l.debit, 0));
          const totalCr = r2(lines.reduce((s, l) => s + l.credit, 0));
          // Balance the generated journal by parking the difference on cash so
          // every generated entry is a valid posting.
          const diff = r2(totalDr - totalCr);
          const all = [
            ...lines
              .filter(l => l.debit > 0 || l.credit > 0)
              .map(l => ({ accountCode: l.code, debit: l.debit, credit: l.credit })),
            ...(Math.abs(diff) > 0.005
              ? [{ accountCode: '1200', debit: diff < 0 ? -diff : 0, credit: diff > 0 ? diff : 0 }]
              : [])
          ];
          if (all.length < 2) return null;
          return {
            id: `gen-${i}`,
            reference: `GEN-${i}`,
            date: '2025-06-30',
            description: 'generated',
            sourceType: 'MANUAL',
            lines: all
          };
        })
        .filter((e): e is JournalEntryRecord => e !== null);

      const before = computeFinancialStatements(computeGeneralLedger(opening, entries));
      if (!before.isBalanced) return true;

      const draft = buildClosingJournal(computeGeneralLedger(opening, entries), '2025-12-31');
      if (!draft) return true;
      assert.ok(validateJournalBalance(draft.lines).valid);

      const after = computeFinancialStatements(
        computeGeneralLedger(opening, [...entries, journal(draft)], { excludeClosing: true })
      );
      assert.ok(after.isBalanced, 'closing must leave the balance sheet reconciled');
      assert.equal(r2(after.totalAssets), r2(before.totalAssets));
      assert.equal(r2(after.totalEquity), r2(before.totalEquity));
      return true;
    }),
    { numRuns: 250 }
  );
});
