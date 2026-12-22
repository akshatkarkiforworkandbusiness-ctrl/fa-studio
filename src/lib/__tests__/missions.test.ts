import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INTERNSHIP_MISSIONS,
  TOPIC_TRACKS,
  evaluateMissionSteps,
  stepsForTopic,
  type LiveCompanySnapshot,
  type MissionOutcome
} from '../internship-missions';
import {
  computeFinancialStatements,
  computeGeneralLedger,
  type JournalEntryRecord
} from '../accounting-engine';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';

/**
 * Build the snapshot AppShell would hand the evaluator: the seeded chart of
 * accounts, whatever journals the test posts, and statements computed from
 * them.
 */
function snapshotFor(
  slug: string,
  patch: Partial<LiveCompanySnapshot> = {}
): LiveCompanySnapshot {
  const scenario = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug);
  assert.ok(scenario, `unknown scenario ${slug}`);

  const accounts = patch.accounts ?? scenario.accounts;
  const journals = patch.journals ?? [];
  const ledger = computeGeneralLedger(accounts, journals);

  return {
    slug,
    accounts,
    journals,
    bankTransactions:
      patch.bankTransactions ??
      scenario.bankTransactions.map((tx, i) => ({ ...tx, id: `btx-${i}` })),
    invoices: (patch.invoices ?? scenario.invoices).map(i => ({ status: i.status })),
    fixedAssets: patch.fixedAssets ?? scenario.fixedAssets.map(() => ({ lastDepYear: null })),
    statements: patch.statements ?? computeFinancialStatements(ledger),
    statementsReviewed: patch.statementsReviewed ?? false
  };
}

const accrual: JournalEntryRecord = {
  id: 'j-accrual',
  reference: 'ADJ-ACC-DEC',
  date: '2025-12-31',
  description: 'Year-end accrued December electricity bill',
  sourceType: 'MANUAL',
  lines: [
    { accountCode: '5300', debit: 1450, credit: 0 },
    { accountCode: '2130', debit: 0, credit: 1450 }
  ]
};

/** An accrual of the wrong amount: same action, different outcome. */
const smallAccrual: JournalEntryRecord = {
  ...accrual,
  id: 'j-small',
  description: 'A smaller accrual',
  lines: [
    { accountCode: '5300', debit: 100, credit: 0 },
    { accountCode: '2130', debit: 0, credit: 100 }
  ]
};

function salesInvoice(net: number, tax: number): JournalEntryRecord {
  return {
    id: `j-inv-${net}`,
    reference: `INV-${net}`,
    date: '2025-12-30',
    description: 'Year-end credit sale',
    sourceType: 'INVOICE',
    lines: [
      { accountCode: '1210', debit: net + tax, credit: 0 },
      { accountCode: '4000', debit: 0, credit: net },
      { accountCode: '2110', debit: 0, credit: tax }
    ]
  };
}

test('every step of every mission declares the outcome it is judged on', () => {
  const slugs = Object.keys(INTERNSHIP_MISSIONS);
  assert.deepEqual(
    slugs,
    MULTI_COMPANY_SCENARIOS.map(s => s.slug),
    'each scenario has exactly one mission'
  );

  for (const slug of slugs) {
    const mission = INTERNSHIP_MISSIONS[slug];
    assert.equal(mission.steps.length, 6, `${slug} has six steps`);

    const ids = mission.steps.map(s => s.id);
    assert.equal(new Set(ids).size, ids.length, `${slug} has no duplicate step ids`);

    for (const step of mission.steps) {
      assert.ok(step.outcome, `${slug}/${step.id} declares an outcome`);
      assert.ok(
        typeof step.outcome.kind === 'string',
        `${slug}/${step.id} outcome has a kind`
      );
    }
  }
});

test('a company that has done no work satisfies no step', () => {
  for (const slug of Object.keys(INTERNSHIP_MISSIONS)) {
    const status = evaluateMissionSteps(snapshotFor(slug));
    assert.deepEqual(
      Object.entries(status).filter(([, done]) => done),
      [],
      `${slug} starts with nothing ticked`
    );
  }
});

test('the accrual step wants account 2120 to equal 2,650, not merely a manual journal', () => {
  const correct = evaluateMissionSteps(snapshotFor('meridian-retail', { journals: [accrual] }));
  assert.equal(correct['ret-4'], true, 'the stated accrual puts 2120 at 2,650');

  const wrongAmount = evaluateMissionSteps(
    snapshotFor('meridian-retail', { journals: [smallAccrual] })
  );
  assert.equal(wrongAmount['ret-4'], false, 'the same action with the wrong amount is not done');
});

