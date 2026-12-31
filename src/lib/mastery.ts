/**
 * What "Mastered" is allowed to mean.
 *
 * The Study Hub used to hand out the label on a click: open the card, press
 * "Mark Studied", watch the badge turn green. Nothing was recalled, nothing
 * was applied, and the progress line told the student they knew a standard
 * they had only read the title of.
 *
 * So the badge is now a state machine over evidence. Four states, in the
 * order the report asks for — Not started, Read, Practised, Mastered — and
 * only the Journal Lab can supply the evidence, because it is the one place
 * in the product where the student *does* the accounting: writes the entry,
 * grades it, posts it to the live ledger. Reading a card is Read. One
 * correct answer is Practised, not Mastered — a single hit can be luck, and
 * an objective that needs transfer is not proven by one attempt. Two
 * different question variants, each carried correctly to the ledger, is a
 * threshold; and a later wrong answer takes the badge away again and
 * clears the evidence, so re-mastering means doing the work twice more.
 *
 * The report suggests a retest after a delay as well. The retest here is
 * the failure itself: the evidence is wiped, so the student meets fresh
 * variants rather than re-asserting an old result. A clock-gated badge
 * would be unearnable in a demonstration session and unauditable in a
 * test, and the property that matters — that mastery is never claimed
 * without current, correct work — holds without one.
 */

import { IFRS_STANDARDS } from './curriculum';
import type { PracticeTopic } from './practice-lab';

export type MasteryStatus = 'NOT_STARTED' | 'READ' | 'PRACTISED' | 'MASTERED';

export interface MasteryRecord {
  status: MasteryStatus;
  /** Distinct Journal Lab problem ids solved correctly and posted. */
  solvedVariants: string[];
}

/** One graded posting in the Journal Lab, as the lab reports it. */
export interface AttemptEvidence {
  topic: PracticeTopic;
  /** `PracticeProblem.id` — seed-derived, so a regenerate is a new variant. */
  problemId: string;
  correct: boolean;
}

/**
 * Two different question variants, each posted. One is not enough: the
 * second problem is generated afresh, so it cannot be the same numbers
 * re-entered from memory.
 */
export const MASTERY_VARIANTS_REQUIRED = 2;

const STATUS_ORDER: MasteryStatus[] = ['NOT_STARTED', 'READ', 'PRACTISED', 'MASTERED'];

export const STATUS_LABEL: Record<MasteryStatus, string> = {
  NOT_STARTED: 'Not started',
  READ: 'Read',
  PRACTISED: 'Practised',
  MASTERED: 'Mastered'
};

/** The empty record: nothing read, nothing practised, nothing claimed. */
export function emptyRecord(): MasteryRecord {
  return { status: 'NOT_STARTED', solvedVariants: [] };
}

/** Which standards a Journal Lab topic earns evidence for. */
export function standardsForTopic(topic: PracticeTopic): string[] {
  return IFRS_STANDARDS.filter(s => s.practiceTopics?.includes(topic)).map(s => s.code);
}

/** Standards the lab cannot assess: the exam covers them, the lab does not. */
export function isExamAssessed(code: string): boolean {
  const standard = IFRS_STANDARDS.find(s => s.code === code);
  return !!standard && !standard.practiceTopics?.length;
}

/**
 * The student opened and read the standard.
 *
 * This is all "Mark Studied" ever does. It moves Not started → Read and
 * nothing else: reading is not recall, not application, and above all not
 * mastery (LEARN-01 — a click without an assessment must leave the topic
 * at Read). Pressing it again on a topic that already has evidence changes
 * nothing; you cannot read your way to a badge you lost.
 */
export function markRead(record: MasteryRecord | null): MasteryRecord {
  if (!record) return { status: 'READ', solvedVariants: [] };
  if (record.status === 'NOT_STARTED') return { ...record, status: 'READ' };
  return { ...record };
}

/**
 * Record one graded, posted attempt against a record that already belongs
 * to a standard this topic earns credit for.
 *
 * A wrong answer while Mastered sends the topic back to review: the badge
 * goes and the evidence with it, because the work that earned it is exactly
 * what the student has just shown they can no longer do. Re-mastering then
 * takes two fresh variants, not one lucky retry.
 */
export function recordAttempt(record: MasteryRecord | null, attempt: AttemptEvidence): MasteryRecord {
  const current = record ?? emptyRecord();

  if (!attempt.correct) {
    if (current.status === 'MASTERED') {
      return { status: 'PRACTISED', solvedVariants: [] };
    }
    // A failed attempt is still an attempt: the student has sat down and
    // done a problem, which is exactly what Practised means. It never adds
    // a variant — only correct work counts toward the badge.
    return {
      status: current.status === 'NOT_STARTED' || current.status === 'READ' ? 'PRACTISED' : current.status,
      solvedVariants: current.solvedVariants
    };
  }

  const solvedVariants = current.solvedVariants.includes(attempt.problemId)
    ? current.solvedVariants
    : [...current.solvedVariants, attempt.problemId];

  const practised: MasteryRecord = {
    status: current.status === 'MASTERED' ? 'MASTERED' : 'PRACTISED',
    solvedVariants
  };

  if (
    practised.status !== 'MASTERED' &&
    practised.solvedVariants.length >= MASTERY_VARIANTS_REQUIRED
  ) {
    return { ...practised, status: 'MASTERED' };
  }
  return practised;
}

/** A record as the API stores it (JSON variant list arrives as unknown). */
export function fromStored(row: {
  status: string;
  solvedVariants: unknown;
} | null): MasteryRecord | null {
  if (!row) return null;
  const status = STATUS_ORDER.includes(row.status as MasteryStatus)
    ? (row.status as MasteryStatus)
    : 'NOT_STARTED';
  const solved = Array.isArray(row.solvedVariants)
    ? row.solvedVariants.filter((v): v is string => typeof v === 'string')
    : [];
  // Mastered is a claim about evidence, so it is re-checked on the way back
  // in: a corrupt or hand-edited row that says MASTERED with nothing behind
  // it degrades to Practised rather than wearing a badge it cannot show.
  if (status === 'MASTERED' && solved.length < MASTERY_VARIANTS_REQUIRED) {
    return { status: 'PRACTISED', solvedVariants: solved };
  }
  return { status, solvedVariants: solved };
}
