import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import {
  calculateAnnualDepreciation,
  computeCashFlowStatement,
  computeFinancialStatements,
  computeGeneralLedger,
  defaultPresentationFor,
  earlyAdoptionNote,
  isEarlyAdoption,
  longDate,
  suggestBankFeedMatches,
  validateJournalBalance,
  type AccountDef,
  type BankFeedItem,
  type JournalEntryRecord,
  type OpenDocCandidate
} from '../accounting-engine';
import { MULTI_COMPANY_SCENARIOS, applyChartStructure, type ScenarioSeed } from '../scenarios';
import { JURISDICTION_NOTES } from '../curriculum';
import { INTERNSHIP_MISSIONS } from '../internship-missions';
import {
  ACCA_EXAM_SECTION_A,
  SECTION_A_TOPICS,
  ACCA_EXAM_SECTION_B,
  EXAM_MAX_SCORE,
  SECTION_B_GROUPS,
  publicExamQuestions
} from '../exam-bank';

/* ------------------------------------------------------------------ *
 * These tests IMPORT the engine. Earlier versions parsed the source
 * with regexes and re-implemented the formulas inline, which meant a
 * green suite could coexist with a broken engine.
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 1. Opening data
 * ------------------------------------------------------------------ */

test('All 3 scenarios have balanced opening Trial Balances', () => {
  assert.equal(MULTI_COMPANY_SCENARIOS.length, 3, 'Expected Retail, SaaS and Manufacturing');

  for (const sc of MULTI_COMPANY_SCENARIOS) {
    const dr = sc.accounts.reduce((a, x) => a + x.openingDr, 0);
    const cr = sc.accounts.reduce((a, x) => a + x.openingCr, 0);
    assert.ok(dr > 0, `${sc.slug} should have positive opening debits`);
    assert.equal(dr, cr, `${sc.slug} opening Trial Balance mismatch: Dr ${dr} !== Cr ${cr}`);
  }
});

/**
 * Opening accumulated depreciation at 1 Jan 2025 is DERIVED from the purchase
 * date. Hard-coded figures drifted once already (Atlas was seeded at 36,000
 * for machinery when two years of 20% reducing balance give 64,800, which put
 * the Statement of Financial Position out by 28,800 with nothing to explain
 * it). This test makes the derivation the source of truth.
 */
function openingAccumulatedDepreciation(asset: {
  purchaseDate: string;
  cost: number;
  residualValue: number;
  usefulLifeYrs: number;
  method: 'STRAIGHT_LINE' | 'REDUCING_BALANCE';
  ratePercent: number;
}): number {
  // Opening balances are stated at 1 Jan 2025 (the engine books them there).
  const years = 2025 - Number(asset.purchaseDate.slice(0, 4));
  let accum = 0;
  let nbv = asset.cost;

  for (let i = 0; i < years && nbv > asset.residualValue; i++) {
    const raw =
      asset.method === 'STRAIGHT_LINE'
        ? (asset.cost - asset.residualValue) / Math.max(1, asset.usefulLifeYrs)
        : nbv * (asset.ratePercent / 100);
    const charge = Math.min(raw, nbv - asset.residualValue);
    accum += charge;
    nbv -= charge;
  }
  return Math.round(accum * 100) / 100;
}

test('Opening accumulated depreciation matches the purchase date, and the register matches the ledger', () => {
  for (const sc of MULTI_COMPANY_SCENARIOS) {
    assert.equal(sc.fiscalYearEnd, '2025-12-31', `${sc.slug}: derivation assumes a 31 Dec year end`);

    for (const asset of sc.fixedAssets) {
      const expected = openingAccumulatedDepreciation(asset);
      assert.equal(
        asset.accumulatedDep,
        expected,
        `${sc.slug}/${asset.assetTag}: register says ${asset.accumulatedDep}, ` +
          `purchase date ${asset.purchaseDate} implies ${expected}`
      );

      const accumAccount = sc.accounts.find(a => a.code === asset.accumAccount);
      assert.ok(accumAccount, `${sc.slug}: no account ${asset.accumAccount} for ${asset.assetTag}`);
      assert.equal(
        accumAccount.openingCr,
        expected,
        `${sc.slug}/${asset.accumAccount}: opening credit ${accumAccount.openingCr} ` +
          `does not agree with the register (${expected})`
      );

      const costAccount = sc.accounts.find(a => a.code === asset.costAccount);
      assert.ok(costAccount, `${sc.slug}: no account ${asset.costAccount} for ${asset.assetTag}`);
      assert.equal(
        costAccount.openingDr,
        asset.cost,
        `${sc.slug}/${asset.costAccount}: opening debit ${costAccount.openingDr} ` +
          `does not agree with asset cost ${asset.cost}`
      );
    }
  }
});

/* ------------------------------------------------------------------ *
 * 2. IAS 16 depreciation — called, not re-implemented
 * ------------------------------------------------------------------ */

test('IAS 16 Straight-Line and Reducing Balance depreciation formulas are accurate', () => {
  const calc = calculateAnnualDepreciation;

  assert.equal(calc({ cost: 40000, residualValue: 0, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 8000 }), 8000);
  assert.equal(calc({ cost: 25000, residualValue: 0, usefulLifeYrs: 5, method: 'REDUCING_BALANCE', ratePercent: 20, accumulatedDep: 5000 }), 4000);

  // Atlas after the corrected opening balances.
  assert.equal(calc({ cost: 180000, residualValue: 10000, usefulLifeYrs: 10, method: 'REDUCING_BALANCE', ratePercent: 20, accumulatedDep: 64800 }), 23040);
  assert.equal(calc({ cost: 220000, residualValue: 20000, usefulLifeYrs: 40, method: 'STRAIGHT_LINE', ratePercent: 2.5, accumulatedDep: 20000 }), 5000);

  // Fully depreciated down to residual value must charge nothing.
  assert.equal(calc({ cost: 10000, residualValue: 1000, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 9000 }), 0);
  assert.equal(calc({ cost: 10000, residualValue: 1000, usefulLifeYrs: 5, method: 'REDUCING_BALANCE', ratePercent: 20, accumulatedDep: 9000 }), 0);

  // Never depreciate below residual value. Depreciable amount is
  // (10,000 - 9,500) = 500, so the annual straight-line charge is 100
  // and the cap binds once NBV is within 100 of residual.
  assert.equal(calc({ cost: 10000, residualValue: 9500, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 0 }), 100);
  assert.equal(calc({ cost: 10000, residualValue: 9500, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 400 }), 100);
  assert.equal(calc({ cost: 10000, residualValue: 9500, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 450 }), 50, 'Cap must stop NBV at residual');
  assert.equal(calc({ cost: 10000, residualValue: 9500, usefulLifeYrs: 5, method: 'STRAIGHT_LINE', ratePercent: 20, accumulatedDep: 9500 }), 0, 'At residual, no further charge');
});