test('reversing the accrual takes the step back off', () => {
  const original: JournalEntryRecord = { ...accrual, reversedBy: 'j-reversal' };
  const reversal: JournalEntryRecord = {
    id: 'j-reversal',
    reference: 'REV-ADJ-ACC-DEC',
    date: '2026-01-01',
    description: 'Reversal of the accrual',
    sourceType: 'REVERSAL',
    reversalOf: 'j-accrual',
    lines: [
      { accountCode: '5300', debit: 0, credit: 1450 },
      { accountCode: '2130', debit: 1450, credit: 0 }
    ]
  };

  const status = evaluateMissionSteps(
    snapshotFor('meridian-retail', { journals: [original, reversal] })
  );
  assert.equal(status['ret-4'], false, 'a reversed accrual leaves 2130 at 1,200');
});

test('the sales-tax step wants 2110 to close at 3,400', () => {
  const right = evaluateMissionSteps(
    snapshotFor('meridian-retail', { journals: [salesInvoice(5000, 1000)] })
  );
  assert.equal(right['ret-2'], true, '$5,000 net at 20% adds $1,000 to a $2,400 balance');

  const wrong = evaluateMissionSteps(
    snapshotFor('meridian-retail', { journals: [salesInvoice(4000, 800)] })
  );
  assert.equal(wrong['ret-2'], false, 'a different invoice leaves 2110 at 3,200');
});

test('the deferred-revenue step wants the CloudPulse contract liability at 33,000', () => {
  const release: JournalEntryRecord = {
    id: 'j-rel',
    reference: 'ADJ-DEF-REV',
    date: '2025-12-31',
    description: 'IFRS 15 December release',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '2120', debit: 3000, credit: 0 },
      { accountCode: '4000', debit: 0, credit: 3000 }
    ]
  };

  const done = evaluateMissionSteps(snapshotFor('cloudpulse-saas', { journals: [release] }));
  assert.equal(done['saas-4'], true);

  // This is the step the old evaluator reduced to "some manual journal exists".
  const unrelated = evaluateMissionSteps(
    snapshotFor('cloudpulse-saas', {
      journals: [
        {
          id: 'j-other',
          reference: 'ADJ-OTHER',
          date: '2025-12-31',
          description: 'An unrelated manual adjustment',
          sourceType: 'MANUAL',
          lines: [
            { accountCode: '5500', debit: 250, credit: 0 },
            { accountCode: '1200', debit: 0, credit: 250 }
          ]
        }
      ]
    })
  );
  assert.equal(unrelated['saas-4'], false, 'an unrelated manual journal is not the release');
});

test('the warranty step wants account 2200 to equal 15,500', () => {
  const topUp: JournalEntryRecord = {
    id: 'j-war',
    reference: 'ADJ-IAS37-WAR',
    date: '2025-12-31',
    description: 'IAS 37 warranty provision top-up',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '5500', debit: 3500, credit: 0 },
      { accountCode: '2200', debit: 0, credit: 3500 }
    ]
  };

  const done = evaluateMissionSteps(snapshotFor('atlas-manufacturing', { journals: [topUp] }));
  assert.equal(done['mfg-4'], true);

  const short = evaluateMissionSteps(
    snapshotFor('atlas-manufacturing', {
      journals: [{ ...topUp, id: 'j-war-short', lines: [
        { accountCode: '5500', debit: 350, credit: 0 },
        { accountCode: '2200', debit: 0, credit: 350 }
      ] }]
    })
  );
  assert.equal(short['mfg-4'], false);
});

test('bank reconciliation is only done when every line is matched', () => {
  const partial = evaluateMissionSteps(snapshotFor('meridian-retail', { bankTransactions: [
    { id: 'b1', date: '2025-12-01', description: 'a', reference: 'a', amount: 10, status: 'RECONCILED' },
    { id: 'b2', date: '2025-12-02', description: 'b', reference: 'b', amount: 20, status: 'UNMATCHED' }
  ] }));
  assert.equal(partial['ret-1'], false);

  const complete = evaluateMissionSteps(snapshotFor('meridian-retail', { bankTransactions: [
    { id: 'b1', date: '2025-12-01', description: 'a', reference: 'a', amount: 10, status: 'RECONCILED' },
    { id: 'b2', date: '2025-12-02', description: 'b', reference: 'b', amount: 20, status: 'RECONCILED' }
  ] }));
  assert.equal(complete['ret-1'], true);
});

