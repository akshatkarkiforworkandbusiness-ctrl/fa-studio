import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRACTICE_TOPICS,
  availableTopics,
  generatePracticeProblem,
  gradeEvent,
  gradeProblem
} from '../practice-lab';
import type { PracticeContext, PracticeTopic } from '../practice-lab';
import { computeGeneralLedger, validateJournalBalance } from '../accounting-engine';
import type { JournalEntryRecord, JournalLineInput } from '../accounting-engine';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';

const TOPIC_IDS = PRACTICE_TOPICS.map(t => t.id);

function ctxFor(slug: string): PracticeContext {
  const scenario = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug);
  assert.ok(scenario, `unknown scenario ${slug}`);
  return { accounts: scenario.accounts, ledger: computeGeneralLedger(scenario.accounts, []) };
}

function makeJournal(lines: JournalLineInput[]): JournalEntryRecord {
  return {
    id: 'test-1',
    reference: 'TEST-1',
    date: '2025-12-31',
    description: 'test posting',
    sourceType: 'MANUAL',
    lines
  };
}

/**
 * Every problem every chart can produce, across topics and seeds.
 *
 * This is the load-bearing test of the module: the model answers are what
 * the student is marked against, so an answer that does not balance, or
 * posts to an account the company does not have, would teach the wrong
 * thing while still passing a per-feature test.
 */
function everyProblem(
  fn: (args: {
    scenario: (typeof MULTI_COMPANY_SCENARIOS)[number];
    ctx: PracticeContext;
    topic: PracticeTopic;
    seed: number;
    problem: NonNullable<ReturnType<typeof generatePracticeProblem>>;
  }) => void
): void {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const ctx = ctxFor(scenario.slug);
    for (const topic of TOPIC_IDS) {
      for (let seed = 1; seed <= 15; seed++) {
        const problem = generatePracticeProblem({
          accounts: scenario.accounts,
          company: scenario.name,
          topic,
          seed,
          fiscalYearEnd: scenario.fiscalYearEnd
        });
        if (!problem) continue;
        fn({ scenario, ctx, topic, seed, problem });
      }
    }
  }
}

test('every generated model answer balances and posts only to accounts the chart has', () => {
  let seen = 0;
  everyProblem(({ scenario, ctx, topic, seed, problem }) => {
    assert.ok(problem.events.length > 0, `${scenario.slug}/${topic}/${seed} produced no events`);
    for (const event of problem.events) {
      const lines = event.expected(ctx);
      const balance = validateJournalBalance(lines);
      assert.equal(
        balance.valid,
        true,
        `${scenario.slug}/${topic}/${seed}/${event.id}: Dr ${balance.totalDr} vs Cr ${balance.totalCr}`
      );
      for (const line of lines) {
        assert.ok(
          ctx.accounts.some(a => a.code === line.accountCode),
          `${scenario.slug}/${topic}/${seed}/${event.id}: account ${line.accountCode} is not in the chart`
        );
        assert.ok(line.debit >= 0 && line.credit >= 0, 'no negative amounts');
      }
      seen += 1;
    }
  });
  assert.ok(seen > 100, `expected a wide sample of events, saw ${seen}`);
});

