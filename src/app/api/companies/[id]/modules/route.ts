import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { serialize } from '@/lib/serialize';

/**
 * Paginated subledger reads (F-16).
 *
 * The first payload carries the ledger the browser computes statements
 * from; everything else is fetched one screen at a time, so a request
 * returns only the records that screen renders — and pages on through a
 * cursor when a workspace outgrows a single response.
 */
type ModuleName =
  | 'journals'
  | 'invoices'
  | 'bankTransactions'
  | 'fixedAssets'
  | 'purchaseOrders'
  | 'movements';

const MODULE_NAMES: ModuleName[] = [
  'journals',
  'invoices',
  'bankTransactions',
  'fixedAssets',
  'purchaseOrders',
  'movements'
];

async function readModule(
  name: ModuleName,
  companyId: string,
  take: number | undefined,
  cursor: string | undefined
): Promise<Array<{ id: string }>> {
  // The cursor names the last row of the previous page; `skip: 1` steps
  // past it so a row written mid-pagination can never be served twice.
  // Every ordering ends in `id`, so equal timestamps still page
  // deterministically — `now()` gives a whole batch the same createdAt.
  // The annotation keeps both keys optional when spread: an inferred
  // union made Prisma read `cursor` as required and reject the branch
  // that does not page.
  const page: { cursor?: { id: string }; skip?: number } = cursor
    ? { cursor: { id: cursor }, skip: 1 }
    : {};
  switch (name) {
    case 'journals':
      return prisma.journalEntry.findMany({
        where: { companyId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { lines: true },
        take,
        ...page
      });
    case 'invoices':
      return prisma.invoiceOrBill.findMany({
        where: { companyId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
        ...page
      });
    case 'bankTransactions':
      return prisma.bankTransaction.findMany({
        where: { companyId },
        orderBy: [{ date: 'desc' }, { id: 'desc' }],
        take,
        ...page
      });
    case 'fixedAssets':
      return prisma.fixedAsset.findMany({
        where: { companyId },
        orderBy: [{ assetTag: 'asc' }, { id: 'asc' }],
        take,
        ...page
      });
    case 'purchaseOrders':
      return prisma.purchaseOrder.findMany({
        where: { companyId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { lines: { orderBy: { position: 'asc' } } },
        take,
        ...page
      });
    case 'movements':
      return prisma.stockMovement.findMany({
        where: { companyId },
        orderBy: [{ position: 'asc' }],
        take,
        ...page
      });
  }
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  // Ownership first: an id belonging to another account 404s exactly like
  // one that does not exist, so the route never confirms a workspace is
  // there for anyone who cannot already see it.
  const company = await prisma.companyScenario.findFirst({
    where: { id, userId: user.id },
    select: { id: true }
  });
  if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404 });

  const url = new URL(req.url);
  const name = url.searchParams.get('name') as ModuleName | null;
  if (!name || !MODULE_NAMES.includes(name)) {
    return NextResponse.json(
      { error: `Unknown module. Expected one of: ${MODULE_NAMES.join(', ')}.` },
      { status: 400 }
    );
  }

  const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : null;
  const cursor = url.searchParams.get('cursor') ?? undefined;

  // Fetch one more row than asked for: its presence is how the response
  // knows a next page exists, without a second count query.
  const rows = await readModule(name, id, limit === null ? undefined : limit + 1, cursor);
  const hasMore = limit !== null && rows.length > limit;
  const items = hasMore ? rows.slice(0, -1) : rows;
  const last = items[items.length - 1];

  return NextResponse.json(
    serialize({ items, nextCursor: hasMore && last ? last.id : null, hasMore })
  );
}
