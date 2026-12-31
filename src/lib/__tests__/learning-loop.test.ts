import test from 'node:test';
import assert from 'node:assert/strict';

import { ACCA_EXAM_SECTION_A, SECTION_A_TOPICS } from '../exam-bank';
import {
  SYLLABUS_AREAS,
  areaForTopic,
  buildReviewQueue,
  diagnoseSectionA,
  summarizeWorkAttempts,
  withWorkMistakes
} from '../learning-loop';
import type { AttemptRecord, ExamDiagnosis, WorkAttemptRecord } from '../learning-loop';
import { IFRS_STANDARDS } from '../curriculum';

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

/**
 * The paper, not the bank: every attempt is one question per syllabus
 * topic, and that drawn set is what a diagnosis grades (F-12). The first
 * question of each topic in bank order keeps the fixture deterministic
 * while still being a real paper.
 */
const PAPER = SECTION_A_TOPICS.map(topic => ACCA_EXAM_SECTION_A.find(q => q.topic === topic)!);
const PAPER_IDS = new Set(PAPER.map(q => q.id));

/** Answers for the paper: right on `correctIds`, wrong everywhere else. */
const answersFrom = (correctIds: Set<string>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const q of PAPER) {
    out[q.id] = correctIds.has(q.id) ? q.answer : q.answer === 0 ? 1 : 0;
  }
  return out;
};

const idsInArea = (areaId: string): string[] =>
  PAPER.filter(q => areaForTopic(q.topic)?.id === areaId).map(q => q.id);

/** The same paper as the plain id list the diagnosis takes. */
const PAPER_ID_LIST: string[] = [...PAPER_IDS];

const record = (answers: Record<string, number>, at: string): AttemptRecord => ({
  answersJson: JSON.stringify({ answersA: answers }),
  createdAt: at
});

const areaOf = (diagnosis: ExamDiagnosis, id: string) => {
  const found = diagnosis.areas.find(a => a.id === id);
  assert.ok(found, `diagnosis is missing area ${id}`);
  return found;
};

/* ------------------------------------------------------------------ *
 * Area coverage — a question that maps to no area vanishes from the
 * diagnosis silently, so this is the invariant everything else leans on.
 * ------------------------------------------------------------------ */

