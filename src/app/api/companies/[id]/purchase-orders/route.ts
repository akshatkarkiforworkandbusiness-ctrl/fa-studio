import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ACCT } from '@/lib/account-codes';
import {
  accountCodeSet,
  assertAccountCodes,
  assertControlAccounts,
  assertYearOpen,
  guard,
  loadOwnedCompany,
  RuleError,
  toNum
} from '@/lib/company-rules';
import { serialize } from '@/lib/serialize';
import { buildThreeWayMatch, type PurchaseOrder as ClientOrder } from '@/lib/purchase-cycle';
import {
  acceptsAccount,
  accountRejection,
  buildDocumentJournal,
  documentAmounts,
  documentLabel
} from '@/lib/source-documents';

type Company = NonNullable<Awaited<ReturnType<typeof loadOwnedCompany>>>;

const OrderedLineSchema = z.object({
  description: z.string().min(1).max(120),
  quantity: z.number().positive().max(1_000_000),
  unitPrice: z.number().nonnegative().max(1_000_000_000)
});

const BilledLineSchema = z.object({
  description: z.string().min(1).max(120),
  quantity: z.number().nonnegative().max(1_000_000),
  unitPrice: z.number().nonnegative().max(1_000_000_000)
});

/**
 * One route for the whole cycle, because the three steps share a single
 * invariant: an order exists, goods are received against it, and only then
 * can a bill be posted. Splitting them across endpoints would let a client
 * call `post` on an order it had never raised.
 */
const RequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    number: z.string().min(1).max(40),
    supplier: z.string().min(1).max(120),
    issueDate: z.string().min(8).max(20),
    lines: z.array(OrderedLineSchema).min(1).max(50)
  }),
  z.object({
    action: z.literal('receive'),
    orderId: z.string().min(1),
    grnNumber: z.string().min(1).max(40),
    grnDate: z.string().min(8).max(20),
    quantities: z.array(z.number().nonnegative().max(1_000_000)).min(1).max(50)
  }),
  z.object({
    action: z.literal('post'),
    orderId: z.string().min(1),
    invoiceNumber: z.string().min(1).max(40),
    issueDate: z.string().min(8).max(20),
    dueDate: z.string().min(8).max(20),
    billed: z.array(BilledLineSchema).min(1).max(50),
    taxRate: z.number().min(0).max(50),
    accountCode: z.string().min(1)
  })
]);

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');

    const body = await req.json();
    const parsed = RequestSchema.safeParse(body);
    if (!parsed.success) throw new RuleError(400, 'Invalid purchase order data.');

    const data = parsed.data;
    if (data.action === 'create') return createOrder(company.id, data);
    if (data.action === 'receive') return receiveGoods(company.id, data);

    // Only this step writes to the ledger. Raising an order or recording a
    // delivery is a fact about the warehouse, not about the books — goods
    // can legitimately arrive after the year is closed and get billed into
    // the following period.
    await assertYearOpen(company);
    return postBill(company, data);
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value), { status: 201 });
}

type PurchaseRequest = z.infer<typeof RequestSchema>;

function createOrder(companyId: string, data: Extract<PurchaseRequest, { action: 'create' }>) {
  // A purchase order posts nothing. Nothing has been bought, received or
  // invoiced yet — the entry comes when the bill does, which is why this
  // call creates a register entry and no journal.
  return prisma.purchaseOrder.create({
    data: {
      companyId,
      number: data.number,
      supplier: data.supplier,
      issueDate: data.issueDate,
      status: 'ORDERED',
      lines: {
        create: data.lines.map((line, position) => ({
          position,
          description: line.description.trim(),
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          quantityReceived: 0
        }))
      }
    },
    include: { lines: { orderBy: { position: 'asc' } } }
  });
}

async function receiveGoods(companyId: string, data: Extract<PurchaseRequest, { action: 'receive' }>) {
  const order = await prisma.purchaseOrder.findFirst({
    where: { id: data.orderId, companyId },
    include: { lines: { orderBy: { position: 'asc' } } }
  });
  if (!order) throw new RuleError(404, 'Purchase order not found');
  if (order.status === 'POSTED') {
    throw new RuleError(409, 'The bill for this order has already been posted.');
  }
  if (data.quantities.length !== order.lines.length) {
    throw new RuleError(400, 'Enter a received quantity for every ordered line.');
  }

  // Re-recording a receipt while the bill is still outstanding is a
  // correction, not a second delivery: the quantity is overwritten rather
  // than accumulated, because the model holds one goods received note per
  // order and an accumulating total would silently double-count a fix.
  return prisma.purchaseOrder.update({
    where: { id: order.id },
    data: {
      grnNumber: data.grnNumber,
      grnDate: data.grnDate,
      status: 'RECEIVED',
      lines: {
        update: order.lines.map((line, i) => ({
          where: { id: line.id },
          data: { quantityReceived: data.quantities[i] }
        }))
      }
    },
    include: { lines: { orderBy: { position: 'asc' } } }
  });
}

