import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MASTERY_VARIANTS_REQUIRED,
  STATUS_LABEL,
  emptyRecord,
  fromStored,
  isExamAssessed,
  markRead,
  recordAttempt,
  standardsForTopic
} from '../mastery';

/**
 * LEARN-01 — the Study Hub used to hand out "Mastered" on a click.
 *
 * The regression test asks for three things: a single click cannot master a
 * topic; one correct answer is not enough where transfer is needed; and a
 * later wrong answer sends the objective back to review. These are those,
 * stated as behaviour of the state machine the badge is built from.
 */
const attempt = (problemId: string, correct: boolean, topic = 'INVENTORY') => ({
  topic: topic as 'INVENTORY',
  problemId,
  correct
});

test('LEARN-01: Mark Studied records Read, never Mastered', () => {
  // A click with no assessment behind it must leave the topic at Read.
  const afterClick = markRead(null);
  assert.equal(afterClick.status, 'READ');
  assert.notEqual(afterClick.status, 'MASTERED');
  assert.equal(STATUS_LABEL[afterClick.status], 'Read');

  // Pressing it again never upgrades anything — you cannot read to a badge.
  assert.equal(markRead(afterClick).status, 'READ');
  assert.equal(markRead({ status: 'PRACTISED', solvedVariants: ['a'] }).status, 'PRACTISED');
  assert.equal(markRead({ status: 'MASTERED', solvedVariants: ['a', 'b'] }).status, 'MASTERED');
});

test('a correct first attempt is not mastery — one variant is below the threshold', () => {
  const first = recordAttempt(null, attempt('prac-1', true));
  assert.equal(first.status, 'PRACTISED', 'doing the work once is Practised, not Mastered');
  assert.equal(first.solvedVariants.length, 1);
  assert.ok(MASTERY_VARIANTS_REQUIRED > 1, 'threshold must demand more than one hit');
});

test('two different variants solved correctly reach Mastered', () => {
  let record = recordAttempt(null, attempt('prac-1', true));
  record = recordAttempt(record, attempt('prac-2', true));
  assert.equal(record.status, 'MASTERED');
  assert.deepEqual(record.solvedVariants, ['prac-1', 'prac-2']);
});

test('the same problem re-entered is not a second variant', () => {
  let record = recordAttempt(null, attempt('prac-1', true));
  record = recordAttempt(record, attempt('prac-1', true));
  assert.equal(record.status, 'PRACTISED', 'same numbers twice is one variant, not two');
  assert.equal(record.solvedVariants.length, 1);
});

test('a later incorrect attempt returns a mastered topic to review, and clears the evidence', () => {
  let record = recordAttempt(null, attempt('prac-1', true));
  record = recordAttempt(record, attempt('prac-2', true));
  assert.equal(record.status, 'MASTERED');

  // The regression case: a wrong answer after the badge was earned.
  record = recordAttempt(record, attempt('prac-3', false));
  assert.equal(record.status, 'PRACTISED', 'the objective goes back to review, not all the way down');
  assert.equal(record.solvedVariants.length, 0, 'the work behind the badge is exactly what was lost');

  // Re-mastering is a retest: one lucky retry is not enough again.
  record = recordAttempt(record, attempt('prac-4', true));
  assert.equal(record.status, 'PRACTISED', 'must rebuild two fresh variants, not re-assert the old result');
  record = recordAttempt(record, attempt('prac-5', true));
  assert.equal(record.status, 'MASTERED');
});

test('a failed attempt still counts as practice, and never adds a variant', () => {
  const failed = recordAttempt({ status: 'READ', solvedVariants: [] }, attempt('prac-1', false));
  assert.equal(failed.status, 'PRACTISED');
  assert.equal(failed.solvedVariants.length, 0);

  const notStarted = recordAttempt(null, attempt('prac-1', false));
  assert.equal(notStarted.status, 'PRACTISED');
  assert.equal(notStarted.solvedVariants.length, 0);
});

test('attribution: a lab topic only earns credit for the standards it is mapped to', () => {
  // The mapping is the report ask: link each standard to its simulation.
  assert.deepEqual(standardsForTopic('INVENTORY'), ['IAS 2']);
  assert.deepEqual(standardsForTopic('PROVISIONS'), ['IAS 37']);
  assert.deepEqual(standardsForTopic('ACCRUALS'), ['IAS 10']);
  assert.deepEqual(standardsForTopic('REVENUE'), ['IFRS 15']);

  // IAS 16 and IAS 38 share the non-current-assets simulation.
  assert.deepEqual(standardsForTopic('NON_CURRENT_ASSETS'), ['IAS 16', 'IAS 38']);

  // Standards with no faithful simulation get nothing from the lab —
  // the badge stops at Read rather than claiming practice it never saw.
  assert.deepEqual(standardsForTopic('ERRORS'), []);
});

test('standards the lab cannot assess say so instead of offering a badge', () => {
  // Cash flow and consolidation are examined, not simulated here.
  assert.equal(isExamAssessed('IAS 7'), true);
  assert.equal(isExamAssessed('IFRS 3 & IFRS 10'), true);

  // The seven with a simulation are lab-assessed.
  assert.equal(isExamAssessed('IAS 2'), false);
  assert.equal(isExamAssessed('IAS 16'), false);
  assert.equal(isExamAssessed('IAS 38'), false);
  assert.equal(isExamAssessed('IFRS 15'), false);
  assert.equal(isExamAssessed('IAS 37'), false);
  assert.equal(isExamAssessed('IAS 10'), false);
  assert.equal(isExamAssessed('IFRS 18'), false);
});

test('fromStored survives a legacy or malformed row without inventing mastery', () => {
  assert.equal(fromStored(null), null);
  assert.deepEqual(fromStored({ status: 'NOT_STARTED', solvedVariants: [] }), emptyRecord());

  // Unknown status and junk in the variant list degrade to the honest floor.
  const junk = fromStored({ status: 'MASTERED', solvedVariants: 'nope' });
  assert.equal(junk?.status, 'PRACTISED', 'a badge with no evidence behind it is not a badge');
  assert.deepEqual(junk?.solvedVariants, []);

  const unknown = fromStored({ status: 'SOMETHING_ELSE', solvedVariants: [] });
  assert.equal(unknown?.status, 'NOT_STARTED');

  // One variant claimed as Mastered is below the threshold, same rule.
  const thin = fromStored({ status: 'MASTERED', solvedVariants: ['only-one'] });
  assert.equal(thin?.status, 'PRACTISED');

  const partial = fromStored({ status: 'PRACTISED', solvedVariants: ['a', 7, null, 'b'] });
  assert.deepEqual(partial?.solvedVariants, ['a', 'b']);
});
