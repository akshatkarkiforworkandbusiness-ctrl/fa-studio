import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import {
  clockOf,
  closeOpenAttempt,
  createAttempt,
  drawPaper,
  findOpenAttempt,
  sessionPayload
} from '@/lib/exam-attempt';
import { openSession, isExpired, remainingSeconds } from '@/lib/exam-session';
import { publicExamQuestions } from '@/lib/exam-bank';

export const dynamic = 'force-dynamic';

/**
 * Hand out a paper (F-12).
 *
 * A live attempt resumes instead of restarting: Begin pressed twice must
 * not burn two papers or reset the clock. Only when nothing is open does
 * a new attempt get created — with a fresh clock and a fresh draw that
 * prefers questions this student has not been served.
 *
 * A guest gets a real server-computed clock and a real drawn paper but no
 * row: the guest sandbox has no history to resume into, which is the same
 * bargain every other guest feature makes.
 */
export async function POST() {
  const now = new Date();
  const user = await getCurrentUser();

  if (!user) {
    const clock = openSession(now);
    return NextResponse.json({
      signedIn: false,
      expiredAttempt: null,
      session: {
        attemptId: null,
        startAt: clock.startAt.toISOString(),
        expiresAt: clock.expiresAt.toISOString(),
        remainingSeconds: remainingSeconds(clock, now),
        paper: publicExamQuestions(drawPaper(new Set())),
        savedAnswers: { answersA: {}, answersB: {} }
      }
    });
  }

  const open = await findOpenAttempt(user.id);
  if (open && !isExpired(clockOf(open), now)) {
    return NextResponse.json({ signedIn: true, expiredAttempt: null, session: sessionPayload(open, now) });
  }

  const { expiredAttempt } = await closeOpenAttempt(user.id, now);
  const row = await createAttempt(user.id, now);
  return NextResponse.json({ signedIn: true, expiredAttempt, session: sessionPayload(row, now) });
}
