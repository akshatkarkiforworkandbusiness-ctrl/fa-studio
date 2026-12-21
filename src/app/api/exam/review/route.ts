import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { buildReviewQueue } from '@/lib/learning-loop';

/**
 * The re-test queue: every Section A question whose most recent answer was
 * wrong, most-missed first.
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

  const attempts = await prisma.examAttempt.findMany({
    where: { userId: user.id },
    // Newest first: `take` keeps the most recent, and `buildReviewQueue`
    // sorts ascending itself so "latest answer" is computed correctly.
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { answersJson: true, createdAt: true }
  });

  return NextResponse.json({ signedIn: true, queue: buildReviewQueue(attempts) });
}
