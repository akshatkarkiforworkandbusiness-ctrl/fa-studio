import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import {
  accountCodeSet,
  assertAccountCodes,
  assertControlAccounts,
  guard,
  loadOwnedCompany,
  RuleError,
  toNum
} from '@/lib/company-rules';
import { serialize } from '@/lib/serialize';
import { MULTI_COMPANY_SCENARIOS } from '@/lib/scenarios';
import { DISPOSITIONS, evaluateBatch, externalReferences, postableDocuments } from '@/lib/document-review';
import type { BatchInput, Disposition, ReviewDocument } from '@/lib/document-review';

const DecideSchema = z.object({
  action: z.literal('decide'),
  docId: z.string().min(1).max(60),
  disposition: z.enum(['POST', 'DEFER', 'RETURN', 'REJECT']).nullable()
});

const SubmitSchema = z.object({
  action: z.literal('submit')
});

/**
 * A batch of supplier documents, decided item by item and released as one.
 *
 * Decisions are recorded as they are made and nothing is judged until the
 * whole batch is submitted, because per-document feedback would reduce
 * reading a date against a year end to trying four answers. A batch that
 * is wrong posts nothing at all — partly-processed documents are worse
 * than unprocessed ones, since nobody can tell which half is in the books.
 */
const RequestSchema = z.discriminatedUnion('action', [DecideSchema, SubmitSchema]);

type DocumentRequest = z.infer<typeof RequestSchema>;

type BatchRow = Prisma.ReviewDocumentGetPayload<Record<string, never>>;

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');
    return buildState(company, await ensureBatch(company));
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
    if (!parsed.success) throw new RuleError(400, 'Invalid document review request.');

    const batch = await ensureBatch(company);

    if (parsed.data.action === 'decide') {
      return decide(company, batch, parsed.data);
    }
    return submit(company, batch);
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value), { status: 201 });
}

/**
 * Provision on demand, as the supplier statement does.
 *
 * Companies seeded before this feature existed open on a real batch
 * instead of an empty screen, and reset clears it so the next visit
 * starts the batch again.
 */
async function ensureBatch(company: { id: string; slug: string }) {
  const existing = await prisma.reviewDocument.findMany({
    where: { companyId: company.id },
    orderBy: { position: 'asc' }
  });
  if (existing.length > 0) return existing;

  const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === company.slug);
  if (!seed) throw new RuleError(404, 'No document batch has been issued for this workspace.');
  if (seed.reviewDocuments.length === 0) return [];

  return prisma.reviewDocument.createMany({
    data: seed.reviewDocuments.map((d, i) => ({
      companyId: company.id,
      position: i,
      reference: d.reference,
      counterparty: d.counterparty,
      documentDate: d.documentDate,
      stockCode: d.stockCode,
      amount: d.amount,
      accountCode: d.accountCode,
      requiresApproval: d.requiresApproval ?? false,
      approved: d.approved ?? true
    }))
  }).then(() =>
    prisma.reviewDocument.findMany({
      where: { companyId: company.id },
      orderBy: { position: 'asc' }
    })
  );
}

function toDocument(row: BatchRow): ReviewDocument {
  return {
    id: row.id,
    position: row.position,
    reference: row.reference,
    counterparty: row.counterparty,
    documentDate: row.documentDate,
    stockCode: row.stockCode,
    amount: toNum(row.amount),
    accountCode: row.accountCode,
    requiresApproval: row.requiresApproval,
    approved: row.approved
  };
}

/**
 * References already in the purchase ledger.
 *
 * Excluded are the bills this batch itself created. A document that has
 * been processed carries its own reference into the ledger as its own
 * record, and counting that as a repeat would make every posted document
 * a duplicate of itself the moment it posts — so the batch would report
 * itself wrong immediately after clearing.
 */
async function recordedReferences(companyId: string, rows: BatchRow[]): Promise<string[]> {
  const bills = await prisma.invoiceOrBill.findMany({
    where: { companyId, type: 'BILL' },
    select: { number: true }
  });
  return externalReferences(
    bills.map(b => b.number),
    rows.map(r => ({ reference: r.reference, journalRef: r.journalRef }))
  );
}

async function evaluate(company: { id: string; fiscalYearEnd: string }, rows: BatchRow[]) {
  const input: BatchInput = {
    documents: rows.map(toDocument),
    choices: Object.fromEntries(rows.map(r => [r.id, r.disposition as Disposition | null])),
    fiscalYearEnd: company.fiscalYearEnd,
    recordedReferences: await recordedReferences(company.id, rows)
  };
  return { input, result: evaluateBatch(input) };
}

