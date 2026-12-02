import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import {
  calculateAnnualDepreciation,
  computeFinancialStatements,
  computeGeneralLedger,
  suggestBankFeedMatches,
  validateJournalBalance,
  type AccountDef,
  type BankFeedItem,
  type JournalEntryRecord,
  type OpenDocCandidate
} from '../accounting-engine';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';
import { INTERNSHIP_MISSIONS } from '../internship-missions';
import {
  ACCA_EXAM_SECTION_A,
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
  assert.equal(ACCA_EXAM_SECTION_A.length, 35, 'Study guide: Section A contains 35 two-mark OTQs');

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
  const sectionA = ACCA_EXAM_SECTION_A.length * 2;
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
