import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { serialize } from '@/lib/serialize';
import { resolveStatementReview } from '@/lib/company-rules';
import { applyChartStructure } from '@/lib/scenarios';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const companies = await prisma.companyScenario.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'asc' },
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
  // A sign-off only holds while the pack it describes is unchanged, so the
  // stored record is resolved against the current statements on its way
  // out rather than shipped as a stale certificate.
  const resolved = await Promise.all(
    companies.map(async c => ({
      ...c,
      // The chart's structure — statement roles and contra relationships —
      // is overlaid from the scenario (F-14): the browser computes the
      // statements from these rows and must never have to infer them from
      // code arithmetic or account names.
      accounts: applyChartStructure(c.slug, c.accounts),
      statementReview: await resolveStatementReview(c.id, c.statementReview)
    }))
  );
  return NextResponse.json(serialize({ companies: resolved }));
}