/* ------------------------------------------------------------------ *
 * 3. Defect 1 — unknown account codes must throw, never skip
 * ------------------------------------------------------------------ */

test('A journal posting to an unknown account code throws instead of silently vanishing', () => {
  const accounts: AccountDef[] = [
    { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
    { code: '4000', name: 'Sales', category: 'Income', subtype: 'REV', normalSide: 'Cr', openingDr: 0, openingCr: 0 }
  ];

  const ok: JournalEntryRecord = {
    id: 'j1',
    reference: 'S-1',
    date: '2025-06-30',
    description: 'Cash sale',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '1200', debit: 100, credit: 0 },
      { accountCode: '4000', debit: 0, credit: 100 }
    ]
  };
  assert.doesNotThrow(() => computeGeneralLedger(accounts, [ok]));

  const ghost: JournalEntryRecord = {
    ...ok,
    id: 'j2',
    reference: 'S-2',
    lines: [
      { accountCode: '9999', debit: 100, credit: 0 },
      { accountCode: '4000', debit: 0, credit: 100 }
    ]
  };
  assert.throws(
    () => computeGeneralLedger(accounts, [ghost]),
    /unknown account code.*9999/i,
    'Dropping the line silently would leave the SFP out by 100 with no error'
  );
});

/* ------------------------------------------------------------------ *
 * 4. Defect 3 — a reversal is a contra entry, never a deletion
 * ------------------------------------------------------------------ */

test('Reversing a journal adds a contra entry; the original stays in the ledger', () => {
  const accounts: AccountDef[] = [
    { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
    { code: '4000', name: 'Sales', category: 'Income', subtype: 'REV', normalSide: 'Cr', openingDr: 0, openingCr: 0 }
  ];

  const original: JournalEntryRecord = {
    id: 'j1',
    reference: 'S-1',
    date: '2025-06-30',
    description: 'Cash sale',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '1200', debit: 1000, credit: 0 },
      { accountCode: '4000', debit: 0, credit: 1000 }
    ]
  };
  const contra: JournalEntryRecord = {
    id: 'j2',
    reference: 'REV-S-1',
    date: '2025-07-01',
    description: 'Reversal of S-1',
    sourceType: 'REVERSAL',
    reversalOf: 'j1',
    lines: [
      { accountCode: '4000', debit: 1000, credit: 0 },
      { accountCode: '1200', debit: 0, credit: 1000 }
    ]
  };
  original.reversedBy = 'j2';

  const ledger = computeGeneralLedger(accounts, [original, contra]);

  assert.equal(
    ledger['4000'].entries.length,
    2,
    'Both the original and the contra must be present — deleting the original would leave a gap in the audit trail'
  );
  // Math.abs: a settled net of zero can surface as -0, and strict
  // equality distinguishes -0 from 0.
  assert.ok(Math.abs(ledger['4000'].balance) < 0.005, `Sales must net to zero, got ${ledger['4000'].balance}`);
  assert.ok(Math.abs(ledger['1200'].balance) < 0.005, `Cash must net to zero after reversal, got ${ledger['1200'].balance}`);
});

/* ------------------------------------------------------------------ *
 * 5. Defect 4 — auto-match ranks candidates, it does not take the
 *    first document with the right amount
 * ------------------------------------------------------------------ */

const tx = (over: Partial<BankFeedItem>): BankFeedItem => ({
  id: 't1',
  date: '2025-03-01',
  description: 'Payment received',
  reference: '',
  amount: 12000,
  status: 'UNMATCHED',
  ...over
});

const doc = (over: Partial<OpenDocCandidate>): OpenDocCandidate => ({
  id: 'd1',
  type: 'INVOICE',
  number: 'INV-101',
  counterparty: 'Beta Ltd',
  totalAmount: 12000,
  status: 'OPEN',
  issueDate: '2025-01-01',
  dueDate: '2025-02-01',
  ...over
});

test('Auto-match prefers the document actually named on the statement line', () => {
  const older = doc({ id: 'older', number: 'INV-101', counterparty: 'Beta Ltd' });
  const referenced = doc({ id: 'ref', number: 'INV-202', counterparty: 'Alpha Ltd', issueDate: '2025-02-01', dueDate: '2025-03-05' });

  const result = suggestBankFeedMatches([tx({ reference: 'INV-202', description: 'Transfer ref INV-202' })], [older, referenced]);

  assert.equal(result['t1']?.docId, 'ref', 'The older document was listed first and must NOT win on amount alone');
  assert.equal(result['t1']?.confidence, 'EXACT');
});

test('Auto-match falls back to the oldest open document when the evidence is equal', () => {
  const newer = doc({ id: 'newer', number: 'INV-200', dueDate: '2025-03-15', issueDate: '2025-02-10' });
  const older = doc({ id: 'older', number: 'INV-199', dueDate: '2025-03-01', issueDate: '2025-02-01' });

  const result = suggestBankFeedMatches([tx({ description: 'Incoming payment' })], [newer, older]);

  assert.equal(result['t1']?.docId, 'older', 'Equal-amount ties must settle FIFO, oldest document first');
  assert.equal(result['t1']?.confidence, 'HIGH');
});

test('Auto-match only suggests the matching direction (inflow => invoice, outflow => bill)', () => {
  const invoice = doc({ id: 'inv', type: 'INVOICE', totalAmount: 5000 });
  const bill = doc({ id: 'bill', type: 'BILL', totalAmount: 5000 });

  const inflow = suggestBankFeedMatches([tx({ amount: 5000 })], [invoice, bill]);
  assert.equal(inflow['t1']?.docId, 'inv');

  const outflow = suggestBankFeedMatches([tx({ amount: -5000 })], [invoice, bill]);
  assert.equal(outflow['t1']?.docId, 'bill');
});

