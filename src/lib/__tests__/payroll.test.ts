import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PAYROLL_ACCOUNTS,
  PAYROLL_RULES,
  buildPayrollJournal,
  buildPayrollPayment,
  buildPayrollRemittance,
  computePayroll,
  federalIncomeTax,
  payrollStatus
} from '../payroll';
import type { PayrollEmployee, PayrollJournalLine } from '../payroll';
import { ACCT } from '../account-codes';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';
import { r2 } from '../period-end';

function emp(
  id: string,
  annualSalary: number,
  pensionPct = 0,
  employerPensionPct = 0
): PayrollEmployee {
  return { id, name: id, role: 'Accountant', annualSalary, pensionPct, employerPensionPct };
}

function run(employees: PayrollEmployee[], ytd: Record<string, number> = {}, periodsPerYear = 12) {
  return computePayroll({
    employees,
    periodStart: '2025-12-01',
    periodEnd: '2025-12-31',
    payDate: '2025-12-31',
    periodsPerYear,
    ytd
  });
}

function total(lines: PayrollJournalLine[], side: 'debit' | 'credit'): number {
  return Math.round(lines.reduce((s, l) => s + l[side], 0) * 100) / 100;
}

function netByAccount(lines: PayrollJournalLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) {
    out[l.accountCode] = Math.round(((out[l.accountCode] ?? 0) + l.debit - l.credit) * 100) / 100;
  }
  return out;
}

const sample = () =>
  run([emp('a', 60_000), emp('b', 42_000, 5, 5), emp('c', 24_000, 3, 3)]);

test('net pay is gross less every withholding, to the penny', () => {
  for (const line of sample().lines) {
    const withheld =
      line.incomeTax +
      line.socialSecurity +
      line.medicare +
      line.additionalMedicare +
      line.pensionEmployee;
    assert.equal(
      r2(line.grossPay - withheld),
      line.netPay,
      `${line.name}: gross ${line.grossPay} less ${withheld} withheld is not ${line.netPay}`
    );
  }
});

test('totals foot to the sum of the lines', () => {
  const r = sample();
  const sum = (pick: (l: (typeof r.lines)[number]) => number) =>
    r2(r.lines.reduce((s, l) => s + pick(l), 0));
  for (const key of [
    'grossPay',
    'incomeTax',
    'socialSecurity',
    'medicare',
    'additionalMedicare',
    'netPay',
    'pensionEmployee',
    'employerCost'
  ] as const) {
    assert.equal(r.totals[key], sum(l => l[key]), `totals.${key} does not foot`);
  }
});

test('the employer cost exceeds gross pay by the employer contributions', () => {
  const r = sample();
  assert.equal(
    r.totals.employerCost,
    r2(
      r.totals.grossPay +
        r.totals.employerSocialSecurity +
        r.totals.employerMedicare +
        r.totals.pensionEmployer
    )
  );
  const withPension = r.lines.find(l => l.pensionEmployer > 0)!;
  assert.ok(
    withPension.employerCost > withPension.grossPay,
    'an employer contribution must make the employee cost more than they are paid'
  );
});

test('cash out equals the employer cost — the two views of the same figure', () => {
  const r = sample();
  assert.equal(r.totals.totalCashOut, r.totals.employerCost);
});

test('Social Security stops at the annual wage base', () => {
  // A period that straddles the base charges only on the part still under
  // it, and a period after it has been reached charges nothing at all.
  const salary = 200_000;
  const fresh = run([emp('a', salary)]).lines[0];
  assert.equal(fresh.socialSecurity, r2((salary / 12) * 0.062));

  const straddling = run([emp('a', salary)], { a: 175_100 }).lines[0];
  assert.equal(straddling.socialSecurity, r2(1_000 * 0.062), 'only the slice under the base is charged');

  const past = run([emp('a', salary)], { a: 200_000 }).lines[0];
  assert.equal(past.socialSecurity, 0, 'no Social Security once the base is passed');
  assert.equal(past.employerSocialSecurity, 0, 'the employer cap bites on the same base');
});

test('Additional Medicare applies above the threshold, to the employee only', () => {
  const salary = 200_000;
  const below = run([emp('a', salary)]).lines[0];
  assert.equal(below.additionalMedicare, 0);

  const straddling = run([emp('a', salary)], { a: 199_000 }).lines[0];
  assert.equal(straddling.additionalMedicare, r2((199_000 + salary / 12 - 200_000) * 0.009));

  // Medicare itself has no cap on either side, and the extra 0.9% is never
  // matched by the employer.
  assert.equal(straddling.medicare, r2((salary / 12) * 0.0145));
  assert.equal(straddling.employerMedicare, straddling.medicare);
  assert.equal(
    straddling.employerCost,
    r2(
      straddling.grossPay +
        straddling.employerSocialSecurity +
        straddling.employerMedicare +
        straddling.pensionEmployer
    )
  );
});

test('a pre-tax pension reduces income tax but not FICA', () => {
  // The deferral comes off before income tax is charged; Social Security
  // and Medicare are charged on gross wages regardless. Reversing this
  // overstates the employee's relief and understates the employer's cost.
  const [plain, saving] = run([
    emp('plain', 60_000),
    emp('saving', 60_000, 10, 10)
  ]).lines;

  assert.ok(saving.incomeTax < plain.incomeTax, 'the deferral must reduce income tax');
  assert.equal(saving.socialSecurity, plain.socialSecurity, 'FICA must not follow the deferral');
  assert.equal(saving.medicare, plain.medicare, 'FICA must not follow the deferral');
  assert.equal(saving.grossPay, plain.grossPay);
  assert.equal(saving.taxablePay, r2(plain.grossPay - saving.pensionEmployee));
});

