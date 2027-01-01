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
  PAYROLL_ACCOUNTS,
  PAYROLL_SOURCE,
  buildPayrollJournal,
  buildPayrollPayment,
  buildPayrollRemittance,
  computePayroll,
  summarise,
  yearToDate
} from '@/lib/payroll';
import type { PayrollComputation, PayrollLine } from '@/lib/payroll';

const SaveEmployeeSchema = z.object({
  action: z.literal('save-employee'),
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(80),
  role: z.string().min(1).max(80),
  annualSalary: z.number().positive().max(1_000_000_000),
  pensionPct: z.number().min(0).max(100),
  employerPensionPct: z.number().min(0).max(100)
});

const DeleteEmployeeSchema = z.object({
  action: z.literal('delete-employee'),
  id: z.string().min(1)
});

const PostRunSchema = z.object({
  action: z.literal('post'),
  periodStart: z.string().min(8).max(20),
  periodEnd: z.string().min(8).max(20),
  payDate: z.string().min(8).max(20),
  periodsPerYear: z.number().int().min(1).max(53)
});

const PaySchema = z.object({
  action: z.literal('pay'),
  runId: z.string().min(1),
  date: z.string().min(8).max(20)
});

const RemitSchema = z.object({
  action: z.literal('remit'),
  runId: z.string().min(1),
  date: z.string().min(8).max(20)
});

/**
 * One route for the whole payroll cycle.
 *
 * The split mirrors the way payroll actually moves through a business: set
 * up the people, recognise what the period cost, hand the staff their net
 * pay, then remit what was withheld on their behalf. Those last two are
 * separate on purpose — they happen on different days, and collapsing them
 * into one "paid" flag would hide the fact that paying your employees does
 * not discharge the tax you withheld from them.
 */
