import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { clockOf, findOpenAttempt } from '@/lib/exam-attempt';
import { isExpired, remainingSeconds } from '@/lib/exam-session';

/**
 * Save answers while the attempt is live (F-12).
 *
 * This is the write window: once the server's clock passes `expiresAt`
 * the answers are refused with 409, so nothing typed after the deadline
 * can reach the row that gets graded. The response carries the server's
 * remaining time, which lets the client's countdown drift back onto the
 * real clock instead of away from it.
 *
 * An expired attempt is refused here but left open: the hand-in at zero
 * grades what the server already holds and marks it EXPIRED in the same
 * step, and closing it here would leave that hand-in with nothing to
 * close.
 */
const AnswersSchema = z.object({
  answersA: z.record(z.number().int().min(0).max(10)),
  answersB: z.record(z.union([z.number(), z.string()]))
});

export async function POST(req: Request) {
  const user = await getCurrentUser();
  // A guest has no attempt row to save into; their answers live in the
  // tab, exactly as the guest sandbox works everywhere else.
  if (!user) return NextResponse.json({ ok: true, remainingSeconds: null });

  const body = await req.json().catch(() => null);
  const parsed = AnswersSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid answers.' }, { status: 400 });

  const now = new Date();
  const open = await findOpenAttempt(user.id);
  if (!open) return NextResponse.json({ error: 'No attempt in progress.' }, { status: 409 });

  if (isExpired(clockOf(open), now)) {
    // Refused, not closed — see the note above: the auto-hand-in at zero
    // needs the attempt still open to grade and mark it.
    return NextResponse.json({ error: 'Time is up.', expired: true }, { status: 409 });
  }

  const saved = { answersA: parsed.data.answersA, answersB: parsed.data.answersB };
  await prisma.examAttempt.update({ where: { id: open.id }, data: { savedAnswers: saved } });

  return NextResponse.json({ ok: true, remainingSeconds: remainingSeconds(clockOf(open), now) });
}
