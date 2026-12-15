import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import {
  DEVELOPMENT_CRITERIA,
  buildAmortisationJournal,
  buildDevelopmentCapitalisationJournal,
  buildDevelopmentExpenseJournal,
  computeAmortisation,
  evaluateDevelopmentGate,
  splitResearchDevelopment,
  type DevelopmentAnswers
} from '../ias38';

const ALL_YES: DevelopmentAnswers = {
  technicalFeasibility: true,
  intentionToComplete: true,
  abilityToUseOrSell: true,
  futureBenefits: true,
  resourcesAvailable: true,
  reliableMeasurement: true
};

test('the gate has exactly the six criteria of IAS 38.57', () => {
  assert.equal(DEVELOPMENT_CRITERIA.length, 6);
  assert.deepEqual(
    DEVELOPMENT_CRITERIA.map(c => c.ref),
    [
      'IAS 38.57(a)',
      'IAS 38.57(b)',
      'IAS 38.57(c)',
      'IAS 38.57(d)',
      'IAS 38.57(e)',
      'IAS 38.57(f)'
    ]
  );
});

test('all six criteria met means capitalise', () => {
  const gate = evaluateDevelopmentGate(ALL_YES);
  assert.equal(gate.metCount, 6);
  assert.equal(gate.allMet, true);
  assert.equal(gate.decision, 'CAPITALISE');
  assert.equal(gate.unmet.length, 0);
});

test('five out of six is expensing, and names what blocked it', () => {
  const gate = evaluateDevelopmentGate({ ...ALL_YES, reliableMeasurement: false });
  assert.equal(gate.metCount, 5);
  assert.equal(gate.allMet, false);
  assert.equal(gate.decision, 'EXPENSE');
  assert.deepEqual(gate.unmet.map(u => u.ref), ['IAS 38.57(f)']);
  assert.match(gate.basis, /all six criteria/);
});

test('research is expensed whatever the gate says', () => {
  const split = splitResearchDevelopment('RESEARCH', 25000, evaluateDevelopmentGate(ALL_YES));
  assert.equal(split.capitalised, 0);
  assert.equal(split.expensed, 25000);
  assert.match(split.basis, /IAS 38\.54/);
});

test('development is capitalised only while the gate passes', () => {
  const passing = splitResearchDevelopment('DEVELOPMENT', 48000, evaluateDevelopmentGate(ALL_YES));
  assert.equal(passing.capitalised, 48000);
  assert.equal(passing.expensed, 0);

  const failing = splitResearchDevelopment(
    'DEVELOPMENT',
    48000,
    evaluateDevelopmentGate({ ...ALL_YES, intentionToComplete: false })
  );
  assert.equal(failing.capitalised, 0);
  assert.equal(failing.expensed, 48000);
});

test('development expenditure cannot be split without the gate being evaluated', () => {
  assert.throws(() => splitResearchDevelopment('DEVELOPMENT', 1000), /gate/);
});

test('a negative amount of expenditure is refused', () => {
  assert.throws(() => splitResearchDevelopment('RESEARCH', -1), /non-negative/);
});

test('amortisation spreads the depreciable amount over the useful life', () => {
  const result = computeAmortisation({ cost: 90000, usefulLifeYears: 5, periodsElapsed: 3 });
  assert.equal(result.annualCharge, 18000);
  assert.equal(result.accumulatedAmortisation, 54000);
  assert.equal(result.carryingAmount, 36000);
});

test('amortisation stops at the depreciable amount instead of running the asset negative', () => {
  const result = computeAmortisation({ cost: 90000, usefulLifeYears: 5, periodsElapsed: 9 });
  assert.equal(result.accumulatedAmortisation, 90000);
  assert.equal(result.carryingAmount, 0);
});

test('residual value reduces the depreciable amount', () => {
  const result = computeAmortisation({
    cost: 50000,
    residualValue: 10000,
    usefulLifeYears: 4,
    periodsElapsed: 1
  });
  assert.equal(result.annualCharge, 10000);
  assert.equal(result.carryingAmount, 40000);
});

test('the year-end review flag is what IAS 38.108 requires', () => {
  const result = computeAmortisation({
    cost: 90000,
    usefulLifeYears: 5,
    periodsElapsed: 1,
    reviewAtYearEnd: true
  });
  assert.equal(result.usefulLifeReviewDue, true);
  assert.equal(
    computeAmortisation({ cost: 90000, usefulLifeYears: 5, periodsElapsed: 1 }).usefulLifeReviewDue,
    false
  );
});

