import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { serialize } from '@/lib/serialize';
import { resolveStatementReview } from '@/lib/company-rules';
import { applyChartStructure } from '@/lib/scenarios';

/**
 * The company payload.
 *
 * `?view=core` is what the browser loads (F-16): the ledger the client
 * computes statements from, the workspace metadata, and server-computed
 * dashboard counts — but no subledger rows. Those arrive one screen at a
 * time from `/api/companies/[id]/modules`, so a page never ships records
 * it does not render. The default view still returns everything, for the
 * tooling that reads whole workspaces in a single call.
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const core = new URL(req.url).searchParams.get('view') === 'core';

  const include: Prisma.CompanyScenarioInclude = {
    accounts: { orderBy: { code: 'asc' } },
    journals: { include: { lines: true }, orderBy: { createdAt: 'desc' } },
    ...(core
      ? {}
      : {
          invoices: { orderBy: { createdAt: 'desc' } },
          bankTransactions: { orderBy: { date: 'desc' } },
          fixedAssets: { orderBy: { assetTag: 'asc' } },
          purchaseOrders: {
            orderBy: { createdAt: 'desc' },
            include: { lines: { orderBy: { position: 'asc' } } }
          },
          movements: { orderBy: { position: 'asc' } }
        }),
    employees: { orderBy: { position: 'asc' } },
    payrollRuns: {
      orderBy: { createdAt: 'desc' },
      include: { lines: { orderBy: { position: 'asc' } } }
    },
    statementReview: true
  };

  const companies = await prisma.companyScenario.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'asc' },
    include
  });

  // Dashboard counts as aggregates (F-16): two grouped reads instead of
  // shipping every bank line and document just to count a few of them.
  const ids = companies.map(c => c.id);
  const [unmatchedRows, openRows] = await Promise.all([
    prisma.bankTransaction.groupBy({
      by: ['companyId'],
      where: { companyId: { in: ids }, status: 'UNMATCHED' },
      _count: { _all: true }
    }),
    prisma.invoiceOrBill.groupBy({
      by: ['companyId'],
      where: { companyId: { in: ids }, status: 'OPEN' },
      _count: { _all: true }
    })
  ]);
  const unmatched = new Map(unmatchedRows.map(r => [r.companyId, r._count._all]));
  const open = new Map(openRows.map(r => [r.companyId, r._count._all]));

  // A sign-off only holds while the pack it describes is unchanged, so the
  // stored record is resolved against the current statements on its way
  // out rather than shipped as a stale certificate.
  const resolved = await Promise.all(
    companies.map(async c => ({
      ...c,
      kpis: {
        unmatchedBankCount: unmatched.get(c.id) ?? 0,
        openInvoicesCount: open.get(c.id) ?? 0
      },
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
