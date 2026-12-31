import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { MULTI_COMPANY_SCENARIOS } from '@/lib/scenarios';

export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const company = await prisma.companyScenario.findFirst({ where: { id, userId: user.id } });
  if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404 });

  const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === company.slug);
  if (!seed) return NextResponse.json({ error: 'Scenario template not found' }, { status: 404 });

  await prisma.$transaction([
    prisma.journalEntry.deleteMany({ where: { companyId: company.id } }),
    prisma.invoiceOrBill.deleteMany({ where: { companyId: company.id } }),
    prisma.bankTransaction.deleteMany({ where: { companyId: company.id } }),
    prisma.fixedAsset.deleteMany({ where: { companyId: company.id } }),
    // The subledgers that were added after this reset was written. Leaving
    // them behind meant a reset mid-exercise handed back purchase orders,
    // staff, payroll runs and a stock card whose journals had just been
    // deleted: every one of them referenced entries that no longer existed,
    // so the workspace was worse off than before the reset.
    prisma.purchaseOrder.deleteMany({ where: { companyId: company.id } }),
    prisma.employee.deleteMany({ where: { companyId: company.id } }),
    prisma.payrollRun.deleteMany({ where: { companyId: company.id } }),
    prisma.stockMovement.deleteMany({ where: { companyId: company.id } }),
    // Rebuilt on next visit rather than re-seeded here: the statement is
    // provisioned on demand, and clearing it is what makes a reset mean it.
    prisma.supplierStatement.deleteMany({ where: { companyId: company.id } }),
    // Same reasoning, same treatment: the batch provisions itself when the
    // review tab next opens, so clearing it restarts the exercise instead
    // of resuming a half-decided one.
    prisma.reviewDocument.deleteMany({ where: { companyId: company.id } }),
    // A sign-off describes the pack it was made against. Clearing the
    // journals takes that pack away, so the review returns to not-started
    // rather than carrying a certificate for numbers that no longer exist.
    prisma.statementReview.deleteMany({ where: { companyId: company.id } }),
    // The inbox's attempt history (F-15) records which entries documents
    // became — and the entries are being deleted right here. Keeping the
    // rows would hand back an inbox claiming postings the trial balance
    // no longer contains. The queue itself rebuilds from its seed, so the
    // exercise restarts rather than resuming a marked one.
    prisma.workItemAttempt.deleteMany({ where: { companyId: company.id } }),
    prisma.companyScenario.update({
      where: { id: company.id },
      data: {
        // An issue locks the cost formula, because restating issues already
        // in the ledger is what changing it would cost (IAS 8). With no
        // movements left to value there is nothing left to protect, so the
        // policy goes back to the scenario default as well.
        inventoryPolicy: 'FIFO',
        invoices: { create: seed.invoices },
        bankTransactions: { create: seed.bankTransactions },
        fixedAssets: { create: seed.fixedAssets },
        // The opening stock goes back with them: the account 1220 opening
        // debit survives a reset, so a card that came back empty would
        // restart the company $14,200 (or $64,000) out of step with its
        // own ledger.
        movements: { create: seed.movements }
      }
    })
  ]);

  return NextResponse.json({ ok: true });
}