test('A reconciled bank line is never suggested a second time', () => {
  const alreadyDone = tx({ id: 'done', status: 'RECONCILED', reference: 'INV-101' });
  const open = doc({ id: 'd', number: 'INV-101' });

  const result = suggestBankFeedMatches([alreadyDone], [open]);
  assert.equal(result['done'], undefined, 'A reconciled line must not be re-offered for matching');
});

/* ------------------------------------------------------------------ *
 * 6. Journal validation
 * ------------------------------------------------------------------ */

test('validateJournalBalance rejects unbalanced and one-sided journals', () => {
  assert.equal(validateJournalBalance([{ accountCode: '1200', debit: 100, credit: 0 }]).valid, false, 'Needs at least 2 lines');
  assert.equal(validateJournalBalance([]).valid, false);

  const unbalanced = validateJournalBalance([
    { accountCode: '1200', debit: 100, credit: 0 },
    { accountCode: '4000', debit: 0, credit: 90 }
  ]);
  assert.equal(unbalanced.valid, false, 'Dr 100 vs Cr 90 must be rejected');
  assert.equal(unbalanced.totalDr, 100);
  assert.equal(unbalanced.totalCr, 90);

  assert.equal(
    validateJournalBalance([
      { accountCode: '1200', debit: 100, credit: 0 },
      { accountCode: '4000', debit: 0, credit: 100 }
    ]).valid,
    true
  );
});

/* ------------------------------------------------------------------ *
 * 7. Property tests — the invariants an accountant checks by eye,
 *    verified over hundreds of generated postings
 * ------------------------------------------------------------------ */

/** Journal built from debit/credit pairs so it is balanced by construction. */
const postingsArb = (codes: string[]) =>
  fc
    .array(
      fc.record({
        debitCode: fc.constantFrom(...codes),
        creditCode: fc.constantFrom(...codes),
        amount: fc.integer({ min: 1, max: 250_000 })
      }),
      { minLength: 1, maxLength: 4 }
    )
    .map(pairs =>
      pairs.flatMap((p, i) => [
        { accountCode: p.debitCode, debit: p.amount, credit: 0, _i: i },
        { accountCode: p.creditCode, debit: 0, credit: p.amount, _i: i }
      ])
    )
    .map(lines => ({
      id: 'j',
      reference: 'PROP',
      date: '2025-06-30',
      description: 'Property-generated balanced journal',
      sourceType: 'MANUAL',
      lines: lines.map(({ accountCode, debit, credit }) => ({ accountCode, debit, credit }))
    }));

/** Real scenario chart + N balanced journals posted against it. */
const scenarioWithPostings = fc
  .constantFrom(...MULTI_COMPANY_SCENARIOS)
  .chain(scenario =>
    fc
      .array(postingsArb(scenario.accounts.map(a => a.code)), { minLength: 1, maxLength: 6 })
      .map(journals => ({ scenario, journals }))
  );

test('Property: the Trial Balance stays in balance under any balanced postings', () => {
  fc.assert(
    fc.property(scenarioWithPostings, ({ scenario, journals }) => {
      const ledger = computeGeneralLedger(scenario.accounts, journals);
      const codes = Object.keys(ledger);
      const totalDr = codes.reduce((a, c) => a + ledger[c].totalDr, 0);
      const totalCr = codes.reduce((a, c) => a + ledger[c].totalCr, 0);

      assert.equal(
        Math.round(totalDr * 100),
        Math.round(totalCr * 100),
        `${scenario.slug}: Trial Balance out by ${Math.round((totalDr - totalCr) * 100) / 100}`
      );
    }),
    { numRuns: 200 }
  );
});

test('Property: Assets = Liabilities + Equity after valid postings', () => {
  fc.assert(
    fc.property(scenarioWithPostings, ({ scenario, journals }) => {
      const ledger = computeGeneralLedger(scenario.accounts, journals);
      const st = computeFinancialStatements(ledger);

      assert.equal(
        Math.round(st.totalAssets * 100),
        Math.round(st.totalEquityAndLiabilities * 100),
        `${scenario.slug}: A ${st.totalAssets} !== L+E ${st.totalEquityAndLiabilities}`
      );
      assert.equal(st.isBalanced, true, `${scenario.slug}: statements reported as unbalanced`);
    }),
    { numRuns: 200 }
  );
});

/* ------------------------------------------------------------------ *
 * 8. Internship missions — read from the data, not a regex over it
 * ------------------------------------------------------------------ */

test('All 3 missions define 6 ordered close steps with balanced Back-on-Track journals', () => {
  for (const slug of ['meridian-retail', 'cloudpulse-saas', 'atlas-manufacturing']) {
    const mission = INTERNSHIP_MISSIONS[slug];
    assert.ok(mission, `Missing mission for ${slug}`);
    assert.equal(mission.steps.length, 6, `${slug}: expected 6 close steps`);

    assert.deepEqual(
      mission.steps.map(s => s.order),
      [1, 2, 3, 4, 5, 6],
      `${slug}: steps must be ordered 1..6 with no gaps`
    );

    const withJournal = mission.steps.filter(s => s.backOnTrackJournal);
    assert.equal(withJournal.length, 1, `${slug}: expected exactly 1 Back-on-Track adjusting journal`);

    const lines = withJournal[0].backOnTrackJournal!.lines;
    const dr = lines.reduce((a, l) => a + l.debit, 0);
    const cr = lines.reduce((a, l) => a + l.credit, 0);

    assert.ok(dr > 0, `${slug}: Back-on-Track journal must have positive debits`);
    assert.equal(dr, cr, `${slug}: Back-on-Track journal out of balance (Dr ${dr} !== Cr ${cr})`);

    for (const step of mission.steps) {
      assert.ok(step.title.trim(), `${slug}/${step.id}: missing title`);
      assert.ok(step.modelAnswer.trim(), `${slug}/${step.id}: missing model answer`);
      assert.ok(step.accaChapter.trim(), `${slug}/${step.id}: missing ACCA chapter`);
    }
  }
});

/* ------------------------------------------------------------------ *
 * 9. Exam paper — must match the ACCA FA two-hour CBE described in
 *    "Approach to examining the syllabus" (Sept 2026 – June 2027):
 *    35 two-mark Section A OTQs + two 15-mark Section B multi-task
 *    questions = 100 marks.
 * ------------------------------------------------------------------ */

