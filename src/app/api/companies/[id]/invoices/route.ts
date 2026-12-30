import { NextResponse } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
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
  RuleError
} from '@/lib/company-rules';
import { serialize } from '@/lib/serialize';
import {
  acceptsAccount,
  accountRejection,
  buildDocumentJournal,
  documentAmounts,
  documentLabel
} from '@/lib/source-documents';

const InvoiceSchema = z.object({
  type: z.enum(['INVOICE', 'BILL', 'CREDIT_NOTE', 'DEBIT_NOTE']),
  number: z.string().min(1).max(40),
  counterparty: z.string().min(1).max(120),
  issueDate: z.string().min(8).max(20),
  dueDate: z.string().min(8).max(20),
  netAmount: z.number().positive().max(1_000_000_000),
  taxRate: z.number().min(0).max(50),
  accountCode: z.string().min(1),
  // The document this one reverses. Optional at the API because a note can
  // be raised standalone, but the UI always supplies it — a credit note
  // that does not say which invoice it credits cannot be reconciled to the
  // sale it is undoing.
  againstNumber: z.string().min(1).max(40).optional()
});

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await context.params;

  const result = await guard(async () => {
    const company = await loadOwnedCompany(user.id, id);
    if (!company) throw new RuleError(404, 'Company not found');

    const body = await req.json();
    const parsed = InvoiceSchema.safeParse(body);
    if (!parsed.success) throw new RuleError(400, 'Invalid invoice/bill data.');

    await assertYearOpen(company);

    const { type, number, counterparty, issueDate, dueDate, netAmount, taxRate, accountCode, againstNumber } =
      parsed.data;

    const available = accountCodeSet(company.accounts);
    // The revenue/expense account the user picked, plus the control accounts
    // this posting writes to, must all exist — otherwise the journal would be
    // created with lines that computeGeneralLedger later drops on the floor.
    assertControlAccounts(available);
    assertAccountCodes(
      [accountCode, ACCT.RECEIVABLES, ACCT.PAYABLES, ACCT.SALES_TAX],
      available,
      'ledger'
    );

    // A credit note sits on the sales side and a debit note on the purchase
    // side, because each one reverses the document it is issued against —
    // checking it here stops a note being posted to the opposite control
    // account from the entry it is meant to cancel.
    const chosen = await prisma.ledgerAccount.findFirst({
      where: { companyId: company.id, code: accountCode }
    });
    if (chosen && !acceptsAccount(type, chosen.category, accountCode)) {
      throw new RuleError(400, accountRejection(type, chosen.category, accountCode));
    }

    // Struck once and shared with the guest path, so a credit note cannot
    // post one total to the ledger and another to the document register.
    const amounts = documentAmounts(netAmount, taxRate);

    // Auto-post double-entry journal to General Ledger.
    //
    // Output tax on a sales invoice is a liability owed to the taxing
    // authority, so it credits Sales Tax Payable. Input tax on a supplier
    // bill is NOT recoverable under US sales tax — unlike VAT — so it is
    // capitalised into the expense instead of being debited back to the
    // payable. Netting the two sides would be VAT mechanics, which do not
    // apply to a USD ledger. A credit note runs the sales entry backwards
    // and a debit note the purchase entry, which is what makes an invoice
    // and its note cancel to nil.
    const lines = buildDocumentJournal(type, amounts, accountCode);

    // The document and its journal are one event, not two writes that hope
    // to both succeed. Persisting the register first meant a failure on
    // the journal left a receivable the student could chase but that the
    // trial balance had never seen — a subledger with no control account
    // behind it. One transaction makes the pair all-or-nothing, and the
    // idempotency key makes "this number is already posted" a constraint
    // the database enforces instead of a duplicate check two requests can
    // both pass on the way in.
    return prisma.$transaction(async db => {
      const doc = await db.invoiceOrBill.create({
        data: {
          companyId: company.id,
          type,
          number,
          counterparty,
          issueDate,
          dueDate,
          netAmount: amounts.netAmount,
          taxRate,
          taxAmount: amounts.taxAmount,
          totalAmount: amounts.totalAmount,
          accountCode,
          status: 'OPEN',
          againstNumber: againstNumber ?? null
        }
      });

      try {
        const journal = await db.journalEntry.create({
          data: {
            companyId: company.id,
            reference: number,
            date: issueDate,
            description:
              `${documentLabel(type)} — ${counterparty}` +
              (againstNumber ? ` (against ${againstNumber})` : ''),
            sourceType: type,
            idempotencyKey: `invoice:${type}:${number}`,
            lines: { create: lines }
          },
          include: { lines: true }
        });
        return { invoice: doc, journal };
      } catch (err) {
        // A duplicate number fails on the journal, which is the second
        // write — so without this being a transaction the document would
        // already be committed and the register would hold an orphan.
        // Throwing rolls the whole thing back, including that document.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new RuleError(409, `${number} has already been posted to this company's ledger.`);
        }
        throw err;
      }
    });
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value), { status: 201 });
}
