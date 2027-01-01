import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ACCA_EXAM_SECTION_A, EXAM_MAX_SCORE, EXAM_PASS_MARK, gradeSectionB, solutionsFor } from '@/lib/exam-bank';
import { gradeSectionA, submissionAnswers } from '@/lib/exam-session';
import { clockOf, findOpenAttempt, paperIdsOf, savedAnswersOf } from '@/lib/exam-attempt';
import { clientIp, rateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { diagnoseSectionA } from '@/lib/learning-loop';

const ExamSchema = z.object({
  answersA: z.record(z.number().int().min(0).max(10)),
  answersB: z.record(z.union([z.number(), z.string()])),
  /**
   * The paper the browser was shown. Used only for a guest, who has no
   * attempt row to store it on. A signed-in attempt is graded against the
   * paper the server handed out — whatever this field claims.
   */
  paperIds: z.array(z.string().min(1).max(32)).max(128).optional()
});

// 20 submissions per hour per IP — allows a retake, blocks answer farming.
const SUBMIT_LIMIT = 20;
const SUBMIT_WINDOW_MS = 60 * 60 * 1000;

/**
 * Hand the paper in (F-12).
 *
 * Signed in, this closes the attempt the server opened: past the deadline
 * the request's answers are ignored and the server grades what *it*
 * holds, because `/answer` stopped accepting writes at `expiresAt` — so
 * the graded set is the paper exactly as it stood when time was called.
 * Before the deadline the submitted answers are graded and frozen as the
 * attempt's record.
 *
 * Grading, solutions and diagnosis are all bounded by the handed-out
 * paper: questions this student never saw are outside the attempt, not
 * unanswered failures.
 */
export async function POST(req: Request) {
  const body = await req.json();
  const parsed = ExamSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid exam submission.' }, { status: 400 });

  // The address quota runs first, before the session lookup it protects:
  // a flood of submissions should cost the attacker a bucket, not the
  // database a query. The per-student quota follows (F-17), so one
  // account cannot farm answers across many addresses either.
  const ipLimited = await rateLimit(`exam:ip:${clientIp(req)}`, SUBMIT_LIMIT, SUBMIT_WINDOW_MS);
  if (!ipLimited.ok) return rateLimitResponse(ipLimited.retryAfterSec);

  const now = new Date();
  const user = await getCurrentUser();
  if (user) {
    const userLimited = await rateLimit(`exam:user:${user.id}`, SUBMIT_LIMIT, SUBMIT_WINDOW_MS);
    if (!userLimited.ok) return rateLimitResponse(userLimited.retryAfterSec);
  }

  let openAttemptId: string | null = null;
  let sectionAIds: string[];
  let answersToGrade: { answersA: Record<string, number>; answersB: Record<string, number | string> };
  let expired = false;

  if (user) {
    const open = await findOpenAttempt(user.id);
    if (!open) {
      return NextResponse.json({ error: 'No attempt in progress. Begin a paper first.' }, { status: 400 });
    }
    openAttemptId = open.id;
    const handed = paperIdsOf(open);
    sectionAIds = handed.length ? handed : ACCA_EXAM_SECTION_A.map(q => q.id);
    // Past the deadline the server's own copy of the answers is graded —
    // see `submissionAnswers` for why that copy is the right one.
    const held = savedAnswersOf(open);
    const decided = submissionAnswers(
      clockOf(open),
      { answersA: held.answersA ?? {}, answersB: held.answersB ?? {} },
      parsed.data,
      now
    );
    expired = decided.expired;
    answersToGrade = decided.answers;
  } else {
    // Guest: no row exists, so the paper comes with the request. A guest
    // has no history, no queue and nothing to farm.
    sectionAIds = parsed.data.paperIds?.length
      ? parsed.data.paperIds
      : ACCA_EXAM_SECTION_A.map(q => q.id);
    answersToGrade = parsed.data;
  }

  const sectionAScore = gradeSectionA(ACCA_EXAM_SECTION_A, sectionAIds, answersToGrade.answersA);
  const sectionBScore = gradeSectionB(answersToGrade.answersB);
  const totalScore = sectionAScore + sectionBScore;
  const maxScore = EXAM_MAX_SCORE;
  const passed = totalScore / maxScore >= EXAM_PASS_MARK;

  let attempt = null;
  if (user && openAttemptId) {
    attempt = await prisma.examAttempt.update({
      where: { id: openAttemptId },
      data: {
        status: expired ? 'EXPIRED' : 'SUBMITTED',
        sectionAScore,
        sectionBScore,
        totalScore,
        maxScore,
        passed,
        answersJson: JSON.stringify(answersToGrade),
        savedAnswers: answersToGrade
      }
    });
  }

  // Return the worked solutions only now that grading is done — and only
  // for the paper actually sat, so a retake cannot read ahead in the bank.
  const solutions = solutionsFor(sectionAIds);

  // The score says how much; this says where. Aggregates only — no answer,
  // no working, nothing the worked solutions above do not already show.
  const diagnosis = diagnoseSectionA(answersToGrade.answersA, sectionAIds);

  return NextResponse.json({ sectionAScore, sectionBScore, totalScore, maxScore, passed, expired, attempt, solutions, diagnosis });
}