test('Section A has 35 two-mark objective test questions', () => {
  // The paper is one question per syllabus topic — 35 OTQs — drawn from a
  // bank that carries a second question behind every topic, so a retake
  // is a different paper with identical coverage (F-12).
  assert.equal(SECTION_A_TOPICS.length, 35, 'Study guide: Section A contains 35 two-mark OTQs');
  assert.equal(
    ACCA_EXAM_SECTION_A.length,
    SECTION_A_TOPICS.length * 2,
    'every topic needs an unseen alternative behind it'
  );

  const ids = new Set<string>();
  for (const q of ACCA_EXAM_SECTION_A) {
    assert.ok(!ids.has(q.id), `duplicate question id ${q.id}`);
    ids.add(q.id);

    assert.equal(q.options.length, 4, `${q.id}: needs exactly 4 options`);
    assert.ok(
      Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length,
      `${q.id}: answer index ${q.answer} is outside the option list`
    );
    assert.ok(q.q.trim().length > 20, `${q.id}: question text too short`);
    assert.ok(q.topic.trim().length > 0, `${q.id}: missing topic`);
    assert.ok(q.explanation.trim().length > 10, `${q.id}: missing worked solution`);
  }
});

test('Section B is two 15-mark multi-task questions', () => {
  assert.equal(SECTION_B_GROUPS.length, 2, 'Study guide: Section B contains two multi-task questions');

  for (const group of SECTION_B_GROUPS) {
    const parts = ACCA_EXAM_SECTION_B.filter(t => t.task === group.id);
    assert.equal(parts.length, 5, `${group.id}: expected 5 sub-parts`);

    const marks = parts.reduce((a, t) => a + t.marks, 0);
    assert.equal(marks, 15, `${group.id}: sub-parts must total 15 marks, got ${marks}`);

    assert.ok(group.title.trim().length > 0, `${group.id}: missing title`);
    assert.ok(group.scenario.trim().length > 50, `${group.id}: missing scenario text`);

    for (const t of parts) {
      assert.ok(Number.isFinite(t.expected), `${t.id}: expected figure must be a number`);
      assert.ok(t.label.trim().length > 0, `${t.id}: missing label`);
      assert.ok(t.working.trim().length > 10, `${t.id}: missing worked solution`);
    }
  }

  const ids = ACCA_EXAM_SECTION_B.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length, 'Section B part ids must be unique');
});

test('The paper totals 100 marks, matching the ACCA FA CBE', () => {
  // Marks are a property of the paper — one question per topic — not of
  // how many questions the bank happens to hold.
  const sectionA = SECTION_A_TOPICS.length * 2;
  const sectionB = ACCA_EXAM_SECTION_B.reduce((a, t) => a + t.marks, 0);

  assert.equal(sectionA, 70, 'Section A must be 70 marks (35 × 2)');
  assert.equal(sectionB, 30, 'Section B must be 30 marks (2 × 15)');
  assert.equal(EXAM_MAX_SCORE, sectionA + sectionB, 'EXAM_MAX_SCORE must equal the sum of both sections');
  assert.equal(EXAM_MAX_SCORE, 100);
});

test('The public exam payload never leaks marking keys or solutions', () => {
  const payload = publicExamQuestions();

  for (const q of payload.sectionA) {
    assert.deepEqual(
      Object.keys(q).sort(),
      ['id', 'options', 'q', 'topic'],
      `${q.id}: public question must not expose the answer or explanation`
    );
  }
  for (const t of payload.sectionB) {
    assert.deepEqual(
      Object.keys(t).sort(),
      ['id', 'label', 'marks', 'task'],
      `${t.id}: public task must not expose the expected figure or working`
    );
  }
  for (const g of payload.sectionBGroups) {
    assert.deepEqual(Object.keys(g).sort(), ['id', 'scenario', 'title']);
  }

  const serialised = JSON.stringify(payload);
  for (const forbidden of ['"answer"', '"explanation"', '"expected"', '"working"']) {
    assert.ok(!serialised.includes(forbidden), `public payload must not contain ${forbidden}`);
  }

  assert.equal(payload.maxScore, EXAM_MAX_SCORE);
  assert.equal(payload.sectionA.length, ACCA_EXAM_SECTION_A.length);
  assert.equal(payload.sectionB.length, ACCA_EXAM_SECTION_B.length);
  assert.equal(payload.sectionBGroups.length, SECTION_B_GROUPS.length);
});

/* ------------------------------------------------------------------ *
 * 10. IAS 7 — statement of cash flows (syllabus outcome G5)
 * ------------------------------------------------------------------ */

