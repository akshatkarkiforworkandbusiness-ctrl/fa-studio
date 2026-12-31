import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EXAM_DURATION_SECONDS,
  gradeSectionA,
  isExpired,
  openSession,
  remainingSeconds,
  selectSectionA,
  submissionAnswers
} from '../exam-session';
import { ACCA_EXAM_SECTION_A, SECTION_A_TOPICS, publicExamQuestions } from '../exam-bank';
import { diagnoseSectionA } from '../learning-loop';

/**
 * EXAM-01 — the attempt used to live in component state: a reload threw
 * away the answers and restarted the two hours, and nothing on the server
 * could say whether the paper was still live.
 *
 * These tests hold the three claims: the clock is the server's, a reload
 * resumes the same paper with the same remaining time, and expiry is a
 * server-side decision about the server's own copy of the answers.
 * The clock is injected everywhere — a test that had to wait two hours
 * would prove nothing that an `expiresAt` comparison does not.
 */
const ALL = ACCA_EXAM_SECTION_A;
const at = (base: Date, seconds: number) => new Date(base.getTime() + seconds * 1000);

/** A fixed draw, so a test can be repeatable without being trivial. */
function seq(values: number[]) {
  let i = 0;
  return () => values[i++ % values.length];
}

test('EXAM-01: the server opens the clock and it runs for two hours', () => {
  const now = new Date('2026-06-01T09:00:00.000Z');
  const session = openSession(now);

  assert.equal(session.startAt.getTime(), now.getTime());
  assert.equal(session.expiresAt.getTime(), now.getTime() + EXAM_DURATION_SECONDS * 1000);
  assert.equal(remainingSeconds(session, now), EXAM_DURATION_SECONDS);

  // An hour in, an hour left — measured against the clock passed in,
  // which is the server's, never anything the browser supplies.
  assert.equal(remainingSeconds(session, at(now, 3600)), 3600);
  assert.equal(isExpired(session, at(now, 3599)), false);
  assert.equal(isExpired(session, at(now, 7200)), true);
});

test('EXAM-01: the countdown stops at zero and the deadline is exact', () => {
  const now = new Date('2026-06-01T09:00:00.000Z');
  const session = openSession(now);

  // Never a negative countdown a client could render as extra time.
  assert.equal(remainingSeconds(session, at(now, 7200)), 0);
  assert.equal(remainingSeconds(session, at(now, 30 * 24 * 3600)), 0);

  // The last second is the one before the deadline; the deadline itself
  // is already up.
  assert.equal(isExpired(session, at(now, 7199)), false);
  assert.equal(isExpired(session, at(now, 7200)), true);
});

test('EXAM-01: past the deadline the server grades what it holds, not what arrives', () => {
  const now = new Date('2026-06-01T09:00:00.000Z');
  const session = openSession(now);
  const held = { answersA: { Q1: 1 }, answersB: {} };
  const typed = { answersA: { Q1: 0 }, answersB: {} };

  // Live: the request is the paper.
  const live = submissionAnswers(session, held, typed, at(now, 60));
  assert.equal(live.expired, false);
  assert.deepEqual(live.answers, typed);

  // Expired: whatever was typed after the deadline cannot reach the
  // marking key — `/answer` refused it, so the server's copy is the
  // paper exactly as it stood when time was called.
  const late = submissionAnswers(session, held, typed, at(now, 7200 + 30));
  assert.equal(late.expired, true);
  assert.deepEqual(late.answers, held, 'the deadline freezes the answers, it does not discard them');
});

test('EXAM-01: every attempt covers the same syllabus — one question per topic', () => {
  const first = selectSectionA(ALL, new Set());
  const second = selectSectionA(ALL, new Set(first.map(q => q.id)));

  // Same topics, same marks, every sitting: coverage is the blueprint,
  // not the draw.
  const expected = [...SECTION_A_TOPICS].sort();
  assert.deepEqual(first.map(q => q.topic).sort(), expected);
  assert.deepEqual(second.map(q => q.topic).sort(), expected);
  assert.equal(first.length, SECTION_A_TOPICS.length);
  assert.equal(second.length, SECTION_A_TOPICS.length);
  // One question *per topic*, not one per bank question.
  assert.equal(new Set(first.map(q => q.topic)).size, first.length);
});

