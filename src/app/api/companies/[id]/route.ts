import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { serialize } from '@/lib/serialize';
import { resolveStatementReview } from '@/lib/company-rules';

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const company = await prisma.companyScenario.findFirst({
    where: { id, userId: user.id },
    include: {
      accounts: { orderBy: { code: 'asc' } },
      journals: { include: { lines: true }, orderBy: { createdAt: 'desc' } },
      invoices: { orderBy: { createdAt: 'desc' } },
      bankTransactions: { orderBy: { date: 'desc' } },
      fixedAssets: { orderBy: { assetTag: 'asc' } },
      purchaseOrders: {
        orderBy: { createdAt: 'desc' },
        include: { lines: { orderBy: { position: 'asc' } } }
      },
      employees: { orderBy: { position: 'asc' } },
      payrollRuns: {
        orderBy: { createdAt: 'desc' },
        include: { lines: { orderBy: { position: 'asc' } } }
      },
      movements: { orderBy: { position: 'asc' } },
      statementReview: true
    }
  });
  if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404 });
  // The sign-off is resolved against the current statements: it describes
  // the pack it was made against, and the pack moves when the ledger does.
  const review = await resolveStatementReview(id, company.statementReview);
  return NextResponse.json(serialize({ company: { ...company, statementReview: review } }));
}
