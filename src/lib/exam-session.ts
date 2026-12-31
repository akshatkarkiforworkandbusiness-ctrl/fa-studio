/**
 * The exam session the server owns.
 *
 * F-12: the paper's clock and answers used to live in component state — a
 * reload restarted the two hours and threw away everything typed so far,
 * and nothing on the server could say whether an attempt was still live.
 * Now the server creates the attempt with `startAt`/`expiresAt`, remembers
 * which questions are on it, and keeps the answers as they arrive. The
 * browser renders a countdown; it does not own it.
 *
 * Two rules live here because both must hold whatever the client does:
 *
 * 1. Expiry compares the *server's* clock to `expiresAt`. A wrong local
 *    time neither extends nor shortens an attempt — the client's clock
 *    appears nowhere in the rule.
 * 2. The paper is one question per syllabus topic, so every attempt covers
 *    the same syllabus in the same proportions, while the specific
 *    questions prefer ones this student has not been served. Retakes are
 *    therefore not answer-memory exercises.
 */
import type { SectionAQuestion } from './exam-bank';

/** Two hours, as the ACCA FA paper is sat. */
export const EXAM_DURATION_SECONDS = 2 * 60 * 60;

export interface ExamSessionClock {
  startAt: Date;
  expiresAt: Date;
}

/** Hand out a paper: the clock starts now and runs for the full sitting. */
export function openSession(now: Date): ExamSessionClock {
  return { startAt: now, expiresAt: new Date(now.getTime() + EXAM_DURATION_SECONDS * 1000) };
}

/** Whole seconds left, never negative — the server's clock, not the browser's. */
export function remainingSeconds(session: ExamSessionClock, now: Date): number {
  const ms = session.expiresAt.getTime() - now.getTime();
  return Math.max(0, Math.ceil(ms / 1000));
}

/** Time is up. Decided here, once, so every route agrees. */
export function isExpired(session: ExamSessionClock, now: Date): boolean {
  return now.getTime() >= session.expiresAt.getTime();
}

/**
 * What gets graded when the paper is handed in.
 *
 * Before the deadline the request's answers are the paper. After it, the
 * server's own copy wins — `/answer` stopped accepting writes at
 * `expiresAt`, so that copy is the paper exactly as it stood when time
 * was called. The rule lives here, with an injected clock, so "expired is
 * decided by the server" is a test and not a comment.
 */
export function submissionAnswers<T>(
  session: ExamSessionClock,
  heldByServer: T,
  submitted: T,
  now: Date
): { expired: boolean; answers: T } {
  if (isExpired(session, now)) return { expired: true, answers: heldByServer };
  return { expired: false, answers: submitted };
}

/** Fisher–Yates, so a tie between two unseen questions is a fair draw. */
function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * The Section A paper: exactly one question per syllabus topic.
 *
 * Coverage is identical on every attempt — same topics, same marks — while
 * the questions themselves prefer ids this student has not been served
 * before. Once a topic's questions have all been seen, the draw decides,
 * so a third attempt is not forced into a fixed order either.
 */
export function selectSectionA<T extends { id: string; topic: string }>(
  bank: readonly T[],
  seenIds: ReadonlySet<string>,
  random: () => number = Math.random
): T[] {
  const byTopic = new Map<string, T[]>();
  for (const q of bank) {
    const group = byTopic.get(q.topic);
    if (group) group.push(q);
    else byTopic.set(q.topic, [q]);
  }

  const paper: T[] = [];
  for (const group of byTopic.values()) {
    const drawn = shuffled(group, random);
    paper.push(drawn.find(q => !seenIds.has(q.id)) ?? drawn[0]);
  }
  return paper;
}

/**
 * Section A marks for the paper that was actually handed out.
 *
 * Grading the whole bank instead would score every unseen question as a
 * wrong answer, so the paper ids are the boundary of the marking key.
 */
export function gradeSectionA(
  bank: readonly SectionAQuestion[],
  paperIds: readonly string[],
  answers: Record<string, number>
): number {
  const byId = new Map(bank.map(q => [q.id, q]));
  let score = 0;
  for (const id of paperIds) {
    const q = byId.get(id);
    if (q && answers[q.id] === q.answer) score += 2;
  }
  return score;
}
