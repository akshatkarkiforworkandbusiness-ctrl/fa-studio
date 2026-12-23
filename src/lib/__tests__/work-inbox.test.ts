import test from 'node:test';
import assert from 'node:assert/strict';

import { buildWorkInbox } from '../work-inbox';
import { PRACTICE_TOPICS, availableTopics, generatePracticeProblem, gradeEvent } from '../practice-lab';
import type { PracticeContext } from '../practice-lab';
import { computeGeneralLedger } from '../accounting-engine';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';

function ctxFor(slug: string): PracticeContext {
  const scenario = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug);
  assert.ok(scenario, `unknown scenario ${slug}`);
  return { accounts: scenario.accounts, ledger: computeGeneralLedger(scenario.accounts, []) };
}

const TOPIC_IDS = PRACTICE_TOPICS.map(t => t.id);

/**
 * Words that name a treatment rather than describe a situation.
 *
 * Every one of these is avoidable in a document — the facts behind an
 * accrual can be stated without the word "accrual", and a suspense posting
 * can be described as "account 1900" — so their presence means somebody
 * wrote the answer into the question.
 */
const TREATMENT_WORDS = [
  'accru',
  'prepay',
  'prepaid',
  'allowance',
  'write-down',
  'write down',
  'net realisable',
  'derecognise',
  'suspense',
  'deferred',
  'unearned',
  'expected credit loss',
  'present value',
  'provision',
  'disposal'
];

/** Everything a student is shown before they have attempted anything. */
function visibleText(
  item: NonNullable<ReturnType<typeof buildWorkInbox>>[number],
  ctx: PracticeContext
): string {
  const doc = item.event.document(ctx);
  return [doc.ref, doc.from, doc.narrative, ...doc.details].join(' \n ').toLowerCase();
}

function everyInbox(
  fn: (args: {
    scenario: (typeof MULTI_COMPANY_SCENARIOS)[number];
    ctx: PracticeContext;
    item: NonNullable<ReturnType<typeof buildWorkInbox>>[number];
    seed: number;
  }) => void
): void {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const ctx = ctxFor(scenario.slug);
    for (let seed = 1; seed <= 12; seed++) {
      const items = buildWorkInbox({
        accounts: scenario.accounts,
        company: scenario.name,
        seed,
        fiscalYearEnd: scenario.fiscalYearEnd,
        count: 5
      });
      assert.ok(items.length > 0, `${scenario.slug}/seed ${seed} produced an empty inbox`);
      for (const item of items) fn({ scenario, ctx, item, seed });
    }
  }
}

test('a document never names its treatment, its title or its topic', () => {
  let checked = 0;
  everyInbox(({ ctx, item }) => {
    const text = visibleText(item, ctx);

    assert.ok(
      !text.includes(item.event.title.toLowerCase()),
      `${item.event.id}: document repeats the title "${item.event.title}"`
    );
    assert.ok(
      !text.includes(item.answer.toLowerCase()),
      `${item.event.id}: document gives away the classification "${item.answer}"`
    );
    assert.ok(
      !text.includes(item.topicLabel.toLowerCase()),
      `${item.event.id}: document names the topic "${item.topicLabel}"`
    );

    for (const word of TREATMENT_WORDS) {
      assert.ok(
        !text.includes(word),
        `${item.event.id}: document contains "${word}" — that names the treatment`
      );
    }
    checked++;
  });
  assert.ok(checked > 100, `only ${checked} documents checked`);
});

test('the document is not the prompt in disguise', () => {
  // The prompt is written as an instruction — "Record the accrual" — which
  // is fine for a student who picked the topic from a dropdown. If the inbox
  // ever falls back to it, the whole exercise stops being a judgement call.
  // The leak test above catches this for most events, because a prompt
  // necessarily names its treatment; this checks it directly instead.
  everyInbox(({ ctx, item }) => {
    const doc = item.event.document(ctx);
    const shown = [doc.ref, doc.from, doc.narrative, ...doc.details].join(' ');
    const prompt = item.event.prompt(ctx);

    assert.notEqual(
      shown.trim(),
      prompt.trim(),
      `${item.event.id}: the inbox is showing the prompt`
    );
    assert.ok(
      !doc.narrative.toLowerCase().includes(prompt.toLowerCase()),
      `${item.event.id}: the document restates the prompt — "Record the …" is an instruction`
    );
  });
});