test('IAS 7: interest paid is Financing and interest received is Investing (IFRS 18)', () => {
  const accounts: AccountDef[] = [
    { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 10000, openingCr: 0, role: 'CASH' },
    { code: '1100', name: 'Plant - Cost', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
    { code: '3000', name: 'Ordinary Share Capital', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 0, role: 'SHARE_CAPITAL' },
    { code: '2300', name: 'Bank Loan', category: 'Liability', subtype: 'NCL', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
    { code: '4000', name: 'Sales', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
    { code: '4100', name: 'Investment Income', category: 'Income', subtype: 'INV_INC', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
    { code: '5400', name: 'Depreciation Expense', category: 'Expense', subtype: 'OPEX', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
    { code: '5700', name: 'Finance Costs', category: 'Expense', subtype: 'FIN', normalSide: 'Dr', openingDr: 0, openingCr: 0 }
  ];

  const journals: JournalEntryRecord[] = [
    { id: 'j1', reference: 'INT-P', date: '2025-06-30', description: 'Interest paid', sourceType: 'MANUAL',
      lines: [{ accountCode: '5700', debit: 500, credit: 0 }, { accountCode: '1200', debit: 0, credit: 500 }] },
    { id: 'j2', reference: 'INT-R', date: '2025-06-30', description: 'Interest received', sourceType: 'MANUAL',
      lines: [{ accountCode: '1200', debit: 300, credit: 0 }, { accountCode: '4100', debit: 0, credit: 300 }] },
    { id: 'j3', reference: 'BUY-FA', date: '2025-06-30', description: 'Buy plant', sourceType: 'MANUAL',
      lines: [{ accountCode: '1100', debit: 2000, credit: 0 }, { accountCode: '1200', debit: 0, credit: 2000 }] },
    { id: 'j4', reference: 'ISSUE', date: '2025-06-30', description: 'Issue shares', sourceType: 'MANUAL',
      lines: [{ accountCode: '1200', debit: 5000, credit: 0 }, { accountCode: '3000', debit: 0, credit: 5000 }] },
    { id: 'j5', reference: 'BORROW', date: '2025-06-30', description: 'Borrow', sourceType: 'MANUAL',
      lines: [{ accountCode: '1200', debit: 4000, credit: 0 }, { accountCode: '2300', debit: 0, credit: 4000 }] },
    { id: 'j6', reference: 'SALE', date: '2025-06-30', description: 'Cash sale', sourceType: 'MANUAL',
      lines: [{ accountCode: '1200', debit: 1000, credit: 0 }, { accountCode: '4000', debit: 0, credit: 1000 }] }
  ];

  const ledger = computeGeneralLedger(accounts, journals);
  const cf = computeCashFlowStatement(ledger, journals, computeFinancialStatements(ledger));
  const section = (id: 'OPERATING' | 'INVESTING' | 'FINANCING') => cf.sections.find(s => s.id === id)!;
  const labels = (id: 'OPERATING' | 'INVESTING' | 'FINANCING') => section(id).lines.map(l => l.label);

  assert.ok(labels('FINANCING').includes('Interest paid'), 'IFRS 18: interest paid belongs in Financing');
  assert.ok(labels('FINANCING').includes('Proceeds from borrowings'));
  assert.ok(labels('FINANCING').includes('Proceeds from issue of share capital'));
  assert.ok(labels('INVESTING').includes('Interest received'), 'IFRS 18: interest received belongs in Investing');
  assert.ok(labels('INVESTING').includes('Purchase of non-current assets'));

  assert.equal(section('OPERATING').subtotal, 1000, 'only the cash sale is an operating flow');
  assert.equal(section('INVESTING').subtotal, -1700, '$300 interest received less $2,000 for plant');
  assert.equal(section('FINANCING').subtotal, 8500, '$5,000 shares + $4,000 loan less $500 interest paid');

  assert.equal(cf.openingCash, 10000);
  assert.equal(cf.closingCash, 17800, '10,000 − 500 + 300 − 2,000 + 5,000 + 4,000 + 1,000');
  assert.equal(cf.netChange, 7800);
  assert.equal(cf.isReconciled, true, 'the three subtotals must add to the movement in cash');
});

test('Opening cash equals the cash accounts and an untouched period shows no movement', () => {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const ledger = computeGeneralLedger(scenario.accounts, []);
    const cf = computeCashFlowStatement(ledger, [], computeFinancialStatements(ledger));

    const expected = scenario.accounts
      .filter(a => a.subtype === 'CA' && /cash|bank/i.test(a.name))
      .reduce((s, a) => s + a.openingDr - a.openingCr, 0);

    assert.equal(cf.openingCash, expected, `${scenario.slug}: opening cash`);
    assert.equal(cf.closingCash, expected, `${scenario.slug}: no postings, no movement`);
    assert.equal(cf.netChange, 0, `${scenario.slug}: net change`);
    assert.equal(cf.isReconciled, true, `${scenario.slug}: must reconcile on opening balances alone`);
  }
});

/** Account pools grouped the way the app actually moves cash. */
function realisticChart(scenario: ScenarioSeed) {
  const pick = (pred: (a: AccountDef) => boolean) => scenario.accounts.filter(pred).map(a => a.code);
  const isCash = (a: AccountDef) => a.subtype === 'CA' && /cash|bank/i.test(a.name);
  return {
    cash: pick(isCash),
    opPnl: pick(a => a.subtype === 'OP_INC' || a.subtype === 'COS' || a.subtype === 'OPEX'),
    current: pick(a => (a.subtype === 'CA' && !isCash(a)) || a.subtype === 'CL'),
    nca: pick(a => a.subtype === 'NCA' || a.subtype === 'NCA_Contra'),
    ncl: pick(a => a.subtype === 'NCL'),
    eq: pick(a => a.subtype === 'EQ'),
    fin: pick(a => a.subtype === 'FIN'),
    invInc: pick(a => a.subtype === 'INV_INC')
  };
}

/**
 * Journals shaped the way this app produces them: cash against an operating
 * P&L account, a working capital account, a non-current asset, borrowings,
 * equity, interest — plus the non-cash accruals and depreciation charges that
 * pair an operating P&L account with a balance sheet account.
 *
 * Deliberately narrower than a fully random generator: pairing a financing
 * cost with a generic accrual account is a journal shape no part of this
 * application produces, and the indirect method is not built to explain one.
 */
const realisticPostings = fc.constantFrom(...MULTI_COMPANY_SCENARIOS).chain(scenario => {
  const c = realisticChart(scenario);

  const candidates: Array<[string[], string[]]> = [
    [c.cash, c.opPnl],
    [c.cash, c.current],
    [c.cash, c.nca],
    [c.cash, c.ncl],
    [c.cash, c.eq],
    [c.cash, c.fin],
    [c.cash, c.invInc],
    [c.opPnl, c.current],
    [c.opPnl, c.nca]
  ];
  const pairs = candidates.filter(([debitPool, creditPool]) => debitPool.length > 0 && creditPool.length > 0);

  return fc
    .array(
      fc.record({
        pair: fc.integer({ min: 0, max: Math.max(0, pairs.length - 1) }),
        salt: fc.integer({ min: 0, max: 999 }),
        amount: fc.integer({ min: 1, max: 100_000 }),
        flip: fc.boolean()
      }),
      { minLength: 1, maxLength: 8 }
    )
    .map(specs =>
      specs.map((s, i): JournalEntryRecord => {
        const [left, right] = pairs[s.pair];
        const debitCode = s.flip ? right[s.salt % right.length] : left[s.salt % left.length];
        const creditCode = s.flip ? left[s.salt % left.length] : right[s.salt % right.length];
        return {
          id: `j${i}`,
          reference: `CF-${i}`,
          date: '2025-06-30',
          description: 'Generated cash flow posting',
          sourceType: 'MANUAL',
          lines: [
            { accountCode: debitCode, debit: s.amount, credit: 0 },
            { accountCode: creditCode, debit: 0, credit: s.amount }
          ]
        };
      })
    )
    .map(journals => ({ scenario, journals }));
});

test('Property: the statement of cash flows always reconciles', () => {
  fc.assert(
    fc.property(realisticPostings, ({ scenario, journals }) => {
      const ledger = computeGeneralLedger(scenario.accounts, journals);
      const cf = computeCashFlowStatement(ledger, journals, computeFinancialStatements(ledger));

      const subtotalSum = cf.sections.reduce((s, sec) => s + sec.subtotal, 0);

      assert.equal(cf.isReconciled, true,
        `${scenario.slug}: sections do not sum to the movement in cash`);
      assert.equal(Math.round(subtotalSum * 100), Math.round(cf.netChange * 100),
        `${scenario.slug}: subtotals ${subtotalSum} !== net change ${cf.netChange}`);
      assert.equal(Math.round((cf.closingCash - cf.openingCash) * 100), Math.round(cf.netChange * 100),
        `${scenario.slug}: net change must be closing less opening cash`);

      // The indirect-method walk must explain the operating subtotal rather
      // than leaning on the residual line to make the section add up.
      const operating = cf.sections.find(s => s.id === 'OPERATING')!;
      const shown = operating.lines.filter(l => !l.emphasis).reduce((s, l) => s + l.amount, 0);
      assert.ok(Math.abs(shown - operating.subtotal) < 0.01,
        `${scenario.slug}: operating movements total ${shown} but the subtotal is ${operating.subtotal}`);

      // Cash the ledger reports must match what the statement opens and closes on.
      const ledgerCash = scenario.accounts
        .filter(a => a.subtype === 'CA' && /cash|bank/i.test(a.name))
        .reduce((s, a) => s + (ledger[a.code]?.balance ?? 0), 0);
      assert.equal(Math.round(cf.closingCash * 100), Math.round(ledgerCash * 100),
        `${scenario.slug}: closing cash must agree with the ledger`);
    }),
    { numRuns: 200 }
  );
});

test('Property: income tax posts into the IFRS 18 income tax category', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...MULTI_COMPANY_SCENARIOS),
      fc.integer({ min: 1, max: 250_000 }),
      (scenario, tax) => {
        const accounts = scenario.accounts.map(a =>
          a.code === '5600' ? { ...a, openingDr: tax, openingCr: 0 } : a
        );
        const ledger = computeGeneralLedger(accounts, []);
        const statements = computeFinancialStatements(ledger);

        assert.equal(statements.incomeTaxExpense, tax, 'subtype TAX must feed the category');
        assert.equal(
          Math.round((statements.profitBeforeIncomeTax - statements.netProfit) * 100),
          Math.round(tax * 100),
          'profit for the period must be profit before income taxes less income tax expense'
        );
      }
    ),
    { numRuns: 50 }
  );
});

