import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { guard, loadOwnedCompany, RuleError, toNum } from '@/lib/company-rules';
import { serialize } from '@/lib/serialize';
import { MULTI_COMPANY_SCENARIOS } from '@/lib/scenarios';
import { computeReconciliation } from '@/lib/supplier-reconciliation';
import type { ItemChoice, LedgerLine, ReconcilingCandidate, StatementLine } from '@/lib/supplier-reconciliation';

const ChooseSchema = z.object({
  action: z.literal('choose'),
  candidateId: z.string().min(1).max(60),
  // null clears a review, which is how a student backs out of a judgement
  // they have not committed to yet.
  choice: z.enum(['IGNORE', 'ADD', 'DEDUCT']).nullable()
});

/**
 * One supplier's month, reconciled against our own day book for them.
 *
 * A reconciliation posts nothing: it is a work paper that says what the
 * difference is and what explains it, and the corrections it identifies
 * are made through the ledger like any other entry. That keeps this route
 * read-and-annotate, which is what lets the student change their mind —
 * an answer locked in the moment it is given would stop being a judgement
 * and start being a test.
 */
const RequestSchema = z.discriminatedUnion('action', [ChooseSchema]);

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');
    return buildState(await ensureStatement(company));
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value));
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');

    const body = await req.json();
    const parsed = RequestSchema.safeParse(body);
    if (!parsed.success) throw new RuleError(400, 'Invalid reconciliation request.');

    const statement = await ensureStatement(company);
    const target = statement.candidates.find(c => c.id === parsed.data.candidateId);
    if (!target) throw new RuleError(404, 'That candidate is not on this statement.');

    const choice = parsed.data.choice;
    if (choice !== null && !CHOICES.has(choice)) throw new RuleError(400, 'Unknown review decision.');

    const updated = await prisma.supplierReconcilingItem.update({
      where: { id: target.id },
      data: { choice }
    });

    const next = { ...statement, candidates: statement.candidates.map(c => (c.id === target.id ? updated : c)) };
    const state = buildState(next);

    // The conclusion is recorded when the worksheet foots and withdrawn when
    // it stops, so `reconciledAt` always answers "is this reconciled, and
    // since when" rather than "was it ever".
    const reconciledAt = state.reconciliation.reconciled ? new Date() : null;
    await prisma.supplierStatement.update({
      where: { id: statement.id },
      data: { reconciledAt }
    });
    // Written back onto the payload: the state above was built before the
    // update, and a response claiming "not yet reconciled" the moment it
    // reconciles would be one read behind the database.
    state.statement.reconciledAt = reconciledAt;

    return state;
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value), { status: 201 });
}

const CHOICES = new Set<ItemChoice>(['IGNORE', 'ADD', 'DEDUCT']);

type StatementRow = Prisma.SupplierStatementGetPayload<{
  include: { lines: true; candidates: true };
}>;

/**
 * Provision on demand.
 *
 * Companies seeded before this feature existed would otherwise open on an
 * empty screen, so the statement is created the first time it is asked for
 * rather than only at sign-up. Reset clears it, and the next visit rebuilds
 * it from the same template.
 */
async function ensureStatement(company: { id: string; slug: string }): Promise<StatementRow> {
  const existing = await prisma.supplierStatement.findFirst({
    where: { companyId: company.id },
    include: { lines: true, candidates: { orderBy: { position: 'asc' } } }
  });
  if (existing) return existing as StatementRow;

  const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === company.slug);
  if (!seed) throw new RuleError(404, 'No supplier statement has been issued for this workspace.');
  const data = seed.supplierStatement;

  // Each list carries its own sequence: the supplier's printout and our day
  // book are separate records, and a shared counter would imply an ordering
  // between two documents that were never compared.
  const counters: Record<string, number> = { STATEMENT: 0, LEDGER: 0 };

  return (await prisma.supplierStatement.create({
    data: {
      companyId: company.id,
      supplier: data.supplier,
      reference: data.reference,
      statementDate: data.statementDate,
      lines: {
        create: data.lines.map(l => ({
          side: l.side,
          position: counters[l.side]++,
          date: l.date,
          reference: l.reference,
          debit: l.debit,
          credit: l.credit
        }))
      },
      candidates: {
        create: data.candidates.map((c, i) => ({
          position: i,
          date: c.date,
          reference: c.reference,
          description: c.description,
          amount: c.amount
        }))
      }
    },
    include: { lines: true, candidates: { orderBy: { position: 'asc' } } }
  })) as StatementRow;
}

/** The supplier's printout first, then ours — the order the comparison runs in. */
function bySideThenPosition(
  a: { side: string; position: number },
  b: { side: string; position: number }
): number {
  if (a.side !== b.side) return a.side === 'STATEMENT' ? -1 : 1;
  return a.position - b.position;
}

function buildState(statement: StatementRow) {
  const lines = [...statement.lines].sort(bySideThenPosition);

  const toStatementLine = (l: (typeof lines)[number]): StatementLine => ({
    id: l.id,
    date: l.date,
    reference: l.reference,
    debit: toNum(l.debit),
    credit: toNum(l.credit)
  });

  const statementLines = lines.filter(l => l.side === 'STATEMENT').map(toStatementLine);
  const ledgerLines: LedgerLine[] = lines
    .filter(l => l.side === 'LEDGER')
    .map(l => ({
      id: l.id,
      date: l.date,
      reference: l.reference,
      debit: toNum(l.debit),
      credit: toNum(l.credit)
    }));

  const candidates: ReconcilingCandidate[] = statement.candidates.map(c => ({
    id: c.id,
    date: c.date,
    reference: c.reference,
    description: c.description,
    amount: toNum(c.amount)
  }));

  const choices: Record<string, ItemChoice | null> = {};
  for (const c of statement.candidates) choices[c.id] = (c.choice as ItemChoice | null) ?? null;

  const reconciliation = computeReconciliation({ statementLines, ledgerLines, candidates, choices });

  return {
    statement: {
      id: statement.id,
      supplier: statement.supplier,
      reference: statement.reference,
      statementDate: statement.statementDate,
      reconciledAt: statement.reconciledAt
    },
    statementLines,
    ledgerLines,
    // The choice travels with the candidate so the screen can render a
    // settled review without a second lookup. Which list a candidate
    // belongs on does not: working that out is the exercise.
    candidates: statement.candidates.map(c => ({
      id: c.id,
      position: c.position,
      date: c.date,
      reference: c.reference,
      description: c.description,
      amount: toNum(c.amount),
      choice: (c.choice as ItemChoice | null) ?? null
    })),
    reconciliation
  };
}
