/**
 * Exam attempt rows, as the server owns them.
 *
 * Every route that touches an attempt goes through here so the rules hold
 * in one place: one open attempt per student, the clock is the server's,
 * an expired attempt is closed by grading what the server itself holds,
 * and the paper handed out is the paper graded.
 *
 * Server-only: this module writes to the database.
 */
import { prisma } from './prisma';
import {
  ACCA_EXAM_SECTION_A,
  EXAM_MAX_SCORE,
  EXAM_PASS_MARK,
  gradeSectionB,
  publicExamQuestions
} from './exam-bank';
import {
  gradeSectionA,
  isExpired,
  openSession,
  remainingSeconds,
  selectSectionA,
  type ExamSessionClock
} from './exam-session';
import type { ExamAttempt } from '@prisma/client';

export const OPEN_STATUS = 'IN_PROGRESS';

export type SavedAnswers = {
  answersA?: Record<string, number>;
  answersB?: Record<string, number | string>;
};

/** The clock an attempt row describes. A missing deadline reads as already up. */
export function clockOf(row: Pick<ExamAttempt, 'startAt' | 'expiresAt'>): ExamSessionClock {
  return { startAt: row.startAt, expiresAt: row.expiresAt ?? row.startAt };
}

export async function findOpenAttempt(userId: string): Promise<ExamAttempt | null> {
  return prisma.examAttempt.findFirst({
    where: { userId, status: OPEN_STATUS },
    orderBy: { createdAt: 'desc' }
  });
}

/** Every question id this student has already been served, on any attempt. */
export async function seenPaperIds(userId: string): Promise<Set<string>> {
  const rows = await prisma.examAttempt.findMany({
    where: { userId },
    select: { paperIds: true }
  });
  const seen = new Set<string>();
  for (const row of rows) {
    if (Array.isArray(row.paperIds)) {
      for (const id of row.paperIds) if (typeof id === 'string') seen.add(id);
    }
  }
  return seen;
}

export function paperIdsOf(row: Pick<ExamAttempt, 'paperIds'>): string[] {
  return Array.isArray(row.paperIds)
    ? row.paperIds.filter((id): id is string => typeof id === 'string')
    : [];
}

export function savedAnswersOf(row: Pick<ExamAttempt, 'savedAnswers'>): SavedAnswers {
  const saved = row.savedAnswers;
  if (!saved || typeof saved !== 'object') return {};
  const record = saved as SavedAnswers;
  return {
    answersA: record.answersA && typeof record.answersA === 'object' ? record.answersA : {},
    answersB: record.answersB && typeof record.answersB === 'object' ? record.answersB : {}
  };
}

/**
 * A fresh paper: one question per syllabus topic, preferring questions
 * this student has not been served. Coverage identical, questions not.
 */
export function drawPaper(seen: ReadonlySet<string>): string[] {
  return selectSectionA(ACCA_EXAM_SECTION_A, seen).map(q => q.id);
}

/** The payload the browser renders: the clock, the paper, the answers so far. */
export function sessionPayload(row: ExamAttempt, now: Date) {
  const paperIds = paperIdsOf(row);
  return {
    attemptId: row.id,
    startAt: row.startAt.toISOString(),
    expiresAt: (row.expiresAt ?? row.startAt).toISOString(),
    remainingSeconds: remainingSeconds(clockOf(row), now),
    paper: publicExamQuestions(paperIds),
    savedAnswers: savedAnswersOf(row)
  };
}

/**
 * Time is up while nobody was looking: grade the answers the server holds
 * and close the attempt as EXPIRED. Nothing typed after the deadline
 * exists — `/answer` refuses it — so this is the paper exactly as it
 * stood when the clock stopped.
 */
export async function finalizeExpired(row: ExamAttempt) {
  const paperIds = paperIdsOf(row);
  const saved = savedAnswersOf(row);
  const sectionAScore = gradeSectionA(ACCA_EXAM_SECTION_A, paperIds, saved.answersA ?? {});
  const sectionBScore = gradeSectionB(saved.answersB ?? {});
  const totalScore = sectionAScore + sectionBScore;
  return prisma.examAttempt.update({
    where: { id: row.id },
    data: {
      status: 'EXPIRED',
      sectionAScore,
      sectionBScore,
      totalScore,
      passed: totalScore / EXAM_MAX_SCORE >= EXAM_PASS_MARK,
      answersJson: JSON.stringify(saved),
      savedAnswers: saved
    }
  });
}

/**
 * Close out whatever open attempt is left before opening a new paper, and
 * hand back the result if one just timed out — the student is owed the
 * mark for the attempt they abandoned to the clock.
 */
export async function closeOpenAttempt(
  userId: string,
  now: Date
): Promise<{ expiredAttempt: { id: string; totalScore: number; maxScore: number } | null }> {
  const open = await findOpenAttempt(userId);
  if (!open) return { expiredAttempt: null };
  if (!isExpired(clockOf(open), now)) return { expiredAttempt: null };
  const closed = await finalizeExpired(open);
  return {
    expiredAttempt: { id: closed.id, totalScore: closed.totalScore, maxScore: closed.maxScore }
  };
}

/** Create the attempt row for a new paper. */
export async function createAttempt(userId: string, now: Date): Promise<ExamAttempt> {
  const seen = await seenPaperIds(userId);
  const clock = openSession(now);
  return prisma.examAttempt.create({
    data: {
      userId,
      status: OPEN_STATUS,
      startAt: clock.startAt,
      expiresAt: clock.expiresAt,
      paperIds: drawPaper(seen),
      savedAnswers: { answersA: {}, answersB: {} }
    }
  });
}