const RequestSchema = z.discriminatedUnion('action', [
  SaveEmployeeSchema,
  DeleteEmployeeSchema,
  PostRunSchema,
  PaySchema,
  RemitSchema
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
    if (!parsed.success) throw new RuleError(400, 'Invalid payroll request.');

    const data = parsed.data;
    switch (data.action) {
      case 'save-employee':
        return saveEmployee(company.id, data);
      case 'delete-employee':
        return deleteEmployee(company.id, data);
      case 'post':
        return postRun(company, data);
      case 'pay':
        return settle(company, data, 'pay');
      case 'remit':
        return settle(company, data, 'remit');
    }
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(serialize(result.value), { status: 201 });
}

type PayrollRequest = z.infer<typeof RequestSchema>;

/**
 * Positions are taken from the highest in use rather than a count, because
 * a count after a deletion can hand two employees the same number and leave
 * the register in an arbitrary order.
 */
async function nextPosition(companyId: string): Promise<number> {
  const last = await prisma.employee.findFirst({
    where: { companyId },
    orderBy: { position: 'desc' },
    select: { position: true }
  });
  return (last?.position ?? -1) + 1;
}

async function saveEmployee(companyId: string, data: Extract<PayrollRequest, { action: 'save-employee' }>) {
  const values = {
    name: data.name.trim(),
    role: data.role.trim(),
    annualSalary: data.annualSalary,
    pensionPct: data.pensionPct,
    employerPensionPct: data.employerPensionPct
  };

  if (data.id) {
    const existing = await prisma.employee.findFirst({ where: { id: data.id, companyId } });
    if (!existing) throw new RuleError(404, 'Employee not found');
    // Only the rate is edited. Payslips already issued keep the figures they
    // were struck at — a pay rise next month must not restate last month.
    return prisma.employee.update({ where: { id: data.id }, data: values });
  }

  return prisma.employee.create({
    data: { ...values, companyId, position: await nextPosition(companyId) }
  });
}

async function deleteEmployee(companyId: string, data: Extract<PayrollRequest, { action: 'delete-employee' }>) {
  const existing = await prisma.employee.findFirst({ where: { id: data.id, companyId } });
  if (!existing) throw new RuleError(404, 'Employee not found');
  // Safe even after a run has been posted: a payslip holds its own copy of
  // the name and figures, so removing the master record does not rewrite it.
  return prisma.employee.delete({ where: { id: data.id } });
}

async function postRun(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  data: Extract<PayrollRequest, { action: 'post' }>
) {
  await assertYearOpen(company);

  const employees = await prisma.employee.findMany({
    where: { companyId: company.id },
    orderBy: { position: 'asc' }
  });
  if (employees.length === 0) {
    throw new RuleError(400, 'Add at least one employee before running payroll.');
  }

  // Paying a period twice doubles the expense, so a period already posted
  // is refused — unless its journal has been reversed, which is how a
  // correction is made in the first place.
  const clash = await prisma.payrollRun.findFirst({
    where: { companyId: company.id, periodEnd: data.periodEnd }
  });
  if (clash) {
    const live = clash.journalRef
      ? await prisma.journalEntry.findFirst({
          where: {
            companyId: company.id,
            reference: clash.journalRef,
            sourceType: PAYROLL_SOURCE,
            reversedBy: null
          },
          select: { id: true }
        })
      : null;
    if (live) {
      throw new RuleError(
        409,
        `Payroll for the period ending ${data.periodEnd} has already been posted as ${clash.number}. ` +
          'Reverse that journal before re-running the period.'
      );
    }
  }

  // The Social Security wage base and the Additional Medicare threshold are
  // annual, so a period's withholding depends on what has already been paid
  // this year — derived from the runs already posted rather than stored,
  // so it cannot drift from the ledger.
  const prior = await prisma.payrollRun.findMany({
    where: { companyId: company.id },
    include: { lines: true }
  });
  const ytd = yearToDate(
    prior.map(r => ({
      periodEnd: r.periodEnd,
      lines: r.lines.map(l => ({ employeeId: l.employeeId, grossPay: toNum(l.grossPay) }))
    })),
    company.fiscalYearEnd
  );

  const computation = computePayroll({
    employees: employees.map(e => ({
      id: e.id,
      name: e.name,
      role: e.role,
      annualSalary: toNum(e.annualSalary),
      pensionPct: e.pensionPct,
      employerPensionPct: e.employerPensionPct
    })),
    periodStart: data.periodStart,
    periodEnd: data.periodEnd,
    payDate: data.payDate,
    periodsPerYear: data.periodsPerYear,
    // The ruleset this company is configured for (F-13): a company outside
    // the versioned tables is refused here, before anything is written.
    jurisdiction: {
      country: company.payrollCountry,
      taxYear: company.payrollTaxYear,
      profile: company.payrollProfile
    },
    ytd
  });

  // Asserted against this company's chart before anything is written: a
  // missing payroll account would otherwise produce a journal whose lines
  // the ledger drops, leaving an entry that looks posted and does not.
  const available = accountCodeSet(company.accounts);
  assertControlAccounts(available);
  assertAccountCodes([...PAYROLL_ACCOUNTS], available, 'ledger');

  const count = await prisma.payrollRun.count({ where: { companyId: company.id } });
  const number = `PAY-${String(count + 1).padStart(4, '0')}`;
  const journalLines = buildPayrollJournal(computation);

  const run = await prisma.$transaction(async tx => {
    const created = await tx.payrollRun.create({
      data: {
        companyId: company.id,
        number,
        periodStart: data.periodStart,
        periodEnd: data.periodEnd,
        payDate: data.payDate,
        periodsPerYear: data.periodsPerYear,
        journalRef: number,
        lines: {
          create: computation.lines.map((line, position) => ({
            position,
            employeeId: line.employeeId,
            name: line.name,
            role: line.role,
            grossPay: line.grossPay,
            pensionEmployee: line.pensionEmployee,
            taxablePay: line.taxablePay,
            incomeTax: line.incomeTax,
            socialSecurity: line.socialSecurity,
            medicare: line.medicare,
            additionalMedicare: line.additionalMedicare,
            netPay: line.netPay,
            pensionEmployer: line.pensionEmployer,
            employerSocialSecurity: line.employerSocialSecurity,
            employerMedicare: line.employerMedicare,
            employerCost: line.employerCost
          }))
        }
      },
      include: { lines: { orderBy: { position: 'asc' } } }
    });

    // Dated at the end of the period rather than the pay date: the expense
    // belongs to the work, and the cash follows on its own schedule. That
    // gap is exactly what the payable exists to record.
    await tx.journalEntry.create({
      data: {
        companyId: company.id,
        reference: number,
        date: data.periodEnd,
        description:
          `Payroll — ${data.periodStart} to ${data.periodEnd} ` +
          `(${computation.lines.length} employee${computation.lines.length === 1 ? '' : 's'})`,
        sourceType: PAYROLL_SOURCE,
        lines: { create: journalLines }
      }
    });

    return created;
  });

  return { run, totals: computation.totals };
}

/**
 * Rebuild a stored run as a computation, so the settlement entries are
 * struck from the figures that were actually posted rather than recomputed
 * from the current salary rates — an employee's pay rise between posting
 * and payment must not change what is being paid out.
 */
function fromStoredRun(run: {
  periodStart: string;
  periodEnd: string;
  payDate: string;
  periodsPerYear: number;
  lines: Array<{
    employeeId: string;
    name: string;
    role: string;
    grossPay: unknown;
    pensionEmployee: unknown;
    taxablePay: unknown;
    incomeTax: unknown;
    socialSecurity: unknown;
    medicare: unknown;
    additionalMedicare: unknown;
    netPay: unknown;
    pensionEmployer: unknown;
    employerSocialSecurity: unknown;
    employerMedicare: unknown;
    employerCost: unknown;
  }>;
}): PayrollComputation {
  const lines: PayrollLine[] = run.lines.map(l => ({
    employeeId: l.employeeId,
    name: l.name,
    role: l.role,
    grossPay: toNum(l.grossPay),
    pensionEmployee: toNum(l.pensionEmployee),
    taxablePay: toNum(l.taxablePay),
    incomeTax: toNum(l.incomeTax),
    socialSecurity: toNum(l.socialSecurity),
    medicare: toNum(l.medicare),
    additionalMedicare: toNum(l.additionalMedicare),
    netPay: toNum(l.netPay),
    pensionEmployer: toNum(l.pensionEmployer),
    employerSocialSecurity: toNum(l.employerSocialSecurity),
    employerMedicare: toNum(l.employerMedicare),
    employerCost: toNum(l.employerCost)
  }));

  return {
    periodStart: run.periodStart,
    periodEnd: run.periodEnd,
    payDate: run.payDate,
    periodsPerYear: run.periodsPerYear,
    lines,
    totals: summarise(lines)
  };
}

async function settle(
  company: Awaited<ReturnType<typeof loadOwnedCompany>> & object,
  data: Extract<PayrollRequest, { action: 'pay' | 'remit' }>,
  kind: 'pay' | 'remit'
) {
  await assertYearOpen(company);

  const run = await prisma.payrollRun.findFirst({
    where: { id: data.runId, companyId: company.id },
    include: { lines: { orderBy: { position: 'asc' } } }
  });
  if (!run) throw new RuleError(404, 'Payroll run not found');

  if (kind === 'pay' && run.paidDate) {
    throw new RuleError(409, `Net pay for ${run.number} was already settled on ${run.paidDate}.`);
  }
  if (kind === 'remit' && run.remittedDate) {
    throw new RuleError(409, `Withholding for ${run.number} was already remitted on ${run.remittedDate}.`);
  }

  const computation = fromStoredRun(run);
  const journalLines = kind === 'pay' ? buildPayrollPayment(computation) : buildPayrollRemittance(computation);
  if (journalLines.length === 0) throw new RuleError(400, 'There is nothing to settle on this run.');

  const description =
    kind === 'pay'
      ? `Payroll settlement — ${run.number} (net pay)`
      : `Payroll remittance — ${run.number} (withheld tax and contributions)`;

  const updated = await prisma.$transaction(async tx => {
    await tx.journalEntry.create({
      data: {
        companyId: company.id,
        reference: run.number,
        date: data.date,
        description,
        sourceType: PAYROLL_SOURCE,
        lines: { create: journalLines }
      }
    });
    return tx.payrollRun.update({
      where: { id: run.id },
      data: kind === 'pay' ? { paidDate: data.date } : { remittedDate: data.date },
      include: { lines: { orderBy: { position: 'asc' } } }
    });
  });

  return { run: updated, totals: computation.totals };
}
