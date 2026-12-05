import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { buildClosingJournal, isYearClosed } from '@/lib/period-end';
import { guard, loadCompanyLedger, loadOwnedCompany, RuleError } from '@/lib/company-rules';
import { serialize } from '@/lib/serialize';

/**
 * Post the year-end closing entry.
 *
 * One compound journal closes every nominal account into retained earnings,
 * after which the API refuses further postings for the year (see
 * `assertYearOpen`). The lock has no stored flag — it is derived from this
 * entry existing and not being reversed — so reversing it reopens the year.
 *
 * The closing entry is built from the ledger held in the database, never from
 * a figure sent by the browser: closing on client-supplied balances would let
 * a tampered request write an arbitrary amount into retained earnings.
 */
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');

    const { records, ledger } = await loadCompanyLedger(company.id);

    if (isYearClosed(records)) {
      throw new RuleError(409, `FY ${company.fiscalYearEnd.slice(0, 4)} has already been closed.`);
    }

    const draft = buildClosingJournal(ledger, company.fiscalYearEnd);
    if (!draft) {
      throw new RuleError(409, 'There are no income or expense balances to close.');
    }

    const journal = await prisma.journalEntry.create({
      data: {
        companyId: company.id,
        reference: draft.reference,
        date: draft.date,
        description: draft.description,
        sourceType: draft.sourceType,
        lines: { create: draft.lines }
      },
      include: { lines: true }
    });

    return { journal, fiscalYearEnd: company.fiscalYearEnd };
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value), { status: 201 });
}
