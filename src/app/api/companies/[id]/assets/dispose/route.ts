import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ACCT } from '@/lib/account-codes';
import { validateJournalBalance } from '@/lib/accounting-engine';
import { buildDisposalJournal } from '@/lib/period-end';
import {
  assertYearOpen,
  guard,
  loadCompanyLedger,
  loadOwnedCompany,
  RuleError,
  round2,
  toNum
} from '@/lib/company-rules';
import { serialize } from '@/lib/serialize';

const DisposeSchema = z.object({
  assetId: z.string().min(1),
  date: z.string().min(8).max(20),
  proceeds: z.number().min(0).max(1_000_000_000)
});

/**
 * Derecognise an asset on disposal (IAS 16.67–71).
 *
 * The journal clears the asset's cost and accumulated depreciation against
 * the cash received, and recognises the difference between proceeds and
 * carrying amount as a gain or loss. Both the journal and the register update
 * land in one transaction: an asset that has left the books in the ledger but
 * still carries a carrying amount in the register is exactly the kind of
 * drift this project exists to avoid.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');

    const body = await req.json();
    const parsed = DisposeSchema.safeParse(body);
    if (!parsed.success) throw new RuleError(400, 'Invalid disposal request.');

    await assertYearOpen(company);

    const asset = await prisma.fixedAsset.findFirst({
      where: { id: parsed.data.assetId, companyId: company.id }
    });
    if (!asset) throw new RuleError(404, 'Fixed asset not found.');
    if (asset.disposalDate) {
      throw new RuleError(
        409,
        `${asset.assetTag} was already disposed of on ${asset.disposalDate}.`
      );
    }

    const { ledger } = await loadCompanyLedger(company.id);
    const assetCost = toNum(asset.cost);
    const assetAccum = toNum(asset.accumulatedDep);
    const ledgerCost = ledger[asset.costAccount]?.balance ?? 0;
    const ledgerAccum = ledger[asset.accumAccount]?.balance ?? 0;

    // The register and the ledger must agree before either is changed. If the
    // cost account also carries another asset, clearing it here would write
    // that asset off too — so refuse rather than guess at a split.
    if (Math.abs(ledgerCost - assetCost) > 0.005 || Math.abs(ledgerAccum - assetAccum) > 0.005) {
      throw new RuleError(
        409,
        `${asset.assetTag} does not agree with account ${asset.costAccount}/` +
          `${asset.accumAccount} (register ${assetCost}/${assetAccum}, ledger ` +
          `${ledgerCost}/${ledgerAccum}). Clear the difference before disposing.`
      );
    }

    const disposal = buildDisposalJournal({
      cost: assetCost,
      accumulatedDep: assetAccum,
      proceeds: parsed.data.proceeds,
      costAccount: asset.costAccount,
      accumAccount: asset.accumAccount,
      gainLossAccount: ACCT.DISPOSAL_GAIN_LOSS,
      cashAccount: ACCT.CASH
    });

    const check = validateJournalBalance(disposal.lines);
    if (!check.valid) throw new RuleError(400, check.error ?? 'Disposal does not balance.');

    const { journal, updated } = await prisma.$transaction(async tx => {
      const j = await tx.journalEntry.create({
        data: {
          companyId: company.id,
          reference: `DISP-${asset.assetTag}`.slice(0, 40),
          date: parsed.data.date,
          description:
            `Disposal of ${asset.name} — proceeds ${parsed.data.proceeds.toFixed(2)}, ` +
            (disposal.gainOrLoss >= 0 ? 'gain' : 'loss') + ` ${Math.abs(disposal.gainOrLoss).toFixed(2)}`,
          sourceType: 'DISPOSAL',
          lines: { create: disposal.lines }
        },
        include: { lines: true }
      });

      const a = await tx.fixedAsset.update({
        where: { id: asset.id },
        data: {
          disposalDate: parsed.data.date,
          disposalProceeds: round2(parsed.data.proceeds),
          // The disposal journal has cleared both accounts, so the register
          // must show nil too — otherwise the register and the ledger report
          // different carrying amounts for the same asset.
          cost: 0,
          accumulatedDep: 0
        }
      });

      return { journal: j, updated: a };
    });

    return {
      asset: updated,
      journal,
      gainOrLoss: disposal.gainOrLoss,
      netBookValue: disposal.netBookValue
    };
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value));
}
