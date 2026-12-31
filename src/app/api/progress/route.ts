import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import {
  emptyRecord,
  fromStored,
  markRead,
  recordAttempt,
  standardsForTopic,
  type MasteryRecord
} from '@/lib/mastery';
import type { PracticeTopic } from '@/lib/practice-lab';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ progress: [], attempts: [] });
  const [progress, attempts] = await Promise.all([
    prisma.studyProgress.findMany({ where: { userId: user.id } }),
    prisma.examAttempt.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 10 })
  ]);
  return NextResponse.json({ progress, attempts });
}

const PRACTICE_TOPICS = [
  'ACCRUALS',
  'RECEIVABLES',
  'INVENTORY',
  'PROVISIONS',
  'NON_CURRENT_ASSETS',
  'REVENUE',
  'ERRORS',
  'MIXED'
] as const;

/**
 * Progress is written in two moves, and neither of them can claim a badge.
 *
 * `read` records that the card was opened and marked studied — it can only
 * ever reach Read, whatever the client sends. `attempt` reports one graded,
 * posted Journal Lab problem; the server decides which standards that topic
 * earns credit for and whether the evidence clears the threshold, so the
 * worst a modified request can do is record practice that did not happen,
 * never mastery. (The lab grades in the browser by design — the same trust
 * model as every other live-ledger action in the product — but the label
 * itself is derived here, from evidence the client cannot assemble by
 * clicking.)
 */
const RequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read'), topicCode: z.string().min(1).max(64) }),
  z.object({
    action: z.literal('attempt'),
    topic: z.enum(PRACTICE_TOPICS),
    problemId: z.string().min(1).max(64),
    correct: z.boolean()
  })
]);

async function loadRecord(userId: string, topicCode: string): Promise<MasteryRecord> {
  const row = await prisma.studyProgress.findUnique({
    where: { userId_topicCode: { userId, topicCode } }
  });
  return fromStored(row) ?? emptyRecord();
}

async function saveRecord(userId: string, topicCode: string, record: MasteryRecord) {
  const data = { status: record.status, solvedVariants: record.solvedVariants };
  return prisma.studyProgress.upsert({
    where: { userId_topicCode: { userId, topicCode } },
    create: { userId, topicCode, ...data },
    update: data
  });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => null);
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid payload.' }, { status: 400 });
  const data = parsed.data;

  if (data.action === 'read') {
    const record = markRead(await loadRecord(user.id, data.topicCode));
    const item = await saveRecord(user.id, data.topicCode, record);
    return NextResponse.json({ progress: [item] });
  }

  // One posting, every standard it earns credit for — a MIXED problem
  // touches several standards at once and each keeps its own evidence.
  const codes = standardsForTopic(data.topic as PracticeTopic);
  const items = await Promise.all(
    codes.map(async code => {
      const record = recordAttempt(await loadRecord(user.id, code), {
        topic: data.topic as PracticeTopic,
        problemId: data.problemId,
        correct: data.correct
      });
      return saveRecord(user.id, code, record);
    })
  );
  return NextResponse.json({ progress: items });
}
