import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { clockOf, closeOpenAttempt, findOpenAttempt, sessionPayload } from '@/lib/exam-attempt';
import { isExpired } from '@/lib/exam-session';

export const dynamic = 'force-dynamic';

/**
 * The resume endpoint: everything the browser needs to put an interrupted
 * attempt back on screen — the same paper, the same saved answers, and
 * the same remaining time, all measured by the server's clock (F-12).
 *
 * An attempt that expired while the student was away is closed here,
 * graded from what the server holds, and reported so the client can show
 * the mark instead of silently starting over.
 */
export async function GET() {
  const now = new Date();
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ signedIn: false, session: null, expiredAttempt: null });

  const open = await findOpenAttempt(user.id);
  if (!open) return NextResponse.json({ signedIn: true, session: null, expiredAttempt: null });

  if (isExpired(clockOf(open), now)) {
    const { expiredAttempt } = await closeOpenAttempt(user.id, now);
    return NextResponse.json({ signedIn: true, session: null, expiredAttempt });
  }

  return NextResponse.json({ signedIn: true, session: sessionPayload(open, now), expiredAttempt: null });
}
