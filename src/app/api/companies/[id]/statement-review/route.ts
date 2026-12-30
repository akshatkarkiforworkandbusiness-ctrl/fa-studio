import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { RuleError, guard, loadCompanyLedger } from '@/lib/company-rules';
import {
  computeCashFlowStatement,
  computeFinancialStatements,
  computeGeneralLedger
} from '@/lib/accounting-engine';
import { statementsFingerprint, validateSignOff } from '@/lib/statement-review';

const EvidenceSchema = z.object({
  checks: z.object({
    equation: z.boolean(),
    captions: z.boolean(),
    completeness: z.boolean()
  }),
  ratioAnswer: z.string().min(1).max(64),
  riskNote: z.string().max(2000)
});

const RequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('view') }),
  z.object({ action: z.literal('draft'), evidence: EvidenceSchema }),
  z.object({ action: z.literal('sign-off'), evidence: EvidenceSchema })
]);

/**
 * The statements sign-off: opened, drafted or signed — three states only
 * the student moves between, and never by navigation. Signing off records
 * the evidence they submitted and fingerprints the pack as it stood, so a
 * later posting reopens the review instead of leaving a certificate
 * attached to numbers that have moved.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const body = await req.json().catch(() => null);
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid statement review request.' }, { status: 400 });
  }
  const data = parsed.data;

  // Evidence problems are the student's to fix, returned as a list rather
  // than one collapsed message: each line says what to do next.
  if (data.action === 'sign-off') {
    const errors = validateSignOff(data.evidence);
    if (errors.length) return NextResponse.json({ error: errors[0], errors }, { status: 400 });
  }

  const result = await guard(async () => {
    const company = await prisma.companyScenario.findFirst({
      where: { id, userId: user.id },
      select: { id: true }
    });
    if (!company) throw new RuleError(404, 'Company not found');

    const existing = await prisma.statementReview.findUnique({ where: { companyId: id } });

    switch (data.action) {
      case 'view': {
        // Opening the pack is recorded as opened, never as reviewed — and
        // looking again never downgrades a sign-off that still holds.
        if (existing) return existing;
        return prisma.statementReview.create({ data: { companyId: id, status: 'VIEWED' } });
      }
      case 'draft': {
        const fields = {
          status: 'DRAFTED',
          checks: data.evidence.checks,
          ratioAnswer: data.evidence.ratioAnswer,
          riskNote: data.evidence.riskNote,
          fingerprint: null,
          signedOffAt: null,
          reviewer: null
        };
        return prisma.statementReview.upsert({
          where: { companyId: id },
          create: { companyId: id, ...fields },
          update: fields
        });
      }
      case 'sign-off': {
        // The fingerprint is taken here, from the stored ledger, not from
        // a figure the browser sends: a sign-off has to describe the
        // numbers that are actually in the database.
        const { accountDefs, records } = await loadCompanyLedger(id);
        const reporting = computeGeneralLedger(accountDefs, records, { excludeClosing: true });
        const statements = computeFinancialStatements(reporting);
        const cashFlow = computeCashFlowStatement(reporting, records, statements);

        const fields = {
          status: 'SIGNED_OFF',
          checks: data.evidence.checks,
          ratioAnswer: data.evidence.ratioAnswer,
          riskNote: data.evidence.riskNote,
          fingerprint: statementsFingerprint(statements, cashFlow),
          signedOffAt: new Date(),
          reviewer: user.name || user.email
        };
        return prisma.statementReview.upsert({
          where: { companyId: id },
          create: { companyId: id, ...fields },
          update: fields
        });
      }
    }
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  // Dates in the row serialise to ISO strings; there is no money on this
  // record, so nothing here needs the Decimal pass.
  return NextResponse.json(result.value, { status: 201 });
}
