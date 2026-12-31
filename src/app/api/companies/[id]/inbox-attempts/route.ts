import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { WorkItemAttempt } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

const AttemptSchema = z.object({
  action: z.literal('attempt'),
  itemId: z.string().min(1).max(64),
  queueSeed: z.number().int(),
  /** The practice topic behind the document — the way in to a syllabus area. */
  topic: z.string().min(1).max(64),
  picked: z.string().min(1).max(200),
  classificationCorrect: z.boolean(),
  /** The EventGrade as graded at Check time — status, marks, feedback. */
  grade: z.record(z.unknown()),
  /** The lines they submitted — the response itself, not just its verdict. */
  lines: z.array(
    z.object({
      accountCode: z.string().min(1).max(16),
      debit: z.number().min(0),
      credit: z.number().min(0)
    })
  ),
  passed: z.boolean()
});

const PostedSchema = z.object({
  action: z.literal('posted'),
  itemId: z.string().min(1).max(64),
  reference: z.string().min(1).max(64)
});

const RequestSchema = z.discriminatedUnion('action', [AttemptSchema, PostedSchema]);

/**
 * Work Inbox attempt history (F-15).
 *
 * The queue, the classifications and the feedback used to live in
 * component state — a reload, or pressing "New queue", erased which
 * documents were misclassified and how many tries they took. Every Check
 * now appends a row (attemptNo 1, 2, … per document), and posting links
 * the row to the entry in the books. Rows are only ever appended: a new
 * queue adds different item ids, it never rewrites this history.
 *
 * The correctness the browser computed is recorded as it was shown —
 * the inbox, like the Journal Lab, grades in the browser; the server's
 * job here is the durable record, not a second marking key.
 */
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  // A guest gets an empty history rather than a 401: the inbox works
  // without an account, it just cannot remember.
  if (!user) return NextResponse.json({ signedIn: false, attempts: [] });

  const { id } = await context.params;
  const company = await prisma.companyScenario.findFirst({
    where: { id, userId: user.id },
    select: { id: true }
  });
  if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404 });

  const attempts = await prisma.workItemAttempt.findMany({
    where: { userId: user.id, companyId: id },
    // attemptNo is the per-document sequence: it orders each document's
    // own rows correctly even when two were written in the same
    // millisecond, which is exactly what "latest attempt" depends on.
    orderBy: { attemptNo: 'asc' }
  });
  // Dates serialise to ISO strings; this record carries no money, so
  // nothing here needs the Decimal pass.
  return NextResponse.json({ signedIn: true, attempts });
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Sign in to keep attempt history.' }, { status: 401 });
  const { id } = await context.params;

  const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Malformed attempt record.' }, { status: 400 });
  }
  const data = parsed.data;

  const company = await prisma.companyScenario.findFirst({
    where: { id, userId: user.id },
    select: { id: true }
  });
  if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404 });

  if (data.action === 'posted') {
    // The posted row is the newest one: posting is only reachable after a
    // passing check, and a passing check is always the latest attempt.
    const latest = await prisma.workItemAttempt.findFirst({
      where: { userId: user.id, companyId: id, itemId: data.itemId },
      orderBy: { attemptNo: 'desc' }
    });
    if (!latest) {
      return NextResponse.json({ error: 'Nothing has been checked on this document yet.' }, { status: 409 });
    }
    const attempt = await prisma.workItemAttempt.update({
      where: { id: latest.id },
      data: { postedReference: data.reference }
    });
    return NextResponse.json({ attempt }, { status: 201 });
  }

  // attemptNo runs per document — 1 is the first try — so first and
  // final stay separate rows instead of one overwritten one. The unique
  // index is the race guard: a double-press of Check retries against the
  // new count rather than writing the same number twice.
  let attempt: WorkItemAttempt | null = null;
  for (let i = 0; i < 3; i++) {
    try {
      const count = await prisma.workItemAttempt.count({
        where: { userId: user.id, companyId: id, itemId: data.itemId }
      });
      attempt = await prisma.workItemAttempt.create({
        data: {
          userId: user.id,
          companyId: id,
          queueSeed: data.queueSeed,
          itemId: data.itemId,
          attemptNo: count + 1,
          topic: data.topic,
          picked: data.picked,
          classificationCorrect: data.classificationCorrect,
          gradeJson: JSON.stringify(data.grade),
          linesJson: JSON.stringify(data.lines),
          passed: data.passed
        }
      });
      break;
    } catch (err) {
      if (i === 2) throw err;
    }
  }
  if (!attempt) return NextResponse.json({ error: 'Could not record the attempt.' }, { status: 500 });
  return NextResponse.json({ attempt }, { status: 201 });
}