/* ------------------------------------------------------------------ *
 * 11. Scope guards — jurisdiction context must not become a scenario
 * ------------------------------------------------------------------ */

test('Jurisdiction notes are labelled as non-examinable context', () => {
  assert.ok(JURISDICTION_NOTES.length > 0, 'expected at least one jurisdiction note');

  for (const note of JURISDICTION_NOTES) {
    assert.ok(note.code && note.title && note.summary, `${note.code}: needs code, title and summary`);
    assert.ok(note.facts.length >= 3, `${note.code}: needs at least three facts`);
    assert.ok(/^https?:\/\//.test(note.url), `${note.code}: source must be a link`);
    assert.ok(
      /not acca fa examinable|context only|not examinable/i.test(note.caveat),
      `${note.code}: the caveat must say plainly that this is not examinable material`
    );
  }

  const nepal = JURISDICTION_NOTES.find(n => /nepal/i.test(n.code));
  assert.ok(nepal, 'expected a Nepal note covering NFRS adoption');
  assert.ok(
    JURISDICTION_NOTES.filter(n => /nepal/i.test(n.code)).length === 2,
    'expected both the NFRS and the tax-rate notes'
  );
});

test('The seeded companies stay in USD and FY2025 — Nepal is context only', () => {
  assert.equal(
    MULTI_COMPANY_SCENARIOS.length,
    3,
    'Nepal is study-hub context, not a fourth scenario'
  );

  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    assert.equal(scenario.currency, 'USD', `${scenario.slug}: currency must stay USD`);
    assert.equal(scenario.fiscalYearEnd, '2025-12-31', `${scenario.slug}: fiscal year must stay FY2025`);
  }
});

/* ------------------------------------------------------------------ *
 * F-09 — which presentation a period opens on
 * ------------------------------------------------------------------ */

test('F-09: a 2025 year opens on IAS 1 and a 2027 year on IFRS 18', () => {
  // IFRS 18 applies to annual periods beginning on or after 1 January
  // 2027. The default therefore follows the reporting period, not the
  // syllabus: every scenario the product ships is FY2025 and must open
  // on the standard that actually governs it.
  assert.equal(defaultPresentationFor('2025-12-31'), 'ias1');
  assert.equal(defaultPresentationFor('2026-12-31'), 'ias1', 'a 2026 period began before IFRS 18');
  assert.equal(defaultPresentationFor('2027-01-01'), 'ifrs18', 'the date IFRS 18 applies from');
  assert.equal(defaultPresentationFor('2027-12-31'), 'ifrs18', 'FY2027 opens on IFRS 18');
});

test('F-09: choosing IFRS 18 early carries the early-adoption disclosure', () => {
  // The toggle still offers IFRS 18 for a 2025 year — the syllabus
  // examines it — but the pack has to say what it is: early adoption,
  // permitted, disclosable, illustrative.
  assert.equal(isEarlyAdoption('2025-12-31', 'ifrs18'), true);
  const note = earlyAdoptionNote('2025-12-31', 'ifrs18');
  assert.ok(note, 'the disclosure must be present');
  assert.ok(note.includes('1 January 2027'), 'names the effective date');
  assert.ok(note.includes('early'), 'says the application is early');
  assert.ok(note.includes('31 December 2025'), 'names the period on screen');
  assert.ok(note.includes('discloses'), 'says what a real early adopter would disclose');
  assert.ok(note.includes('IAS 1'), 'says what the period would normally be presented under');

  // Nothing to disclose when nothing is early.
  assert.equal(earlyAdoptionNote('2025-12-31', 'ias1'), null, 'IAS 1 needs no note');
  assert.equal(earlyAdoptionNote('2027-12-31', 'ifrs18'), null, 'IFRS 18 in its own period needs no note');
  assert.equal(isEarlyAdoption('2027-12-31', 'ifrs18'), false);
});

