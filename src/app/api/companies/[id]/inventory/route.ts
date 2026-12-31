import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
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
  dateOrderRefusal,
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

/**
 * Hold this company's stock writes apart.
 *
 * The position claim, the journal reference and the quantity-on-hand test
 * all read state another request could be writing at the same moment. Two
 * issues fired together used to read the same snapshot, both pass the same
 * stock-on-hand test, and post between them more units than the business
 * holds — or both claim position N and the same STK-nnnn journal. Every
 * write therefore takes this lock first: the second request waits, then
 * reads what the first one committed instead of the same snapshot.
 */
async function lockCompany(tx: Prisma.TransactionClient, companyId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "CompanyScenario" WHERE id = ${companyId} FOR UPDATE`;
}

/**
 * The card as it stands, read inside the lock: movements in sequence, plus
 * the highest position in use — taken from the rows themselves so a
 * deletion cannot make the next claim reuse one.
 *
 * Money is coerced here rather than in the engine because Prisma hands it
 * back as `Decimal`, which does not multiply cleanly — the costing
 * formulas need plain numbers to be exact.
 */
async function loadCard(
  tx: Prisma.TransactionClient,
  companyId: string
): Promise<{ movements: StockMovement[]; lastPosition: number }> {
  const rows = await tx.stockMovement.findMany({
    where: { companyId },
    orderBy: { position: 'asc' }
  });
  return {
    movements: rows.map(toMovement),
    lastPosition: rows.length ? rows[rows.length - 1].position : -1
  };
}

/**
 * The cost formula in force, re-read under the lock. `company` was loaded
 * before the transaction began, so a policy change committed in between
 * would otherwise value this movement under a formula the ledger has
 * already moved off.
 */
async function currentPolicy(tx: Prisma.TransactionClient, companyId: string): Promise<CostingMethod> {
  const fresh = await tx.companyScenario.findUnique({
    where: { id: companyId },
    select: { inventoryPolicy: true }
  });
  if (!fresh) throw new RuleError(404, 'Company not found');
  return fresh.inventoryPolicy as CostingMethod;
}

/**
 * The unique sequence constraint is the backstop, not the plan: the lock
 * already serialises stock writes per company, so a collision on
 * (companyId, position) here means something outside it wrote too. That
 * transaction rolled back with nothing of ours written, so claiming the
 * next position again is safe — and a second collision in a row is a
 * real problem, reported as one rather than retried forever.
 */
async function withPositionRetry<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      const collision = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
      if (!collision) throw err;
      if (attempt >= 3) {
        throw new RuleError(409, 'The stock card was being written at the same moment. Try that movement again.');
      }
    }
  }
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

  // Inside the lock, both ways: a movement recording at this moment must
  // see the formula this decision settles on, and this check must see a
  // movement that has already been valued under the old one.
  return prisma.$transaction(async tx => {
    await lockCompany(tx, company.id);

    const valued = await tx.stockMovement.findFirst({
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

    await tx.companyScenario.update({
      where: { id: company.id },
      data: { inventoryPolicy: data.method }
    });
    return { policy: data.method };
  });
}

async function recordMovement(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  data: Extract<InventoryRequest, { action: 'record' }>
) {
  await assertYearOpen(company);

  const candidate: StockMovement = {
    id: 'pending',
    date: data.date,
    type: data.type,
    reference: data.reference.trim(),
    quantity: data.quantity,
    unitCost: data.type === 'RECEIPT' ? data.unitCost ?? 0 : 0,
    cost: 0
  };

  // Asserted against this company's chart before anything is written: a
  // missing account would otherwise produce a journal whose lines the ledger
  // drops, leaving an entry that looks posted and does not balance.
  const available = accountCodeSet(company.accounts);
  assertControlAccounts(available);
  assertAccountCodes([...INVENTORY_ACCOUNTS], available, 'ledger');

  // Everything that reads the card — the movements, the formula in force,
  // the position to claim — happens inside the transaction, behind the
  // company lock. Valuing against a snapshot taken before it opened is how
  // two issues could pass the same stock-on-hand test together and post
  // more units between them than the business holds.
  return withPositionRetry(() =>
    prisma.$transaction(async tx => {
      await lockCompany(tx, company.id);
      const { movements, lastPosition } = await loadCard(tx, company.id);

      // The card runs in date order: a movement dated before entries
      // already valued would restate them, so it is refused here rather
      // than appended out of sequence.
      const refusal = dateOrderRefusal(
        movements,
        data.date,
        data.type === 'RECEIPT' ? `Receipt ${candidate.reference}` : `Issue ${candidate.reference}`
      );
      if (refusal) throw new RuleError(400, refusal);

      const policy = await currentPolicy(tx, company.id);

      // Valued against the whole history before anything is written: an issue
      // that cannot be satisfied from stock on hand is refused here, with the
      // shortage named, rather than posted and discovered later in a negative
      // Inventory balance.
      const valuation = computeStockCard([...movements, candidate], policy);
      if (!valuation.postable) {
        throw new RuleError(400, valuation.findings.join(' '));
      }

      const row = valuation.rows[valuation.rows.length - 1];

      const lines = data.type === 'RECEIPT' ? buildReceiptJournal(candidate) : buildIssueJournal(row.value);
      if (lines.length === 0) {
        throw new RuleError(400, 'That movement has no value to post.');
      }

      const position = lastPosition + 1;
      const journalRef = `STK-${String(position + 1).padStart(4, '0')}`;
      const description =
        data.type === 'RECEIPT'
          ? `Stock received — ${candidate.reference} (${data.quantity} units @ $${(data.unitCost ?? 0).toFixed(2)})`
          : `Stock issued — ${candidate.reference} (${data.quantity} units, ${policy})`;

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

      return { movement, journalRef };
    })
  );
}

async function writeDown(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  data: Extract<InventoryRequest, { action: 'write-down' }>
) {
  await assertYearOpen(company);

  const available = accountCodeSet(company.accounts);
  assertControlAccounts(available);
  assertAccountCodes([...INVENTORY_ACCOUNTS], available, 'ledger');

  // Same discipline as a movement: the card, the formula and the position
  // are all read under the lock, because a write-down lands on the same
  // sequence and measures against the same carrying amount.
  return withPositionRetry(() =>
    prisma.$transaction(async tx => {
      await lockCompany(tx, company.id);
      const { movements, lastPosition } = await loadCard(tx, company.id);
      if (movements.length === 0) {
        throw new RuleError(400, 'Record stock movements before testing net realisable value.');
      }

      const refusal = dateOrderRefusal(movements, data.date, `Write-down ${data.reference.trim()}`);
      if (refusal) throw new RuleError(400, refusal);

      const policy = await currentPolicy(tx, company.id);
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

      const lines = buildWriteDownJournal(amount);
      const position = lastPosition + 1;
      const journalRef = `STK-${String(position + 1).padStart(4, '0')}`;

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

      return { movement, journalRef, amount, closingValue: valuation.closingValue };
    })
  );
}

/** Exported for tests that want the record shape without hitting the database. */
export type { StockMovementRecord };