test('EXAM-01: a retake prefers questions the student has not been served', () => {
  const first = selectSectionA(ALL, new Set());
  const seen = new Set(first.map(q => q.id));
  const second = selectSectionA(ALL, seen);

  const overlap = second.filter(q => seen.has(q.id));
  assert.equal(
    overlap.length,
    0,
    `unseen draw handed back seen questions: ${overlap.map(q => q.id).join(', ')}`
  );
  assert.notDeepEqual(second.map(q => q.id), first.map(q => q.id));
});

test('a third attempt still hands out a complete paper once all has been seen', () => {
  const first = selectSectionA(ALL, new Set());
  const second = selectSectionA(ALL, new Set(first.map(q => q.id)));
  const seen = new Set([...first, ...second].map(q => q.id));
  const third = selectSectionA(ALL, seen, seq([0.1, 0.9, 0.5]));

  assert.equal(third.length, SECTION_A_TOPICS.length);
  assert.equal(new Set(third.map(q => q.topic)).size, third.length);
});

test('grading is bounded by the handed-out paper', () => {
  const paper = selectSectionA(ALL, new Set());
  const ids = paper.map(q => q.id);

  // Every handed-out question right: full Section A marks.
  const perfect: Record<string, number> = {};
  for (const q of paper) perfect[q.id] = q.answer;
  assert.equal(gradeSectionA(ALL, ids, perfect), paper.length * 2);

  // One wrong answer costs exactly that question's two marks — but only
  // if the rest of the paper was answered: an unanswered question also
  // scores nothing, which is what makes this a marking test.
  const wrong: Record<string, number> = {};
  for (const q of paper) wrong[q.id] = q.answer;
  wrong[paper[0].id] = (paper[0].answer + 1) % 4;
  assert.equal(gradeSectionA(ALL, ids, wrong), (paper.length - 1) * 2);

  // A question that was never handed out cannot score, however correct
  // the answer: the rest of the bank is outside the attempt.
  const offPaper = ALL.find(q => !ids.includes(q.id))!;
  assert.equal(gradeSectionA(ALL, ids, { [offPaper.id]: offPaper.answer }), 0);
});

test('the paper the browser receives carries no marking key and nothing else', () => {
  const paper = selectSectionA(ALL, new Set());
  const served = publicExamQuestions(paper.map(q => q.id));

  assert.equal(served.sectionA.length, paper.length);
  const serialized = JSON.stringify(served);
  assert.equal(serialized.includes('"answer"'), false);
  assert.equal(serialized.includes('"explanation"'), false);
  // Exactly the handed-out ids — a retake cannot read ahead in the bank.
  assert.deepEqual(served.sectionA.map(q => q.id).sort(), [...paper.map(q => q.id)].sort());
});

test('the bank backs the blueprint: every topic has exactly two questions', () => {
  // The selection logic promises one question per topic with an unseen
  // alternative behind it. This is the content-side invariant that makes
  // that promise keepable on a second attempt.
  assert.equal(ALL.length, SECTION_A_TOPICS.length * 2);
  for (const topic of SECTION_A_TOPICS) {
    const group = ALL.filter(q => q.topic === topic);
    assert.equal(group.length, 2, `${topic} should have exactly two questions, found ${group.length}`);
  }

  const ids = ALL.map(q => q.id);
  assert.equal(new Set(ids).size, ids.length, 'question ids must be unique');
  for (const q of ALL) {
    assert.equal(q.options.length, 4, `${q.id} needs four options`);
    assert.ok(q.answer >= 0 && q.answer < q.options.length, `${q.id} answer must index an option`);
    assert.ok(q.q.trim().length > 10, `${q.id} needs a real question`);
    assert.ok(q.explanation.trim().length > 10, `${q.id} needs a real explanation`);
  }
});

test('diagnosis counts the paper, not the bank — unseen questions are outside the attempt', () => {
  const paper = selectSectionA(ALL, new Set());
  const ids = paper.map(q => q.id);
  const answers: Record<string, number> = { [paper[0].id]: paper[0].answer };

  const diag = diagnoseSectionA(answers, ids);
  const covered = diag.areas.reduce((n, a) => n + a.total, 0);
  assert.equal(covered, ids.length, 'only the handed-out paper is diagnosed');
  assert.equal(diag.answered, 1);

  // Without a paper the whole bank is diagnosed — the original
  // fixed-paper default the rest of the product still relies on.
  const whole = diagnoseSectionA(answers);
  assert.equal(whole.areas.reduce((n, a) => n + a.total, 0), ALL.length);
});