test('every Section A topic belongs to exactly one syllabus area', () => {
  const seen = new Map<string, number>();
  for (const area of SYLLABUS_AREAS) {
    for (const topic of area.topics) seen.set(topic, (seen.get(topic) ?? 0) + 1);
  }

  const problems: string[] = [];
  for (const q of ACCA_EXAM_SECTION_A) {
    const count = seen.get(q.topic) ?? 0;
    if (count !== 1) problems.push(`${q.id} "${q.topic}" maps ${count} times`);
  }
  for (const [topic, count] of seen) {
    if (count > 1) problems.push(`"${topic}" listed in ${count} areas`);
    if (!ACCA_EXAM_SECTION_A.some(q => q.topic === topic)) {
      problems.push(`area lists a topic the bank does not carry: "${topic}"`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every area carries at least one question', () => {
  for (const area of SYLLABUS_AREAS) {
    const count = ACCA_EXAM_SECTION_A.filter(q => areaForTopic(q.topic)?.id === area.id).length;
    assert.ok(count > 0, `${area.id} has no questions and would read as a false 100%`);
  }
});

test('every prescribed standard exists in the study hub', () => {
  for (const area of SYLLABUS_AREAS) {
    if (!area.standardCode) continue;
    assert.ok(
      IFRS_STANDARDS.some(s => s.code === area.standardCode),
      `${area.id} links to "${area.standardCode}", which is not in the study hub`
    );
  }
});

test('every area offers a next step', () => {
  // The whole point of the diagnosis is the prescription. An area with no
  // practice topic and no tab would render a verdict and nothing to do about it.
  for (const area of SYLLABUS_AREAS) {
    assert.ok(
      area.practiceTopic || area.suggestTab,
      `${area.id} has neither a practice topic nor a tab to open`
    );
  }
});

/* ------------------------------------------------------------------ *
 * Diagnosis
 * ------------------------------------------------------------------ */

test('a clean paper comes back fully secure with nothing prioritised', () => {
  const d = diagnoseSectionA(answersFrom(PAPER_IDS), PAPER_ID_LIST);

  assert.equal(d.answered, 35);
  assert.equal(d.secureCount, SYLLABUS_AREAS.length);
  assert.equal(d.weakCount, 0);
  assert.deepEqual(d.priorities, []);
  for (const area of d.areas) {
    assert.equal(area.percent, 100, `${area.id} should be 100%`);
    assert.equal(area.verdict, 'SECURE');
    assert.deepEqual(area.missedTopics, []);
  }
});

test('a paper answered entirely wrongly marks every area weak', () => {
  const d = diagnoseSectionA(answersFrom(new Set()), PAPER_ID_LIST);

  assert.equal(d.answered, 35);
  assert.equal(d.secureCount, 0);
  assert.equal(d.weakCount, SYLLABUS_AREAS.length);
  assert.equal(d.priorities.length, SYLLABUS_AREAS.length);
  for (const area of d.areas) assert.equal(area.verdict, 'WEAK', `${area.id} should be WEAK`);
});

test('verdicts follow the documented rule at every achievable score', () => {
  // SECURE >= 75%, NEEDS_WORK >= 40%, WEAK below that. Sweeping every score
  // each area can actually produce checks the rule and the denominators
  // together, without betting on any one area having a convenient size.
  const verdictsSeen = new Set<string>();
  const partialSeen = new Set<string>();

  for (const area of SYLLABUS_AREAS) {
    const ids = idsInArea(area.id);
    assert.ok(ids.length > 0, `${area.id} has no questions`);

    for (let n = 0; n <= ids.length; n++) {
      const diagnosis = diagnoseSectionA(answersFrom(new Set(ids.slice(0, n))), PAPER_ID_LIST);
      const got = areaOf(diagnosis, area.id);
      const percent = Math.round((n / ids.length) * 100);
      const expected = percent >= 75 ? 'SECURE' : percent >= 40 ? 'NEEDS_WORK' : 'WEAK';

      assert.equal(got.percent, percent, `${area.id}: ${n}/${ids.length} percent`);
      assert.equal(got.verdict, expected, `${area.id}: ${n}/${ids.length} = ${percent}% should be ${expected}`);

      verdictsSeen.add(expected);
      if (percent > 0 && percent < 100) partialSeen.add(`${percent}:${expected}`);
    }
  }

  assert.deepEqual([...verdictsSeen].sort(), ['NEEDS_WORK', 'SECURE', 'WEAK']);
  // Guards against a sweep that only ever saw the two extremes: the 75% line
  // has to be doing work, and so does the 40% one.
  assert.ok([...partialSeen].some(k => k.endsWith(':SECURE')), 'no partial score was ever SECURE');
  assert.ok([...partialSeen].some(k => k.endsWith(':NEEDS_WORK')), 'no partial score was ever NEEDS_WORK');
  assert.ok([...partialSeen].some(k => k.endsWith(':WEAK')), 'no partial score was ever WEAK');
});

test('areas are reported weakest first and counts add up', () => {
  const firstTen = new Set(PAPER.slice(0, 10).map(q => q.id));
  const d = diagnoseSectionA(answersFrom(firstTen), PAPER_ID_LIST);

  assert.equal(d.answered, 35);
  assert.equal(d.areas.reduce((sum, a) => sum + a.correct, 0), 10);
  assert.equal(d.areas.reduce((sum, a) => sum + a.total, 0), PAPER.length);

  for (let i = 1; i < d.areas.length; i++) {
    assert.ok(
      d.areas[i - 1].percent <= d.areas[i].percent,
      `areas must be weakest first, but ${d.areas[i - 1].id} (${d.areas[i - 1].percent}%) precedes ${d.areas[i].id} (${d.areas[i].percent}%)`
    );
  }

  // The priorities list is exactly the non-secure areas, in the same order.
  const expectedPriorities = d.areas.filter(a => a.verdict !== 'SECURE').map(a => a.id);
  assert.deepEqual(d.priorities, expectedPriorities);
});

test('unanswered questions count against the area but not against coverage', () => {
  const d = diagnoseSectionA({}, PAPER_ID_LIST);

  assert.equal(d.answered, 0, 'nothing was attempted');
  assert.equal(d.secureCount, 0);
  for (const area of d.areas) {
    assert.equal(area.percent, 0, `${area.id} should score 0 when unanswered`);
    assert.equal(area.total, PAPER.filter(q => areaForTopic(q.topic)?.id === area.id).length);
  }
});

test('the diagnosis exposes aggregates only — never a marking key', () => {
  const json = JSON.stringify(diagnoseSectionA(answersFrom(new Set()), PAPER_ID_LIST));
  for (const forbidden of ['"answer"', '"explanation"', '"expected"', '"working"', '"options"']) {
    assert.ok(!json.includes(forbidden), `diagnosis leaked ${forbidden}`);
  }
});

/* ------------------------------------------------------------------ *
 * Review queue — derived from attempt history, so no schema is needed.
 * ------------------------------------------------------------------ */

test('a student with no attempts gets an empty queue', () => {
  const q = buildReviewQueue([]);
  assert.equal(q.total, 0);
  assert.equal(q.mastered, 0);
  assert.equal(q.attemptsConsidered, 0);
  assert.deepEqual(q.items, []);
  assert.deepEqual(q.byArea, []);
});

test('getting a question right after getting it wrong clears it from the queue', () => {
  const q = buildReviewQueue([
    record(answersFrom(new Set()), '2026-01-01T00:00:00.000Z'),
    record(answersFrom(PAPER_IDS), '2026-01-08T00:00:00.000Z')
  ]);

  assert.equal(q.total, 0, 'the most recent answer was right, so nothing is due');
  assert.equal(q.mastered, 35);
  assert.equal(q.attemptsConsidered, 2);
});

test('missing a question you previously passed puts it back in the queue', () => {
  const q = buildReviewQueue([
    record(answersFrom(PAPER_IDS), '2026-01-01T00:00:00.000Z'),
    record(answersFrom(new Set()), '2026-01-08T00:00:00.000Z')
  ]);

  assert.equal(q.total, 35);
  assert.equal(q.mastered, 0);
  assert.equal(q.items.length, 35);
  for (const item of q.items) {
    assert.equal(item.timesMissed, 1, `${item.questionId} should be counted once`);
    assert.ok(item.areaId && item.areaLabel, `${item.questionId} lost its area`);
  }
});

test('leaving a question blank is not evidence about it', () => {
  const q = buildReviewQueue([
    { answersJson: JSON.stringify({ answersA: {} }), createdAt: '2026-01-01T00:00:00.000Z' },
    record(answersFrom(PAPER_IDS), '2026-01-08T00:00:00.000Z')
  ]);

  assert.equal(q.total, 0, 'a blank followed by a correct answer is proven');
  assert.equal(q.mastered, 35);
  assert.equal(q.attemptsConsidered, 2);
});

test('the most recent attempt wins while misses accumulate', () => {
  const allButOne = new Set(PAPER.slice(0, 34).map(q => q.id));
  const survivor = PAPER[34];

  const q = buildReviewQueue([
    record(answersFrom(new Set()), '2026-01-01T00:00:00.000Z'), // wrong on all 35
    record(answersFrom(new Set()), '2026-01-05T00:00:00.000Z'), // wrong on all 35 again
    record(answersFrom(allButOne), '2026-01-09T00:00:00.000Z') // only the survivor still wrong
  ]);

  assert.equal(q.total, 1, 'only the question still wrong on the latest attempt is due');
  assert.equal(q.mastered, 34);
  assert.equal(q.items[0].questionId, survivor.id);
  assert.equal(q.items[0].timesMissed, 3, 'it was missed in all three attempts');
});

test('the queue is ordered most-missed first and grouped by area', () => {
  const q = buildReviewQueue([
    record(answersFrom(new Set()), '2026-01-01T00:00:00.000Z'),
    record(answersFrom(new Set()), '2026-01-05T00:00:00.000Z')
  ]);

  assert.equal(q.total, 35);
  for (let i = 1; i < q.items.length; i++) {
    assert.ok(
      q.items[i - 1].timesMissed >= q.items[i].timesMissed,
      'items must be ordered most-missed first'
    );
  }

  const grouped = q.byArea.reduce((sum, a) => sum + a.count, 0);
  assert.equal(grouped, q.total, 'the area breakdown must account for every due question');
  assert.equal(
    q.byArea.reduce((sum, a) => sum + a.count, 0),
    SYLLABUS_AREAS.reduce((sum, area) => {
      return sum + PAPER.filter(x => areaForTopic(x.topic)?.id === area.id).length;
    }, 0)
  );
});

test('a corrupt attempt record does not take the queue down', () => {
  const q = buildReviewQueue([
    { answersJson: 'not json at all', createdAt: '2026-01-01T00:00:00.000Z' },
    { answersJson: JSON.stringify({ answersA: 'wrong shape' }), createdAt: '2026-01-02T00:00:00.000Z' },
    record(answersFrom(new Set()), '2026-01-03T00:00:00.000Z')
  ]);

  assert.equal(q.attemptsConsidered, 1, 'only the well-formed record counts');
  assert.equal(q.total, 35);
});

test('an out-of-order history is still read as a history', () => {
  // The API returns newest first; the queue must sort it back into sequence
  // or "latest answer" would be computed from the oldest attempt.
  const q = buildReviewQueue([
    record(answersFrom(PAPER_IDS), '2026-01-08T00:00:00.000Z'), // newest first, as served
    record(answersFrom(new Set()), '2026-01-01T00:00:00.000Z')
  ]);

  assert.equal(q.total, 0, 'the newest attempt was correct and must win');
  assert.equal(q.mastered, 35);
});

/* ------------------------------------------------------------------ *
 * Work Inbox mistakes feed the same queue (F-15)
 * ------------------------------------------------------------------ */

const workRow = (
  itemId: string,
  topic: string,
  classificationCorrect: boolean,
  passed: boolean,
  at: string,
  posted = false,
  companyId = 'co-1'
): WorkAttemptRecord => ({
  companyId,
  itemId,
  topic,
  classificationCorrect,
  passed,
  posted,
  createdAt: new Date(at)
});

test('F-15: the latest attempt decides — unfinished documents are due, clean or posted ones are proven', () => {
  const rows = [
    // Journal fixed but never posted, and the classification was never
    // right: still to finish, and neither try counts as clean.
    workRow('inbox-a-0', 'INVENTORY', false, false, '2026-01-01T00:00:00.000Z'),
    workRow('inbox-a-0', 'INVENTORY', false, true, '2026-01-02T00:00:00.000Z'),
    // Wrong first, clean last: out of the queue — the newest try is the
    // one that counts, exactly as on the paper.
    workRow('inbox-a-1', 'ACCRUALS', false, false, '2026-01-01T00:00:00.000Z'),
    workRow('inbox-a-1', 'ACCRUALS', true, true, '2026-01-02T00:00:00.000Z'),
    // Misclassified but posted: a wrong classification cannot be re-picked
    // after the reveal, and posting is how that mistake is closed out.
    workRow('inbox-a-2', 'PROVISIONS', false, true, '2026-01-01T00:00:00.000Z', true),
    // Never posted, never clean: due, with both tries counted.
    workRow('inbox-a-3', 'ERRORS', false, false, '2026-01-01T00:00:00.000Z'),
    workRow('inbox-a-3', 'ERRORS', false, false, '2026-01-02T00:00:00.000Z')
  ];

  const { due, proven } = summarizeWorkAttempts(rows);
  assert.equal(due.length, 2, 'only the unfinished documents are due');
  assert.deepEqual(due.map(d => d.questionId).sort(), ['co-1:inbox-a-0', 'co-1:inbox-a-3']);
  assert.equal(proven, 2, 'a clean latest try and a posted one are both proven');

  const a0 = due.find(d => d.questionId === 'co-1:inbox-a-0')!;
  assert.equal(a0.timesMissed, 2, 'both tries fell short of a clean record');
  const a3 = due.find(d => d.questionId === 'co-1:inbox-a-3')!;
  assert.equal(a3.timesMissed, 2);
});

test('F-15: the same slot in two companies stays two documents in the queue', () => {
  // Same seed, same slot — two different companies. Without the company
  // in the key their histories would merge and one would grade the other.
  const { due, proven } = summarizeWorkAttempts([
    workRow('inbox-x-0', 'INVENTORY', true, true, '2026-01-01T00:00:00.000Z', false, 'co-a'),
    workRow('inbox-x-0', 'ERRORS', false, false, '2026-01-01T00:00:00.000Z', false, 'co-b')
  ]);

  assert.equal(due.length, 1, 'only the unfinished company is due');
  assert.equal(due[0].questionId, 'co-b:inbox-x-0');
  assert.equal(proven, 1, 'the clean one in the other company is proven');
});

test('F-15: a miss lands in the syllabus area that owns the practice topic', () => {
  const { due } = summarizeWorkAttempts([
    workRow('inbox-b-0', 'INVENTORY', false, false, '2026-01-01T00:00:00.000Z')
  ]);

  assert.equal(due.length, 1);
  assert.equal(due[0].areaId, 'inventory');
  assert.equal(due[0].areaLabel, 'Inventories');
  assert.equal(due[0].topic, 'IAS 2 Inventory');
  assert.equal(due[0].timesMissed, 1);
  assert.equal(due[0].lastMissedAt, '2026-01-01T00:00:00.000Z');
});

test('F-15: a topic no syllabus panel claims still reaches the queue under its own chip', () => {
  const { due } = summarizeWorkAttempts([
    workRow('inbox-c-0', 'RECEIVABLES', false, false, '2026-01-01T00:00:00.000Z')
  ]);

  assert.equal(due.length, 1, 'the mistake still happened — it is not dropped');
  assert.equal(due[0].areaId, 'work-receivables');
  assert.equal(due[0].areaLabel, 'Receivables');
});

test('F-15: work mistakes join the totals and the area chips still add up', () => {
  const exam = buildReviewQueue([record(answersFrom(new Set()), '2026-01-01T00:00:00.000Z')]);
  assert.equal(exam.total, 35);

  const merged = withWorkMistakes(exam, [
    workRow('inbox-d-0', 'INVENTORY', false, false, '2026-01-02T00:00:00.000Z'),
    workRow('inbox-d-1', 'INVENTORY', true, true, '2026-01-02T00:00:00.000Z') // proven
  ]);

  assert.equal(merged.total, 36, 'one unfinished document joins the due list');
  assert.equal(merged.mastered, exam.mastered + 1, 'the clean one counts as proven');
  assert.equal(merged.attemptsConsidered, exam.attemptsConsidered, 'papers sat still counts papers');
  assert.equal(merged.items.length, merged.total, 'every due item is in the list exactly once');
  const chipTotal = merged.byArea.reduce((n, a) => n + a.count, 0);
  assert.equal(chipTotal, merged.total, 'every due item is on exactly one chip');
});

test('F-15: with no work history the queue is untouched — same object, not a copy', () => {
  const exam = buildReviewQueue([record(answersFrom(new Set()), '2026-01-01T00:00:00.000Z')]);
  assert.equal(withWorkMistakes(exam, []), exam);
});
