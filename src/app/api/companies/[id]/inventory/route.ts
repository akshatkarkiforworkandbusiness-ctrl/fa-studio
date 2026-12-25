import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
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
import {
  INVENTORY_ACCOUNTS,
  STOCK_SOURCE,
  buildIssueJournal,
  buildReceiptJournal,
  buildWriteDownJournal,
  computeStockCard,
  inventoryWriteDown
} from '@/lib/inventory-costing';
import type { CostingMethod, MovementType, StockMovement, StockMovementRecord } from '@/lib/inventory-costing';

const SetPolicySchema = z.object({
  action: z.literal('set-policy'),
  method: z.enum(['FIFO', 'AVCO'])
});

const RecordSchema = z.object({
  action: z.literal('record'),
  date: z.string().min(8).max(20),
  type: z.enum(['RECEIPT', 'ISSUE']),
  reference: z.string().min(1).max(40),
  quantity: z.number().int().positive().max(1_000_000),
  // Zero is allowed through on purpose: the engine is the one that refuses
  // a receipt valued at nothing, and its message says why in accounting
  // terms rather than "must be greater than 0".
  unitCost: z.number().min(0).max(1_000_000_000).optional()
});

const WriteDownSchema = z.object({
  action: z.literal('write-down'),
  date: z.string().min(8).max(20),
  reference: z.string().min(1).max(40),
  nrv: z.number().min(0).max(1_000_000_000)
});

/**
 * The stock card in three steps: choose the formula, move stock, test what
 * is left against what it can be sold for.
 *
 * Every movement posts its own journal as it is recorded rather than
 * waiting for a period-end batch, so the Inventory balance on screen is the
 * Inventory balance in the ledger at all times — a stock card that only
 * agrees with the books once a month is a card nobody trusts in between.
 */
const RequestSchema = z.discriminatedUnion('action', [
  SetPolicySchema,
  RecordSchema,
  WriteDownSchema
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
    if (!parsed.success) throw new RuleError(400, 'Invalid inventory request.');

    const data = parsed.data;
    switch (data.action) {
      case 'set-policy':
        return setPolicy(company, data);
      case 'record':
        return recordMovement(company, data);
      case 'write-down':
        return writeDown(company, data);
    }
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value), { status: 201 });
}

type InventoryRequest = z.infer<typeof RequestSchema>;

/** Positions are taken from the highest in use, so a deletion cannot reuse one. */
async function nextPosition(companyId: string): Promise<number> {
  const last = await prisma.stockMovement.findFirst({
    where: { companyId },
    orderBy: { position: 'desc' },
    select: { position: true }
  });
  return (last?.position ?? -1) + 1;
}

/**
 * Read the card back in sequence.
 *
 * Coerced here rather than in the engine because Prisma hands money back as
 * `Decimal`, which does not multiply cleanly — the costing formulas need
 * plain numbers to be exact.
 */
async function loadMovements(companyId: string): Promise<StockMovement[]> {
  const rows = await prisma.stockMovement.findMany({
    where: { companyId },
    orderBy: { position: 'asc' }
  });
  return rows.map(toMovement);
}

function toMovement(row: {
  id: string;
  date: string;
  type: string;
  reference: string;
  quantity: number;
  unitCost: unknown;
  cost: unknown;
}): StockMovement {
  return {
    id: row.id,
    date: row.date,
    type: row.type as MovementType,
    reference: row.reference,
    quantity: row.quantity,
    unitCost: toNum(row.unitCost),
    cost: toNum(row.cost)
  };
}

/**
 * The cost formula is an accounting policy, so it is fixed once stock has
 * actually been valued on the ledger. Receipts do not depend on it — a
 * receipt costs what the supplier charged — so the student is free to
 * receive everything first and then decide. Issues and write-downs do
 * depend on it, and re-running those under a different formula would mean
 * restating them, which is IAS 8 rather than a toggle.
 */
async function setPolicy(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  data: Extract<InventoryRequest, { action: 'set-policy' }>
) {
  if (company.inventoryPolicy === data.method) {
    return { policy: data.method };
  }

  const valued = await prisma.stockMovement.findFirst({
    where: { companyId: company.id, type: { in: ['ISSUE', 'WRITE_DOWN'] } },
    select: { id: true }
  });
  if (valued) {
    throw new RuleError(
      409,
      'Stock has already been valued on the ledger, so the cost formula cannot be changed. ' +
        'Switching now would restate every issue already posted (IAS 8). Reverse those journals first if you need to start again.'
    );
  }

  await prisma.companyScenario.update({
    where: { id: company.id },
    data: { inventoryPolicy: data.method }
  });
  return { policy: data.method };
}