test('F-09: statement dates are spelled from the period, not hardcoded', () => {
  assert.equal(longDate('2025-12-31'), '31 December 2025');
  assert.equal(longDate('2027-01-01'), '1 January 2027');
});

/* ------------------------------------------------------------------ *
 * F-10 — the indirect-method walk names its disposal adjustment
 * ------------------------------------------------------------------ */

/** The smallest chart a disposal can happen on: no openings, nothing to explain. */
function disposalChart(): AccountDef[] {
  return [
    { code: '1200', name: 'Cash at Bank', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 0, openingCr: 0, role: 'CASH' },
    { code: '1100', name: 'Plant', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 0, openingCr: 0 },
    { code: '1110', name: 'Accum. Depreciation', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 0, accumOf: '1100' },
    { code: '4900', name: 'Gain/(Loss) on Disposal of Assets', category: 'Income', subtype: 'OTHER', normalSide: 'Cr', openingDr: 0, openingCr: 0 },
    { code: '4100', name: 'Revenue', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 0 }
  ];
}

/** Cost 10,000, accumulated depreciation 8,000, proceeds 3,200 → gain 1,200. */
const gainDisposal: JournalEntryRecord = {
  id: 'disp-gain',
  reference: 'DISP-VAN',
  date: '2025-06-30',
  description: 'Disposal of van',
  sourceType: 'DISPOSAL',
  lines: [
    { accountCode: '1200', debit: 3200, credit: 0 },
    { accountCode: '1110', debit: 8000, credit: 0 },
    { accountCode: '1100', debit: 0, credit: 10000 },
    { accountCode: '4900', debit: 0, credit: 1200 }
  ]
};

test('F-10: a disposal gain is deducted from the operating walk; its proceeds are investing', () => {
  const chart = disposalChart();
  const ledger = computeGeneralLedger(chart, [gainDisposal]);
  const cf = computeCashFlowStatement(ledger, [gainDisposal], computeFinancialStatements(ledger));

  const operating = cf.sections.find(s => s.id === 'OPERATING')!;
  const investing = cf.sections.find(s => s.id === 'INVESTING')!;

  // The gain sits in operating profit through other income while the cash
  // lands in investing — the walk must take it back out BY NAME, the way
  // IAS 7.20(b) requires, rather than leaving it for the residual.
  const gainLine = operating.lines.find(l => l.label === 'Gain on disposal of non-current assets');
  assert.ok(gainLine, 'the gain must appear by name on the reconciliation');
  assert.equal(gainLine.amount, -1200, 'deducted from operating profit');

  assert.equal(
    investing.lines.find(l => l.label === 'Proceeds from disposal of non-current assets')?.amount,
    3200,
    'the proceeds are investing cash'
  );

  assert.equal(operating.subtotal, 0, 'a disposal moves no operating cash');
  assert.equal(cf.residual, 0, 'the gain must not reappear as an unexplained residual');
  assert.equal(
    operating.lines.some(l => l.flagged),
    false,
    'nothing left to flag'
  );
});

test('F-10: a loss on disposal is added back instead of being buried in the residual', () => {
  const lossDisposal: JournalEntryRecord = {
    id: 'disp-loss',
    reference: 'DISP-SCRAP',
    date: '2025-06-30',
    description: 'Scrap below carrying amount',
    sourceType: 'DISPOSAL',
    lines: [
      { accountCode: '1200', debit: 400, credit: 0 },
      { accountCode: '1110', debit: 9000, credit: 0 },
      { accountCode: '4900', debit: 600, credit: 0 },
      { accountCode: '1100', debit: 0, credit: 10000 }
    ]
  };

  const chart = disposalChart();
  const ledger = computeGeneralLedger(chart, [lossDisposal]);
  const cf = computeCashFlowStatement(ledger, [lossDisposal], computeFinancialStatements(ledger));

  const operating = cf.sections.find(s => s.id === 'OPERATING')!;
  const lossLine = operating.lines.find(l => l.label === 'Loss on disposal of non-current assets');
  assert.ok(lossLine, 'the loss must appear by name');
  assert.equal(lossLine.amount, 600, 'added back (IAS 7.20(c))');
  assert.equal(cf.residual, 0, 'the walk explains the section');
});

test('F-10: cash-flow categories follow the transaction, not whichever subtype a mixed journal touches', () => {
  // Both journals below touch the same two accounts — cash and the
  // disposal result. What decides the category is what else the entry is
  // about: the asset disposal is investing even though it credits the
  // income-result account, while the plain receipt of that account's
  // credit is operating cash and stays inside operating profit.
  const scrapReceipt: JournalEntryRecord = {
    id: 'scrap-receipt',
    reference: 'SCRAP-1',
    date: '2025-06-30',
    description: 'Cash settled straight to the result account',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '1200', debit: 500, credit: 0 },
      { accountCode: '4900', debit: 0, credit: 500 }
    ]
  };

  const chart = disposalChart();
  const journals = [scrapReceipt, gainDisposal];
  const ledger = computeGeneralLedger(chart, journals);
  const cf = computeCashFlowStatement(ledger, journals, computeFinancialStatements(ledger));

  const operating = cf.sections.find(s => s.id === 'OPERATING')!;
  const investing = cf.sections.find(s => s.id === 'INVESTING')!;

  assert.equal(operating.subtotal, 500, 'only the receipt is operating cash');
  assert.equal(
    investing.lines.find(l => l.label === 'Proceeds from disposal of non-current assets')?.amount,
    3200,
    'the asset disposal is investing'
  );

  // Only the disposal's 1,200 is taken back out of operating profit; the
  // 500 that arrived as operating cash stays, because it did.
  const gainLine = operating.lines.find(l => l.label === 'Gain on disposal of non-current assets');
  assert.ok(gainLine);
  assert.equal(gainLine.amount, -1200, 'the operating half of the account is not a disposal gain');
  assert.equal(cf.residual, 0, 'the schedule explains the section either way');
});

