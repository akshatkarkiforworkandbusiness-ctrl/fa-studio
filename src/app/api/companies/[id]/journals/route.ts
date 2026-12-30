import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { validateJournalBalance } from '@/lib/accounting-engine';
import {
  accountCodeSet,
  assertAccountCodes,
  assertControlAccounts,
  assertYearOpen,
  guard,
  loadOwnedCompany,
  RuleError
} from '@/lib/company-rules';
import { serialize } from '@/lib/serialize';

const JournalSchema = z.object({
  reference: z.string().min(1).max(40),
  date: z.string().min(8).max(20),
  description: z.string().min(1).max(240),
  sourceType: z.string().optional().default('MANUAL'),
  lines: z.array(z.object({
    accountCode: z.string().min(1),
    debit: z.number().min(0),
    credit: z.number().min(0)
  })).min(2)
});

// A journal is labelled by the workflow that created it: an invoice by the
// invoice route, a settlement by the bank feed, tangible depreciation by the
// asset register. None of those labels can be set from here — this route is
// where a person types an entry.
//
// What a client MAY claim is this narrow set, and each claim is bound to the
// reference the domain view that produces it chooses. Without that binding
// the field is only a claim: an ordinary journal labelled DEPRECIATION or
// INVOICE would satisfy a mission that requires a real depreciation or
// invoice workflow, and mission progress is the certificate.
const CLIENT_SOURCE_TYPES: Record<string, RegExp | null> = {
  // A typed entry carries no provenance to check.
  MANUAL: null,
  // RevenueContractView releases a slice as `REV-<contract>-P<period>`.
  REVENUE: /^REV-/,
  // The three IntangibleAssetsView postings, by the reference it hardcodes.
  CAPITALISATION: /^IAS38-CAP$/,
  EXPENSE: /^IAS38-EXP$/,
  // Amortisation of an intangible is posted from the register as IAS38-AMORT.
  // Tangible depreciation never comes through here at all: the asset route
  // posts it, with the reference that route strikes.
  DEPRECIATION: /^IAS38-AMORT$/
};

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');

    const body = await req.json();
    const parsed = JournalSchema.safeParse(body);
    if (!parsed.success) throw new RuleError(400, 'Invalid journal payload.');

    // The claim has to match the reference the workflow that produces it
    // strikes. A DEPRECIATION entry that does not say IAS38-AMORT is not
    // amortisation — it is a label, and labels are what complete missions.
    const claimed = parsed.data.sourceType;
    const bound = CLIENT_SOURCE_TYPES[claimed];
    if (bound === undefined || (bound !== null && !bound.test(parsed.data.reference))) {
      throw new RuleError(
        400,
        `A journal posted here cannot claim source type ${claimed}. ` +
          'System entries are posted by the workflow that created them.'
      );
    }

    // A closed year accepts no further postings — otherwise the closing entry
    // would be undone by whatever was posted after it.
    await assertYearOpen(company);

    const check = validateJournalBalance(parsed.data.lines);
    if (!check.valid) throw new RuleError(400, check.error ?? 'Journal does not balance.');

    // Every referenced account must exist in THIS company's chart of accounts.
    // Without this, computeGeneralLedger silently drops the unknown line and
    // the trial balance ends up out of balance with no error raised.
    const available = accountCodeSet(company.accounts);
    assertAccountCodes(parsed.data.lines.map(l => l.accountCode), available);

    // The source account codes that automatic postings rely on must exist too,
    // otherwise a later invoice/bank/depreciation posting would half-succeed.
    if (parsed.data.sourceType !== 'MANUAL') assertControlAccounts(available);

    return prisma.journalEntry.create({
      data: {
        companyId: company.id,
        reference: parsed.data.reference,
        date: parsed.data.date,
        description: parsed.data.description,
        sourceType: parsed.data.sourceType,
        lines: { create: parsed.data.lines }
      },
      include: { lines: true }
    });
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize({ journal: result.value }), { status: 201 });
}