test('an empty bank feed is never counted as reconciled', () => {
  const status = evaluateMissionSteps(snapshotFor('meridian-retail', { bankTransactions: [] }));
  assert.equal(status['ret-1'], false);
});

test('the trial-balance step stays false until something has actually been posted', () => {
  const untouched = evaluateMissionSteps(snapshotFor('meridian-retail'));
  assert.equal(untouched['ret-5'], false, 'verifying before doing any work is not work');

  const posted = evaluateMissionSteps(snapshotFor('meridian-retail', { journals: [accrual] }));
  assert.equal(posted['ret-5'], true, 'the books are in agreement after the accrual');
});

test('the statements step follows the sign-off, not the postings', () => {
  const before = evaluateMissionSteps(snapshotFor('meridian-retail', { journals: [accrual] }));
  assert.equal(before['ret-6'], false);

  const after = evaluateMissionSteps(
    snapshotFor('meridian-retail', { journals: [accrual], statementsReviewed: true })
  );
  assert.equal(after['ret-6'], true);
});

test('depreciation is recognised from the register or the journal', () => {
  const byRegister = evaluateMissionSteps(
    snapshotFor('meridian-retail', { fixedAssets: [{ lastDepYear: 2025 }] })
  );
  assert.equal(byRegister['ret-3'], true);

  const byJournal = evaluateMissionSteps(
    snapshotFor('meridian-retail', {
      journals: [
        {
          id: 'j-dep',
          reference: 'DEP-VAN',
          date: '2025-12-31',
          description: 'IAS 16 depreciation',
          sourceType: 'DEPRECIATION',
          lines: [
            { accountCode: '5400', debit: 8000, credit: 0 },
            { accountCode: '1110', debit: 0, credit: 8000 }
          ]
        }
      ]
    })
  );
  assert.equal(byJournal['ret-3'], true);
  assert.equal(
    evaluateMissionSteps(snapshotFor('meridian-retail'))['ret-3'],
    false,
    'no depreciation has been run yet'
  );
});

test('a ledger with a corrupt account code fails the balance checks rather than throwing', () => {
  const corrupt: JournalEntryRecord = {
    id: 'j-bad',
    reference: 'BAD',
    date: '2025-12-31',
    description: 'Posts to an account that is not in the chart',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '9999', debit: 10, credit: 0 },
      { accountCode: '1200', debit: 0, credit: 10 }
    ]
  };

  // Statements are struck from a clean ledger here because building them from
  // the corrupt journal throws by design — the engine refuses to present a
  // half-dropped ledger as a set of accounts. The evaluator, which runs on
  // every render, has to survive the same data.
  const clean = snapshotFor('meridian-retail');
  const status = evaluateMissionSteps({ ...clean, journals: [corrupt] });
  assert.equal(status['ret-4'], false);
  assert.equal(Object.keys(status).length, 6, 'every step still reports a verdict');
});

test('an unknown slug reports no steps instead of guessing', () => {
  assert.deepEqual(evaluateMissionSteps({ ...snapshotFor('meridian-retail'), slug: 'nope' }), {});
});

/**
 * The invariant that makes topic switching safe: a track is written once and
 * must be completable at every workplace. A step quoting a company-specific
 * account (2120 is absent from Atlas, 1220 from CloudPulse) would be
 * permanently false for some students no matter what they did, so the whole
 * track has to be checked against all three charts.
 */
test('every account a topic track touches exists in all three charts', () => {
  const referenced = new Set<string>();

  const collect = (outcome: MissionOutcome) => {
    if (outcome.kind === 'JOURNAL_TO_ACCOUNT') outcome.accountCodes.forEach(c => referenced.add(c));
    if (outcome.kind === 'ACCOUNT_BALANCE') referenced.add(outcome.accountCode);
    if (outcome.kind === 'ALL_OF') outcome.outcomes.forEach(collect);
  };

  for (const track of Object.values(TOPIC_TRACKS)) {
    if (!track) continue;
    for (const step of track) {
      collect(step.outcome);
      step.backOnTrackJournal?.lines.forEach(l => referenced.add(l.accountCode));
    }
  }

  assert.ok(referenced.size >= 5, 'the guard must actually find accounts to check');

  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const codes = new Set(scenario.accounts.map(a => a.code));
    for (const code of referenced) {
      assert.ok(
        codes.has(code),
        `${scenario.slug} has no account ${code}, so a topic task referencing it can never be completed`
      );
    }
  }
});