test('F-10: a remainder the walk cannot explain is flagged, not passed off as a normal line', () => {
  // One journal, three sides: cash, an asset and income. The asset side
  // puts the whole 100 in investing, so the 40 of income has no operating
  // cash behind it — the schedule cannot explain that, and must say so.
  const mixed: JournalEntryRecord = {
    id: 'mixed-1',
    reference: 'MIX-1',
    date: '2025-06-30',
    description: 'Cash for an asset with an income element',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '1200', debit: 100, credit: 0 },
      { accountCode: '1100', debit: 0, credit: 60 },
      { accountCode: '4100', debit: 0, credit: 40 }
    ]
  };

  const chart = disposalChart();
  const ledger = computeGeneralLedger(chart, [mixed]);
  const cf = computeCashFlowStatement(ledger, [mixed], computeFinancialStatements(ledger));

  const operating = cf.sections.find(s => s.id === 'OPERATING')!;
  const investing = cf.sections.find(s => s.id === 'INVESTING')!;

  assert.equal(investing.subtotal, 100, 'the asset side decides the category');
  assert.equal(operating.subtotal, 0, 'no operating cash moved');
  assert.equal(cf.residual, -40, 'the income half has nothing to reconcile against');
  const flag = operating.lines.find(l => l.flagged);
  assert.ok(flag, 'the remainder must be flagged for investigation');
  assert.equal(flag.amount, -40);
});

/* ------------------------------------------------------------------ *
 * F-14 / COA-01 — statements read relationships, never code arithmetic
 * ------------------------------------------------------------------ */

test('COA-01: a hostile chart — non-sequential codes, renamed accounts — still computes', () => {
  // Deliberately awkward: the cost account's accumulation is not code + 10,
  // the cost name carries no "- Cost" suffix, equity is nowhere near
  // 3000/3100, inventory is not 1220, and cash answers to no name
  // containing "cash" or "bank".
  const accounts: AccountDef[] = [
    { code: '7400', name: 'CNC Router', category: 'Asset', subtype: 'NCA', normalSide: 'Dr', openingDr: 50000, openingCr: 0 },
    { code: '7490', name: 'CNC Router — accumulated depreciation', category: 'Asset', subtype: 'NCA_Contra', normalSide: 'Cr', openingDr: 0, openingCr: 18000, accumOf: '7400' },
    { code: '5000', name: 'Main Account', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 9000, openingCr: 0, role: 'CASH' },
    { code: '6100', name: 'Stock on Hand', category: 'Asset', subtype: 'CA', normalSide: 'Dr', openingDr: 4000, openingCr: 0, role: 'INVENTORY_CONTROL' },
    { code: '8800', name: 'Issued Shares', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 30000, role: 'SHARE_CAPITAL' },
    { code: '8850', name: 'Profit brought forward', category: 'Equity', subtype: 'EQ', normalSide: 'Cr', openingDr: 0, openingCr: 12000, role: 'RETAINED_EARNINGS' },
    { code: '2100', name: 'Creditors', category: 'Liability', subtype: 'CL', normalSide: 'Cr', openingDr: 0, openingCr: 3000 },
    { code: '4100', name: 'Fees', category: 'Income', subtype: 'OP_INC', normalSide: 'Cr', openingDr: 0, openingCr: 0 }
  ];
  const journals: JournalEntryRecord[] = [
    {
      id: 'hostile-1',
      reference: 'RCPT-1',
      date: '2025-12-15',
      description: 'Fee received into the main account',
      sourceType: 'CASH',
      lines: [
        { accountCode: '5000', debit: 500, credit: 0 },
        { accountCode: '4100', debit: 0, credit: 500 }
      ]
    }
  ];

  const ledger = computeGeneralLedger(accounts, journals);
  const st = computeFinancialStatements(ledger);
  const cf = computeCashFlowStatement(ledger, journals, st);

  // NBV pairs 7400 with its declared contra 7490 — never with 7410, the
  // "+10" answer this chart does not contain.
  assert.equal(st.nonCurrentAssets.length, 1);
  assert.equal(st.nonCurrentAssets[0].name, 'CNC Router');
  assert.equal(st.nonCurrentAssets[0].accumDep, 18000);
  assert.equal(st.nonCurrentAssets[0].nbv, 32000);

  // Equity and inventory come from roles, not from 3000 / 3100 / 1220.
  assert.equal(st.shareCapital, 30000);
  assert.equal(st.retainedEarningsOpen, 12000);
  assert.ok(
    Math.abs(st.ratios.quickRatio - 9500 / 3000) < 0.005,
    `quick ratio ${st.ratios.quickRatio} should subtract role-marked inventory`
  );
  assert.ok(
    Math.abs(st.ratios.currentRatio - 13500 / 3000) < 0.005,
    `current ratio ${st.ratios.currentRatio} should include it`
  );

  // 45,500 of assets against 42,500 of equity and 3,000 of liabilities.
  assert.ok(st.isBalanced, `assets ${st.totalAssets} vs E+L ${st.totalEquityAndLiabilities}`);

  // Cash is recognised by role: "Main Account" matches no /cash|bank/i
  // name test, so the old inference would have opened the cash flow at 0.
  assert.equal(cf.openingCash, 9000);
  assert.equal(cf.closingCash, 9500);
});

test('F-14: chart structure is overlaid from the scenario onto stored rows', () => {
  // A row as it was stored before the structure existed — chart values
  // only, which is exactly what registration writes.
  const stored = MULTI_COMPANY_SCENARIOS[0].accounts.map(a => ({
    code: a.code,
    name: a.name,
    category: a.category,
    subtype: a.subtype,
    normalSide: a.normalSide,
    openingDr: a.openingDr,
    openingCr: a.openingCr
  }));

  const overlaid = applyChartStructure('meridian-retail', stored);
  assert.equal(overlaid.find(a => a.code === '1110')?.accumOf, '1100');
  assert.equal(overlaid.find(a => a.code === '1200')?.role, 'CASH');
  assert.equal(overlaid.find(a => a.code === '3100')?.role, 'RETAINED_EARNINGS');

  // An unknown slug overlays nothing rather than guessing, and the
  // overlaid chart computes the same NBV the live scenario chart does.
  const unknown = applyChartStructure('not-a-scenario', stored);
  assert.equal(unknown.find(a => a.code === '1110')?.accumOf, undefined);

  const st = computeFinancialStatements(computeGeneralLedger(overlaid, []));
  assert.equal(st.nonCurrentAssets[0].nbv, 32000, '40,000 cost less 8,000 accumulated');
  assert.equal(st.shareCapital, 50000);
});