test('classification offers one right answer among real alternatives', () => {
  // Every wrong option must be some other event's genuine treatment, so a
  // student who picks badly has picked a treatment that really exists —
  // not a sentence nobody would have written.
  const treatments = new Set<string>();
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    for (const topic of TOPIC_IDS) {
      for (let seed = 1; seed <= 25; seed++) {
        const problem = generatePracticeProblem({
          accounts: scenario.accounts,
          topic,
          seed,
          fiscalYearEnd: scenario.fiscalYearEnd
        });
        if (!problem) continue;
        for (const e of problem.events) treatments.add(e.treatment);
      }
    }
  }

  let checked = 0;
  everyInbox(({ item }) => {
    assert.ok(item.choices.length >= 2, `${item.event.id}: fewer than two choices`);
    assert.equal(new Set(item.choices).size, item.choices.length, `${item.event.id}: duplicate choices`);
    assert.ok(
      item.choices.includes(item.answer),
      `${item.event.id}: the right classification is not on offer`
    );
    for (const choice of item.choices) {
      assert.ok(
        treatments.has(choice),
        `${item.event.id}: "${choice}" is not any event's treatment — a dead option`
      );
    }
    checked++;
  });
  assert.ok(checked > 100);
});

test('the topic revealed after the attempt is a syllabus area, never MIXED', () => {
  everyInbox(({ scenario, item }) => {
    assert.notEqual(item.topic, 'MIXED', 'the inbox must name a real area after the reveal');
    assert.ok(
      availableTopics(scenario.accounts).includes(item.topic),
      `${item.event.id}: topic ${item.topic} is not generatable from this chart`
    );
    const label = PRACTICE_TOPICS.find(t => t.id === item.topic)?.label;
    assert.equal(label, item.topicLabel);
  });
});

test('every queue is solvable: the model answer grades full marks', () => {
  let graded = 0;
  everyInbox(({ ctx, item, scenario }) => {
    const lines = item.event.expected(ctx);
    assert.ok(lines.length > 0, `${scenario.slug}/${item.event.id}: model answer is empty`);

    for (const line of lines) {
      assert.ok(
        scenario.accounts.some(a => a.code === line.accountCode),
        `${scenario.slug}/${item.event.id}: posts to ${line.accountCode}, which this chart lacks`
      );
    }

    const grade = gradeEvent(item.event, ctx, lines);
    assert.ok(
      grade.status === 'CORRECT' || grade.status === 'NO_ENTRY_REQUIRED',
      `${scenario.slug}/${item.event.id}: model answer scored ${grade.status} ` +
        `(${grade.marksAwarded}/${grade.marksAvailable})`
    );
    graded++;
  });
  assert.ok(graded > 100);
});

test('the same seed builds the same queue', () => {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const args = {
      accounts: scenario.accounts,
      company: scenario.name,
      fiscalYearEnd: scenario.fiscalYearEnd,
      count: 5
    };
    const a = buildWorkInbox({ ...args, seed: 4242 });
    const b = buildWorkInbox({ ...args, seed: 4242 });
    assert.equal(a.length, b.length);
    assert.deepEqual(
      a.map(i => [i.id, i.topic, i.answer, i.choices]),
      b.map(i => [i.id, i.topic, i.answer, i.choices])
    );
  }
});

test('a queue draws on more than one syllabus area when the chart allows it', () => {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const items = buildWorkInbox({
      accounts: scenario.accounts,
      company: scenario.name,
      fiscalYearEnd: scenario.fiscalYearEnd,
      count: 5
    });
    const areas = new Set(items.map(i => i.topic));
    assert.ok(
      areas.size >= 2,
      `${scenario.slug}: ${items.length} items covered only ${areas.size} area(s)`
    );
  }
});