test('a prompt and three usable hints resolve for every event', () => {
  everyProblem(({ scenario, ctx, topic, seed, problem }) => {
    for (const event of problem.events) {
      const prompt = event.prompt(ctx);
      assert.ok(prompt.length > 40, `${scenario.slug}/${topic}/${seed}/${event.id}: prompt too short`);
      assert.ok(!/undefined|NaN|\[object/.test(prompt), `${scenario.slug}/${topic}/${seed}/${event.id}: bad prompt`);

      const hints = event.hints(ctx);
      assert.equal(hints.length, 3);
      hints.forEach((h, i) => {
        assert.ok(h.length > 20, `${scenario.slug}/${topic}/${seed}/${event.id}: hint ${i} too short`);
        assert.ok(!/undefined|NaN/.test(h), `${scenario.slug}/${topic}/${seed}/${event.id}: hint ${i} is malformed`);
      });
    }
  });
});

test('the accounts hint names every account the model answer uses', () => {
  everyProblem(({ scenario, ctx, topic, seed, problem }) => {
    for (const event of problem.events) {
      const [, accountsHint] = event.hints(ctx);
      for (const line of event.expected(ctx)) {
        assert.ok(
          accountsHint.includes(line.accountCode),
          `${scenario.slug}/${topic}/${seed}/${event.id}: hint omits account ${line.accountCode}`
        );
      }
    }
  });
});

test('entering the model answer itself scores full marks', () => {
  let graded = 0;
  everyProblem(({ scenario, ctx, topic, seed, problem }) => {
    for (const event of problem.events) {
      const grade = gradeEvent(event, ctx, event.expected(ctx));
      assert.ok(
        grade.status === 'CORRECT' || grade.status === 'NO_ENTRY_REQUIRED',
        `${scenario.slug}/${topic}/${seed}/${event.id}: model answer graded ${grade.status} — ${grade.feedback.join(' | ')}`
      );
      assert.equal(
        grade.marksAwarded,
        grade.marksAvailable,
        `${scenario.slug}/${topic}/${seed}/${event.id}: full answer scored ${grade.marksAwarded}/${grade.marksAvailable}`
      );
      graded += 1;
    }
  });
  assert.ok(graded > 100);
});

test('the same seed always produces the same problem', () => {
  const accounts = MULTI_COMPANY_SCENARIOS[0].accounts;
  const build = (seed: number) => {
    const p = generatePracticeProblem({ accounts, topic: 'MIXED', difficulty: 'EXAM', seed });
    assert.ok(p);
    return p.events.map(e => ({
      id: e.id,
      prompt: e.prompt({ accounts, ledger: computeGeneralLedger(accounts, []) }),
      lines: e.expected({ accounts, ledger: computeGeneralLedger(accounts, []) })
    }));
  };

  const a = build(4242);
  const b = build(4242);
  const c = build(4243);
  assert.deepEqual(a, b);
  assert.notDeepEqual(
    a.map(e => e.id + JSON.stringify(e.lines)),
    c.map(e => e.id + JSON.stringify(e.lines)),
    'a different seed should produce a different problem'
  );
});

test('accounts are probed by name, not by code, so 2120 never means two things', () => {
  const retail = ctxFor('meridian-retail');
  const saas = ctxFor('cloudpulse-saas');
  const atlas = ctxFor('atlas-manufacturing');

  // Retail's accruals sit at 2130, so it supports accruals but has no account
  // carrying an income-deferral meaning.
  const retailAccrual = generatePracticeProblem({
    accounts: retail.accounts,
    topic: 'ACCRUALS',
    seed: 3,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(retailAccrual, 'retail should support accruals');
  assert.ok(retailAccrual.events.some(e => e.id === 'accrual'));

  const retailRevenue = generatePracticeProblem({
    accounts: retail.accounts,
    topic: 'REVENUE',
    seed: 3,
    fiscalYearEnd: '2025-12-31'
  });
  assert.equal(retailRevenue, null, 'retail has no deferred income account, so no revenue event');

  // Atlas carries a dedicated accruals account, so the accrual story
  // generates there too.
  const atlasAccruals = generatePracticeProblem({
    accounts: atlas.accounts,
    topic: 'ACCRUALS',
    seed: 3,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(atlasAccruals, 'atlas carries 2130 Accruals, so accruals generate');
  assert.ok(atlasAccruals.events.some(e => e.id === 'accrual'));

  // SaaS's 2120 is Deferred Subscription Revenue, so REVENUE finds it — and
  // ACCRUALS has to reach 2130 by name rather than mistaking that code for
  // the accruals account it once was in Retail.
  const saasRevenue = generatePracticeProblem({
    accounts: saas.accounts,
    topic: 'REVENUE',
    seed: 3,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(saasRevenue, 'saas should support deferred revenue');
  assert.ok(saasRevenue.events.some(e => e.id === 'revenue'));

  const saasAccrual = generatePracticeProblem({
    accounts: saas.accounts,
    topic: 'ACCRUALS',
    seed: 3,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(saasAccrual, 'saas should support accruals');
  const accrualEvent = saasAccrual.events.find(e => e.id === 'accrual');
  assert.ok(accrualEvent, 'saas should generate the accrual story itself');
  const accrualLines = accrualEvent.expected(saas);
  assert.ok(
    accrualLines.some(l => l.accountCode === '2130' && l.credit > 0),
    'the accrual credits 2130, found by name rather than by a code'
  );
  assert.ok(
    !accrualLines.some(l => l.accountCode === '2120'),
    'the accrual must never touch 2120, which in SaaS is deferred revenue'
  );
});

test('availableTopics only offers topics the chart can actually generate', () => {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const offered = availableTopics(scenario.accounts);
    assert.ok(offered.length > 0, `${scenario.slug} offers no topics`);
    for (const topic of offered) {
      const p = generatePracticeProblem({
        accounts: scenario.accounts,
        topic,
        seed: 11,
        fiscalYearEnd: scenario.fiscalYearEnd
      });
      assert.ok(p, `${scenario.slug} offers ${topic} but cannot generate it`);
    }
    // Every topic not offered must genuinely fail to generate.
    for (const topic of TOPIC_IDS) {
      if (offered.includes(topic)) continue;
      const p = generatePracticeProblem({
        accounts: scenario.accounts,
        topic,
        seed: 11,
        fiscalYearEnd: scenario.fiscalYearEnd
      });
      assert.equal(p, null, `${scenario.slug} omits ${topic} but generates it anyway`);
    }
  }
});

test('the loss allowance resolves against the live ledger, not a frozen figure', () => {
  const base = ctxFor('meridian-retail');
  const problem = generatePracticeProblem({
    accounts: base.accounts,
    topic: 'RECEIVABLES',
    seed: 9,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(problem, 'retail should support the receivables topic');
  const event = problem.events[0];

  const first = event.expected(base);
  assert.ok(first.length > 0, 'the first allowance movement should not be nil');

  // Post that very answer and the required movement must fall to nil: the
  // allowance is now where IFRS 9 says it should be.
  const after = {
    accounts: base.accounts,
    ledger: computeGeneralLedger(base.accounts, [makeJournal(first)])
  };
  assert.deepEqual(event.expected(after), [], 'a second movement would over- or under-state the allowance');

  const grade = gradeEvent(event, after, []);
  assert.equal(grade.status, 'NO_ENTRY_REQUIRED');
  assert.equal(grade.marksAwarded, grade.marksAvailable);

  // ...and posting something anyway is marked wrong.
  const pushed = gradeEvent(event, after, first);
  assert.equal(pushed.status, 'INCORRECT');
  assert.equal(pushed.marksAwarded, 0);
});

test('grading distinguishes a wrong side from a right one', () => {
  const ctx = ctxFor('meridian-retail');
  const problem = generatePracticeProblem({
    accounts: ctx.accounts,
    topic: 'ACCRUALS',
    seed: 5,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(problem);
  const event = problem.events.find(e => e.id === 'accrual');
  assert.ok(event, 'retail should produce an accrual event');

  const correct = event.expected(ctx);
  assert.equal(correct.length, 2);

  // Right accounts, right amounts, sides swapped.
  const swapped: JournalLineInput[] = correct.map(l => ({
    accountCode: l.accountCode,
    debit: l.credit,
    credit: l.debit
  }));
  const swappedGrade = gradeEvent(event, ctx, swapped);
  assert.notEqual(swappedGrade.status, 'CORRECT');
  assert.ok(swappedGrade.feedback.length > 0);
  assert.ok(
    swappedGrade.feedback.some(f => /debited|credited/.test(f)),
    `expected a side-related message, got: ${swappedGrade.feedback.join(' | ')}`
  );

  // Right accounts and sides, wrong amount on one line.
  const wrongAmount: JournalLineInput[] = correct.map((l, i) =>
    i === 0 ? { ...l, debit: l.debit + 100, credit: l.credit + 100 } : l
  );
  const amountGrade = gradeEvent(event, ctx, wrongAmount);
  assert.notEqual(amountGrade.status, 'CORRECT');
  assert.ok(amountGrade.feedback.some(f => /expected/.test(f)));

  // An unbalanced entry never scores, whatever it gets right.
  const unbalanced = [correct[0]];
  const unbalancedGrade = gradeEvent(event, ctx, unbalanced);
  assert.equal(unbalancedGrade.balanced, false);
  assert.equal(unbalancedGrade.marksAwarded, 0);
  assert.ok(unbalancedGrade.feedback.some(f => /does not balance/.test(f)));
});

test('an entry with an extra line is not marked fully correct', () => {
  const ctx = ctxFor('meridian-retail');
  const problem = generatePracticeProblem({
    accounts: ctx.accounts,
    topic: 'ACCRUALS',
    seed: 5,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(problem);
  const event = problem.events.find(e => e.id === 'accrual');
  assert.ok(event);

  const correct = event.expected(ctx);
  const withExtras: JournalLineInput[] = [
    ...correct,
    // A balanced pair that has nothing to do with the question.
    { accountCode: '1200', debit: 50, credit: 0 },
    { accountCode: '1210', debit: 0, credit: 50 }
  ];
  const grade = gradeEvent(event, ctx, withExtras);
  assert.notEqual(grade.status, 'CORRECT');
  assert.ok(
    grade.marksAwarded < grade.marksAvailable,
    `extra lines must cost marks, scored ${grade.marksAwarded}/${grade.marksAvailable}`
  );
  assert.ok(
    grade.feedback.some(f => /does not belong/.test(f)),
    `the stray lines must be named, got: ${grade.feedback.join(' | ')}`
  );
});

test('a settled grade survives the ledger movement its own posting caused', () => {
  const base = ctxFor('meridian-retail');
  const problem = generatePracticeProblem({
    accounts: base.accounts,
    topic: 'RECEIVABLES',
    seed: 9,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(problem);
  const event = problem.events[0];
  const answer = event.expected(base);
  assert.ok(answer.length > 0, 'the first allowance movement should not be nil');

  const before = gradeEvent(event, base, answer);
  assert.equal(before.status, 'CORRECT');
  assert.equal(before.marksAwarded, before.marksAvailable);

  // Posting moves the allowance to its target, so the required journal
  // becomes nil and a live re-grade would mark the student down for work
  // they had already done correctly.
  const after = {
    accounts: base.accounts,
    ledger: computeGeneralLedger(base.accounts, [makeJournal(answer)])
  };
  const live = gradeEvent(event, after, answer);
  assert.notEqual(live.status, 'CORRECT');

  const graded = gradeProblem(problem, after, { [event.id]: answer }, { [event.id]: before });
  assert.equal(graded.score, problem.totalMarks, 'the settled grade must keep the earned marks');
  assert.equal(graded.correctCount, problem.events.length);
});

test('gradeProblem totals the marks across the problem', () => {
  const ctx = ctxFor('meridian-retail');
  const problem = generatePracticeProblem({
    accounts: ctx.accounts,
    topic: 'MIXED',
    difficulty: 'EXAM',
    seed: 2026,
    fiscalYearEnd: '2025-12-31'
  });
  assert.ok(problem);
  assert.ok(problem.events.length >= 3);

  const blank = gradeProblem(problem, ctx, {});
  assert.equal(blank.score, 0);
  assert.equal(blank.maxScore, problem.totalMarks);
  assert.equal(blank.percent, 0);
  assert.equal(blank.correctCount, 0);

  const full = gradeProblem(
    problem,
    ctx,
    Object.fromEntries(problem.events.map(e => [e.id, e.expected(ctx)]))
  );
  assert.equal(full.score, problem.totalMarks);
  assert.equal(full.percent, 100);
  assert.equal(full.correctCount, problem.events.length);
});

test('the difficulty setting changes how much work a mixed problem contains', () => {
  const accounts = MULTI_COMPANY_SCENARIOS[0].accounts;
  const counts = (difficulty: 'FOUNDATION' | 'APPLIED' | 'EXAM') => {
    const seen = new Set<number>();
    for (let seed = 1; seed <= 30; seed++) {
      const p = generatePracticeProblem({ accounts, topic: 'MIXED', difficulty, seed });
      if (p) seen.add(p.events.length);
    }
    return [...seen].sort((a, b) => a - b);
  };

  const foundation = counts('FOUNDATION');
  const exam = counts('EXAM');
  assert.ok(Math.max(...foundation) <= 2, `foundation should stay at 2 events, saw ${foundation}`);
  assert.ok(Math.max(...exam) >= 3, `exam should reach 3 or more events, saw ${exam}`);
});