test('nonsensical inputs are refused rather than quietly computed', () => {
  assert.throws(() => computeAmortisation({ cost: 0, usefulLifeYears: 5, periodsElapsed: 0 }), /more than zero/);
  assert.throws(
    () => computeAmortisation({ cost: 10000, residualValue: 10000, usefulLifeYears: 5, periodsElapsed: 0 }),
    /Residual value/
  );
  assert.throws(
    () => computeAmortisation({ cost: 10000, usefulLifeYears: 0, periodsElapsed: 0 }),
    /Useful life/
  );
});

test('only what actually happened produces a journal', () => {
  const gate = evaluateDevelopmentGate(ALL_YES);
  const capitalised = splitResearchDevelopment('DEVELOPMENT', 48000, gate);
  const failed = splitResearchDevelopment(
    'DEVELOPMENT',
    48000,
    evaluateDevelopmentGate({ ...ALL_YES, resourcesAvailable: false })
  );

  const capJournal = buildDevelopmentCapitalisationJournal({
    reference: 'C',
    date: '2025-12-31',
    split: capitalised,
    assetAccount: '1120',
    cashOrPayableAccount: '1200'
  });
  assert.ok(capJournal);
  assert.equal(capJournal.lines[0].debit, 48000);
  assert.equal(capJournal.lines[1].credit, 48000);

  assert.equal(
    buildDevelopmentCapitalisationJournal({
      reference: 'C',
      date: '2025-12-31',
      split: failed,
      assetAccount: '1120',
      cashOrPayableAccount: '1200'
    }),
    null
  );

  const expJournal = buildDevelopmentExpenseJournal({
    reference: 'E',
    date: '2025-12-31',
    split: failed,
    expenseAccount: '5300',
    cashOrPayableAccount: '1200'
  });
  assert.ok(expJournal);
  assert.equal(expJournal.lines[0].debit, 48000);
  assert.equal(expJournal.lines[1].credit, 48000);

  assert.equal(
    buildDevelopmentExpenseJournal({
      reference: 'E',
      date: '2025-12-31',
      split: capitalised,
      expenseAccount: '5300',
      cashOrPayableAccount: '1200'
    }),
    null
  );
});

test('the amortisation journal is balanced and absent when there is nothing to charge', () => {
  const journal = buildAmortisationJournal({
    reference: 'A',
    date: '2025-12-31',
    result: computeAmortisation({ cost: 90000, usefulLifeYears: 5, periodsElapsed: 1 }),
    amortisationExpenseAccount: '5400',
    accumulatedAmortisationAccount: '1130'
  });
  assert.ok(journal);
  assert.equal(
    journal.lines.reduce((sum, l) => sum + l.debit, 0),
    journal.lines.reduce((sum, l) => sum + l.credit, 0)
  );
  assert.equal(journal.lines[0].debit, 18000);

  assert.equal(
    buildAmortisationJournal({
      reference: 'A',
      date: '2025-12-31',
      result: computeAmortisation({ cost: 1000, usefulLifeYears: 5, periodsElapsed: 9 }),
      amortisationExpenseAccount: '5400',
      accumulatedAmortisationAccount: '1130'
    }),
    null
  );
});

test('property: a split always spends exactly the expenditure given', () => {
  fc.assert(
    fc.property(
      fc.double({ min: 0, max: 5_000_000, noNaN: true, noDefaultInfinity: true }),
      fc.boolean(),
      fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
      (amount, research, flags) => {
        const value = Math.round(amount * 100) / 100;
        const answers = Object.fromEntries(
          DEVELOPMENT_CRITERIA.map((c, i) => [c.id, flags[i]])
        ) as DevelopmentAnswers;
        const split = splitResearchDevelopment(
          research ? 'RESEARCH' : 'DEVELOPMENT',
          value,
          evaluateDevelopmentGate(answers)
        );
        assert.ok(Math.abs(split.capitalised + split.expensed - value) < 0.005);
        assert.ok(research ? split.capitalised === 0 : true);
      }
    ),
    { numRuns: 200 }
  );
});

test('property: an amortisation charge never exceeds the depreciable amount', () => {
  fc.assert(
    fc.property(
      fc.double({ min: 1, max: 10_000_000, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 0, max: 0.99, noNaN: true }),
      fc.double({ min: 1, max: 40, noNaN: true }),
      fc.integer({ min: 0, max: 60 }),
      (costRatio, residualRatio, life, elapsed) => {
        const cost = Math.round(costRatio * 100) / 100;
        const residual = Math.round(cost * residualRatio * 100) / 100;
        const result = computeAmortisation({
          cost,
          residualValue: residual,
          usefulLifeYears: Math.max(1, Math.round(life)),
          periodsElapsed: elapsed
        });
        assert.ok(result.accumulatedAmortisation <= cost - residual + 0.01);
        assert.ok(result.carryingAmount >= -0.01);
      }
    ),
    { numRuns: 200 }
  );
});