async function decide(
  company: { id: string; fiscalYearEnd: string },
  rows: BatchRow[],
  data: Extract<DocumentRequest, { action: 'decide' }>
) {
  const target = rows.find(r => r.id === data.docId);
  if (!target) throw new RuleError(404, 'That document is not in this batch.');
  if (target.postedAt) {
    throw new RuleError(
      409,
      'This batch has already been processed, so its decisions are fixed. Reset the workspace to work it again.'
    );
  }
  if (data.disposition !== null && !DISPOSITIONS.includes(data.disposition)) {
    throw new RuleError(400, 'Unknown disposition.');
  }

  await prisma.reviewDocument.update({
    where: { id: target.id },
    data: { disposition: data.disposition, decidedAt: data.disposition ? new Date() : null }
  });

  const refreshed = await prisma.reviewDocument.findMany({
    where: { companyId: company.id },
    orderBy: { position: 'asc' }
  });
  return buildState(company, refreshed);
}

/**
 * Release the batch.
 *
 * Nothing is posted until every document is decided and every decision is
 * right; then the documents marked for posting enter the ledger together,
 * so the sub-ledger and the control account move in step and the batch
 * cannot end up half-recorded.
 */
async function submit(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  rows: BatchRow[]
) {
  if (rows.some(r => r.postedAt)) {
    throw new RuleError(409, 'This batch has already been processed.');
  }

  const { result } = await evaluate(company, rows);

  // Wrong or incomplete: report the count by error type and post nothing.
  if (!result.cleared) return buildState(company, rows);

  const postable = postableDocuments(result);
  if (postable.length === 0) {
    await prisma.reviewDocument.updateMany({
      where: { companyId: company.id },
      data: { postedAt: new Date() }
    });
    return buildState(
      company,
      await prisma.reviewDocument.findMany({ where: { companyId: company.id }, orderBy: { position: 'asc' } })
    );
  }

  const available = accountCodeSet(company.accounts);
  assertControlAccounts(available);
  assertAccountCodes(postable.map(d => d.accountCode), available, 'ledger');

  const posted = await prisma.$transaction(async tx => {
    for (const doc of postable) {
      const journalRef = `DOC-${String(doc.position + 1).padStart(4, '0')}`;
      const due = new Date(`${doc.documentDate}T00:00:00Z`);
      due.setUTCDate(due.getUTCDate() + 30);

      // The bill and its journal are written together: a document that
      // reached the payables sub-ledger without a journal, or the other
      // way round, is the ghost the controls screen exists to catch.
      await tx.invoiceOrBill.create({
        data: {
          companyId: company.id,
          type: 'BILL',
          number: doc.reference,
          counterparty: doc.counterparty,
          issueDate: doc.documentDate,
          dueDate: due.toISOString().slice(0, 10),
          netAmount: doc.amount,
          taxRate: 0,
          taxAmount: 0,
          totalAmount: doc.amount,
          accountCode: doc.accountCode,
          status: 'OPEN'
        }
      });

      await tx.journalEntry.create({
        data: {
          companyId: company.id,
          reference: journalRef,
          date: doc.documentDate,
          description: `Supplier document processed — ${doc.reference} (${doc.counterparty})`,
          sourceType: 'DOCUMENT_REVIEW',
          lines: {
            create: [
              { accountCode: doc.accountCode, debit: doc.amount, credit: 0 },
              { accountCode: '2100', debit: 0, credit: doc.amount }
            ]
          }
        }
      });

      await tx.reviewDocument.update({
        where: { id: doc.id },
        data: { postedAt: new Date(), journalRef }
      });
    }

    // Deferred, returned and rejected documents are finished too — they
    // have been decided, they simply do not enter the books.
    await tx.reviewDocument.updateMany({
      where: { companyId: company.id, postedAt: null },
      data: { postedAt: new Date() }
    });

    return tx.reviewDocument.findMany({
      where: { companyId: company.id },
      orderBy: { position: 'asc' }
    });
  });

  return buildState(company, posted);
}

/**
 * What the client is allowed to see.
 *
 * The disposition each document requires is deliberately absent: it is
 * the answer. Counts and findings carry the same information a manager
 * would give — how many are wrong and what kind — without saying which
 * document is the one that slipped past.
 */
async function buildState(company: { id: string; fiscalYearEnd: string }, rows: BatchRow[]) {
  const { input, result } = await evaluate(company, rows);

  return {
    documents: rows.map(r => ({
      id: r.id,
      position: r.position,
      reference: r.reference,
      counterparty: r.counterparty,
      documentDate: r.documentDate,
      stockCode: r.stockCode,
      amount: toNum(r.amount),
      accountCode: r.accountCode,
      requiresApproval: r.requiresApproval,
      approved: r.approved,
      disposition: r.disposition as Disposition | null,
      journalRef: r.journalRef
    })),
    processed: rows.length > 0 && rows.every(r => r.postedAt !== null),
    result: {
      decided: result.decided,
      pending: result.pending,
      wrong: result.wrong,
      cleared: result.cleared,
      findings: result.findings
    },
    // Kept for the client's own working in a signed-out session, where
    // there is no server to ask. The same rule, evaluated here.
    fiscalYearEnd: input.fiscalYearEnd
  };
}