test('every topic track is a complete, uniquely identified task list', () => {
  const seen = new Set<string>();

  for (const [id, track] of Object.entries(TOPIC_TRACKS)) {
    assert.ok(track, `${id} has no track`);
    assert.equal(track.length, 5, `${id} should present five tasks`);
    track.forEach((step, i) => {
      assert.equal(step.order, i + 1, `${id} steps are numbered from one`);
      assert.ok(!seen.has(step.id), `duplicate step id ${step.id}`);
      seen.add(step.id);
      assert.ok(
        step.title && step.workplaceTask && step.modelAnswer && step.examConnection,
        `${step.id} is missing copy`
      );
      assert.ok(step.outcome, `${step.id} must declare an outcome`);
    });
  }

  // The company's own close uses its own prefixes, so it cannot collide either.
  for (const mission of Object.values(INTERNSHIP_MISSIONS)) {
    for (const step of mission.steps) {
      assert.ok(!seen.has(step.id), `company step ${step.id} collides with a topic track`);
    }
  }
});

test('stepsForTopic reads the company close for MONTH_END_CLOSE and a shared track otherwise', () => {
  const meridian = stepsForTopic('meridian-retail', 'MONTH_END_CLOSE');
  const atlas = stepsForTopic('atlas-manufacturing', 'MONTH_END_CLOSE');
  assert.equal(meridian.length, 6);
  assert.equal(atlas.length, 6);
  assert.notEqual(meridian[0].id, atlas[0].id, 'each workplace has its own close');

  const shared = stepsForTopic('atlas-manufacturing', 'DOUBLE_ENTRY');
  assert.deepEqual(
    shared,
    stepsForTopic('meridian-retail', 'DOUBLE_ENTRY'),
    'a shared track travels between workplaces'
  );
});

test('choosing a topic changes both the tasks and the verdicts', () => {
  const snap = snapshotFor('meridian-retail');

  const close = evaluateMissionSteps(snap, 'MONTH_END_CLOSE');
  const entries = evaluateMissionSteps(snap, 'DOUBLE_ENTRY');

  assert.equal(Object.keys(close).length, 6);
  assert.equal(Object.keys(entries).length, 5);
  assert.notDeepEqual(Object.keys(close), Object.keys(entries));
  assert.ok(
    Object.values(entries).every(v => v === false),
    'a company that has done nothing has completed no topic task'
  );
});

test('JOURNAL_TO_ACCOUNT only fires on the side it names', () => {
  const credit: JournalEntryRecord = {
    id: 'j-allow',
    reference: 'ALLOW-DD',
    date: '2025-12-31',
    description: 'Raise allowance for doubtful debts',
    sourceType: 'MANUAL',
    lines: [{ accountCode: '1290', debit: 0, credit: 300 }]
  };
  const debit: JournalEntryRecord = {
    ...credit,
    id: 'j-allow-dr',
    lines: [{ accountCode: '1290', debit: 300, credit: 0 }]
  };

  const snap = snapshotFor('meridian-retail');
  assert.equal(evaluateMissionSteps(snap, 'CONTROLS')['ctl-4'], false, 'nothing raised yet');
  assert.equal(
    evaluateMissionSteps({ ...snap, journals: [credit] }, 'CONTROLS')['ctl-4'],
    true,
    'a credit to the allowance account satisfies it'
  );
  assert.equal(
    evaluateMissionSteps({ ...snap, journals: [debit] }, 'CONTROLS')['ctl-4'],
    false,
    'a debit to the same account does not'
  );
});

test('ALL_OF demands every part, so parking alone does not clear suspense', () => {
  const park: JournalEntryRecord = {
    id: 'j-park',
    reference: 'SUSP-PARK',
    date: '2025-12-31',
    description: 'Park the one-sided utilities debit',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '5300', debit: 1240, credit: 0 },
      { accountCode: '1900', debit: 0, credit: 1240 }
    ]
  };
  const clear: JournalEntryRecord = {
    id: 'j-clear',
    reference: 'SUSP-CLEAR',
    date: '2025-12-31',
    description: 'Clear suspense to the bank',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '1900', debit: 1240, credit: 0 },
      { accountCode: '1200', debit: 0, credit: 1240 }
    ]
  };

  const snap = snapshotFor('meridian-retail');
  assert.equal(evaluateMissionSteps(snap, 'CONTROLS')['ctl-3'], false, 'suspense is untouched');
  assert.equal(
    evaluateMissionSteps({ ...snap, journals: [park] }, 'CONTROLS')['ctl-3'],
    false,
    'parked but not yet cleared'
  );
  assert.equal(
    evaluateMissionSteps({ ...snap, journals: [park, clear] }, 'CONTROLS')['ctl-3'],
    true,
    'parked then cleared back to nil'
  );
});
