import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ACCT } from '@/lib/account-codes';
import { validateJournalBalance } from '@/lib/accounting-engine';
import { buildRevaluationJournal } from '@/lib/period-end';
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

const RevalueSchema = z.object({
  assetId: z.string().min(1),
  date: z.string().min(8).max(20),
  fairValue: z.number().min(0).max(1_000_000_000)
});

/**
 * Restate an asset to fair value using the elimination method (IAS 16.35(b)).
 *
 * Accumulated depreciation is eliminated against cost and the net book value
 * is then adjusted to fair value. An increase goes to other comprehensive
 * income as revaluation surplus; a decrease is charged to profit or loss,
 * because the surplus may not be reduced below nil.
 *
 * The register is restated to the same amounts as the ledger, so net book
 * value is identical in both after the entry lands.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');

    const body = await req.json();
    const parsed = RevalueSchema.safeParse(body);
    if (!parsed.success) throw new RuleError(400, 'Invalid revaluation request.');

    await assertYearOpen(company);

    const asset = await prisma.fixedAsset.findFirst({
      where: { id: parsed.data.assetId, companyId: company.id }
    });
    if (!asset) throw new RuleError(404, 'Fixed asset not found.');
    if (asset.disposalDate) {
      throw new RuleError(409, `${asset.assetTag} has been disposed of and cannot be revalued.`);
    }

    const { ledger } = await loadCompanyLedger(company.id);
    const assetCost = toNum(asset.cost);
    const assetAccum = toNum(asset.accumulatedDep);
    const ledgerCost = ledger[asset.costAccount]?.balance ?? 0;
    const ledgerAccum = ledger[asset.accumAccount]?.balance ?? 0;

    if (Math.abs(ledgerCost - assetCost) > 0.005 || Math.abs(ledgerAccum - assetAccum) > 0.005) {
      throw new RuleError(
        409,
        `${asset.assetTag} does not agree with account ${asset.costAccount}/` +
          `${asset.accumAccount} (register ${assetCost}/${assetAccum}, ledger ` +
          `${ledgerCost}/${ledgerAccum}). Clear the difference before revaluing.`
      );
    }

    const revaluation = buildRevaluationJournal({
      cost: assetCost,
      accumulatedDep: assetAccum,
      fairValue: parsed.data.fairValue,
      costAccount: asset.costAccount,
      accumAccount: asset.accumAccount,
      surplusAccount: ACCT.REVALUATION_SURPLUS,
      lossAccount: ACCT.DISPOSAL_GAIN_LOSS
    });

    if (revaluation.lines.length < 2) {
      throw new RuleError(409, 'Net book value already equals fair value — nothing to revalue.');
    }

    const check = validateJournalBalance(revaluation.lines);
    if (!check.valid) throw new RuleError(400, check.error ?? 'Revaluation does not balance.');

    const { journal, updated } = await prisma.$transaction(async tx => {
      const j = await tx.journalEntry.create({
        data: {
          companyId: company.id,
          reference: `REVAL-${asset.assetTag}`.slice(0, 40),
          date: parsed.data.date,
          description:
            `Revaluation of ${asset.name} from carrying amount ` +
            `${revaluation.previousCarryingAmount.toFixed(2)} to fair value ` +
            `${round2(parsed.data.fairValue).toFixed(2)}`,
          sourceType: 'REVALUATION',
          lines: { create: revaluation.lines }
        },
        include: { lines: true }
      });

      // The elimination method restates cost and clears accumulated
      // depreciation, so the register's carrying amount follows the ledger.
      const a = await tx.fixedAsset.update({
        where: { id: asset.id },
        data: { cost: round2(parsed.data.fairValue), accumulatedDep: 0 }
      });

      return { journal: j, updated: a };
    });

    return {
      asset: updated,
      journal,
      direction: revaluation.direction,
      previousCarryingAmount: revaluation.previousCarryingAmount,
      revaluationAmount: revaluation.revaluationAmount
    };
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value));
}