async function postBill(company: Company, data: Extract<PurchaseRequest, { action: 'post' }>) {
  const order = await prisma.purchaseOrder.findFirst({
    where: { id: data.orderId, companyId: company.id },
    include: { lines: { orderBy: { position: 'asc' } } }
  });
  if (!order) throw new RuleError(404, 'Purchase order not found');
  if (order.status === 'POSTED') {
    throw new RuleError(409, 'The bill for this order has already been posted.');
  }
  if (order.status !== 'RECEIVED') {
    throw new RuleError(
      409,
      'No goods have been received against this order, so there is nothing to bill.'
    );
  }
  if (data.billed.length !== order.lines.length) {
    throw new RuleError(400, 'Enter a billed quantity for every ordered line.');
  }

  const asOrder: ClientOrder = {
    id: order.id,
    number: order.number,
    supplier: order.supplier,
    issueDate: order.issueDate,
    grnNumber: order.grnNumber,
    grnDate: order.grnDate,
    invoiceNumber: order.invoiceNumber,
    status: order.status,
    lines: order.lines.map(line => ({
      description: line.description,
      quantity: toNum(line.quantity),
      unitPrice: toNum(line.unitPrice),
      quantityReceived: toNum(line.quantityReceived)
    }))
  };

  // The match is re-run here rather than trusted from the request. A
  // client that skips the browser-side check — a script, a stale tab, a
  // hand-written fetch — still cannot post a bill for goods that did not
  // arrive, which is the whole point of the control.
  const match = buildThreeWayMatch(asOrder, data.billed);
  if (!match.postable) {
    throw new RuleError(409, match.findings.join(' '));
  }

  const clash = await prisma.invoiceOrBill.findFirst({
    where: { companyId: company.id, number: data.invoiceNumber }
  });
  if (clash) {
    throw new RuleError(409, `A document numbered ${data.invoiceNumber} already exists.`);
  }

  const available = accountCodeSet(company.accounts);
  assertControlAccounts(available);
  assertAccountCodes([data.accountCode, ACCT.PAYABLES], available, 'ledger');

  const chosen = await prisma.ledgerAccount.findFirst({
    where: { companyId: company.id, code: data.accountCode }
  });
  if (chosen && !acceptsAccount('BILL', chosen.category, data.accountCode)) {
    throw new RuleError(400, accountRejection('BILL', chosen.category, data.accountCode));
  }

  // The bill is struck from what the match agreed, not from a figure the
  // client sent: the amount that reaches the ledger has to be the amount
  // that passed the three-way check, or the control proves nothing.
  const amounts = documentAmounts(match.billedTotal, data.taxRate);
  const lines = buildDocumentJournal('BILL', amounts, data.accountCode);

  const bill = await prisma.$transaction(async tx => {
    const created = await tx.invoiceOrBill.create({
      data: {
        companyId: company.id,
        type: 'BILL',
        number: data.invoiceNumber,
        counterparty: order.supplier,
        issueDate: data.issueDate,
        dueDate: data.dueDate,
        netAmount: amounts.netAmount,
        taxRate: data.taxRate,
        taxAmount: amounts.taxAmount,
        totalAmount: amounts.totalAmount,
        accountCode: data.accountCode,
        status: 'OPEN'
      }
    });

    await tx.journalEntry.create({
      data: {
        companyId: company.id,
        reference: data.invoiceNumber,
        date: data.issueDate,
        description: `${documentLabel('BILL')} — ${order.supplier} (against ${order.number})`,
        sourceType: 'BILL',
        lines: { create: lines }
      }
    });

    await tx.purchaseOrder.update({
      where: { id: order.id },
      data: { status: 'POSTED', invoiceNumber: data.invoiceNumber }
    });

    return created;
  });

  return { bill, findings: match.findings };
}
