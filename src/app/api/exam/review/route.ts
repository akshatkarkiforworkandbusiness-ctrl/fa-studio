import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { buildReviewQueue, withWorkMistakes } from '@/lib/learning-loop';

/**
 * The re-test queue: every Section A question whose most recent answer was
 * wrong, most-missed first — plus every Work Inbox document still to finish
 * (F-15), so one list answers "what is outstanding" across the paper and
 * the inbox.
 *
 * Derived from `ExamAttempt` rather than a new table — `answersJson` already
 * records each attempt in full, and the most recent attempt at a question is
 * all the mastery model needs. No migration, and the queue shrinks on its own
 * as the student proves themselves.
 *
 * A guest has no attempt history, so they get an empty queue and `signedIn:
 * false`, which the exam tab renders as a prompt to sign in rather than as
 * "nothing to review".
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ signedIn: false, queue: buildReviewQueue([]) });

  const [attempts, workRows] = await Promise.all([
    prisma.examAttempt.findMany({
      where: { userId: user.id },
      // Newest first: `take` keeps the most recent, and `buildReviewQueue`
      // sorts ascending itself so "latest answer" is computed correctly.
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { answersJson: true, createdAt: true }
    }),
    prisma.workItemAttempt.findMany({
      where: { userId: user.id },
      // attemptNo desc, capped, then reversed: it sequences each
      // document's own rows even under equal timestamps, and the slice
      // summarizeWorkAttempts sees must still read oldest-first.
      orderBy: { attemptNo: 'desc' },
      take: 500,
      select: {
        companyId: true,
        itemId: true,
        topic: true,
        classificationCorrect: true,
        passed: true,
        postedReference: true,
        createdAt: true
      }
    })
  ]);

  const queue = withWorkMistakes(
    buildReviewQueue(attempts),
    workRows.reverse().map(r => ({
      companyId: r.companyId,
      itemId: r.itemId,
      topic: r.topic,
      classificationCorrect: r.classificationCorrect,
      passed: r.passed,
      posted: Boolean(r.postedReference),
      createdAt: r.createdAt
    }))
  );

  return NextResponse.json({ signedIn: true, queue });
}