test('federal income tax matches the published 2025 rate schedule', () => {
  const cases: Array<[number, number]> = [
    [0, 0],
    [11_925, 1_192.5],
    [48_475, 5_578.5],
    [103_350, 17_651],
    [197_300, 40_199],
    [250_525, 57_231],
    [626_350, 188_769.75]
  ];
  for (const [taxable, expected] of cases) {
    assert.equal(federalIncomeTax(taxable), expected, `taxable ${taxable}`);
  }
  // Bands are progressive: only the slice above the band edge is taxed at
  // the next rate, so $1 more than the top of a band costs only the extra
  // rate rather than re-taxing the whole figure.
  assert.equal(r2(federalIncomeTax(11_926) - federalIncomeTax(11_925)), 0.12);
});

test('pay below the standard deduction is not taxed', () => {
  const r = run([emp('a', 12_000)]);
  assert.equal(r.lines[0].incomeTax, 0);
  assert.ok(PAYROLL_RULES.standardDeduction > 12_000);
});

test('a salary that does not divide evenly still adds up', () => {
  const line = run([emp('a', 55_000)]).lines[0];
  assert.equal(line.grossPay, 4_583.33, 'monthly gross is rounded once, at the source');
  const withheld =
    line.incomeTax +
    line.socialSecurity +
    line.medicare +
    line.additionalMedicare +
    line.pensionEmployee;
  assert.equal(r2(line.grossPay - withheld), line.netPay);
});

test('the payroll journal balances', () => {
  const lines = buildPayrollJournal(sample());
  assert.ok(lines.length >= 4);
  assert.equal(
    total(lines, 'debit'),
    total(lines, 'credit'),
    `Dr ${total(lines, 'debit')} vs Cr ${total(lines, 'credit')}`
  );
});

test('the payroll journal debits exactly the employer cost', () => {
  const r = sample();
  assert.equal(total(buildPayrollJournal(r), 'debit'), r.totals.employerCost);
});

test('paying and remitting clears every payroll liability this run created', () => {
  const r = sample();
  const all = [
    ...buildPayrollJournal(r),
    ...buildPayrollPayment(r),
    ...buildPayrollRemittance(r)
  ];
  const net = netByAccount(all);

  for (const code of [
    ACCT.SALARIES_PAYABLE,
    ACCT.FEDERAL_TAX_PAYABLE,
    ACCT.SOCIAL_SECURITY_PAYABLE,
    ACCT.MEDICARE_PAYABLE,
    ACCT.PENSION_PAYABLE
  ]) {
    assert.equal(net[code] ?? 0, 0, `${code} was left with a balance after settlement`);
  }

  // The cash side is the whole cost of the run, and the expenses stay
  // charged to the period — settling a payroll does not reverse it.
  assert.equal(net[ACCT.CASH], -r.totals.totalCashOut);
  assert.equal(net[ACCT.SALARIES], r.totals.grossPay);
  assert.equal(net[ACCT.PAYROLL_TAX_EXPENSE], r2(r.totals.employerSocialSecurity + r.totals.employerMedicare));
});

test('paying the staff alone leaves the withholding outstanding', () => {
  const r = sample();
  const net = netByAccount([...buildPayrollJournal(r), ...buildPayrollPayment(r)]);
  assert.equal(net[ACCT.SALARIES_PAYABLE], 0, 'net pay is settled');
  assert.equal(net[ACCT.FEDERAL_TAX_PAYABLE], -r.totals.incomeTax, 'still owed to the IRS');
  assert.equal(
    net[ACCT.SOCIAL_SECURITY_PAYABLE],
    -r2(r.totals.socialSecurity + r.totals.employerSocialSecurity)
  );
});

test('a run tracks two settlements rather than one ordered status', () => {
  assert.equal(payrollStatus({}), 'POSTED');
  assert.equal(payrollStatus({ paidDate: '2025-12-31' }), 'PART_SETTLED');
  assert.equal(payrollStatus({ remittedDate: '2026-01-15' }), 'PART_SETTLED');
  assert.equal(payrollStatus({ paidDate: '2025-12-31', remittedDate: '2026-01-15' }), 'SETTLED');
});

test('every payroll account exists in all three scenario charts', () => {
  // The route asserts these before posting, but a chart that never got the
  // accounts would fail only at run time — so the seed is checked here too.
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const codes = new Set(scenario.accounts.map(a => a.code));
    for (const code of PAYROLL_ACCOUNTS) {
      assert.ok(codes.has(code), `${scenario.slug} is missing payroll account ${code}`);
    }
  }
});

test('year-to-date wages carry forward between periods', () => {
  const salary = 200_000;
  const first = run([emp('a', salary)]).lines[0];
  assert.ok(first.socialSecurity > 0);

  const later = run([emp('a', salary)], { a: PAYROLL_RULES.socialSecurityWageBase }).lines[0];
  assert.equal(later.socialSecurity, 0, 'the cap carries forward, it is not per period');
  assert.ok(later.medicare > 0, 'Medicare has no cap to carry forward');
});