async function recordMovement(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  data: Extract<InventoryRequest, { action: 'record' }>
) {
  await assertYearOpen(company);

  const policy = company.inventoryPolicy as CostingMethod;
  const existing = await loadMovements(company.id);
  const candidate: StockMovement = {
    id: 'pending',
    date: data.date,
    type: data.type,
    reference: data.reference.trim(),
    quantity: data.quantity,
    unitCost: data.type === 'RECEIPT' ? data.unitCost ?? 0 : 0,
    cost: 0
  };

  // Valued against the whole history before anything is written: an issue
  // that cannot be satisfied from stock on hand is refused here, with the
  // shortage named, rather than posted and discovered later in a negative
  // Inventory balance.
  const valuation = computeStockCard([...existing, candidate], policy);
  if (!valuation.postable) {
    throw new RuleError(400, valuation.findings.join(' '));
  }

  const row = valuation.rows[valuation.rows.length - 1];

  // Asserted against this company's chart before anything is written: a
  // missing account would otherwise produce a journal whose lines the ledger
  // drops, leaving an entry that looks posted and does not balance.
  const available = accountCodeSet(company.accounts);
  assertControlAccounts(available);
  assertAccountCodes([...INVENTORY_ACCOUNTS], available, 'ledger');

  const lines = data.type === 'RECEIPT' ? buildReceiptJournal(candidate) : buildIssueJournal(row.value);
  if (lines.length === 0) {
    throw new RuleError(400, 'That movement has no value to post.');
  }

  const position = await nextPosition(company.id);
  const journalRef = `STK-${String(position + 1).padStart(4, '0')}`;
  const description =
    data.type === 'RECEIPT'
      ? `Stock received — ${candidate.reference} (${data.quantity} units @ $${(data.unitCost ?? 0).toFixed(2)})`
      : `Stock issued — ${candidate.reference} (${data.quantity} units, ${policy})`;

  const created = await prisma.$transaction(async tx => {
    const movement = await tx.stockMovement.create({
      data: {
        companyId: company.id,
        position,
        date: data.date,
        type: data.type,
        reference: candidate.reference,
        quantity: data.quantity,
        unitCost: data.type === 'RECEIPT' ? data.unitCost ?? 0 : 0,
        // Stored so the card can show what the ledger recorded rather than
        // what a later re-run would produce, and so a journal can be
        // rebuilt from the record alone.
        method: data.type === 'ISSUE' ? policy : null,
        cost: data.type === 'ISSUE' ? row.value : 0,
        journalRef
      }
    });

    await tx.journalEntry.create({
      data: {
        companyId: company.id,
        reference: journalRef,
        date: data.date,
        description,
        sourceType: STOCK_SOURCE,
        lines: { create: lines }
      }
    });

    return movement;
  });

  return { movement: created, journalRef };
}

async function writeDown(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  data: Extract<InventoryRequest, { action: 'write-down' }>
) {
  await assertYearOpen(company);

  const movements = await loadMovements(company.id);
  if (movements.length === 0) {
    throw new RuleError(400, 'Record stock movements before testing net realisable value.');
  }

  const policy = company.inventoryPolicy as CostingMethod;
  const valuation = computeStockCard(movements, policy);
  if (!valuation.postable) {
    throw new RuleError(400, valuation.findings.join(' '));
  }

  // Measured against the carrying amount the card now shows, which already
  // has any earlier write-down taken out of it — so a second test at the
  // same NRV finds nothing left to charge instead of writing the loss down
  // twice.
  const amount = inventoryWriteDown(valuation.closingValue, data.nrv);
  if (amount <= 0) {
    throw new RuleError(
      400,
      `Closing stock of $${valuation.closingValue.toFixed(2)} is at or below the net realisable value of ` +
        `$${data.nrv.toFixed(2)}. IAS 2 measures at the lower of the two, so there is nothing to write down.`
    );
  }

  const available = accountCodeSet(company.accounts);
  assertControlAccounts(available);
  assertAccountCodes([...INVENTORY_ACCOUNTS], available, 'ledger');

  const lines = buildWriteDownJournal(amount);
  const position = await nextPosition(company.id);
  const journalRef = `STK-${String(position + 1).padStart(4, '0')}`;

  const created = await prisma.$transaction(async tx => {
    const movement = await tx.stockMovement.create({
      data: {
        companyId: company.id,
        position,
        date: data.date,
        type: 'WRITE_DOWN',
        reference: data.reference.trim(),
        // No units leave the shelf — only the value does.
        quantity: 0,
        unitCost: 0,
        method: null,
        cost: amount,
        journalRef
      }
    });

    await tx.journalEntry.create({
      data: {
        companyId: company.id,
        reference: journalRef,
        date: data.date,
        description: `Inventory written down to NRV — ${data.reference.trim()} ($${amount.toFixed(2)})`,
        sourceType: STOCK_SOURCE,
        lines: { create: lines }
      }
    });

    return movement;
  });

  return { movement: created, journalRef, amount, closingValue: valuation.closingValue };
}

/** Exported for tests that want the record shape without hitting the database. */
export type { StockMovementRecord };
