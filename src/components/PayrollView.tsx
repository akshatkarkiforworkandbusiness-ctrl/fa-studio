'use client';

import React, { useMemo, useState } from 'react';
import { Plus, Users, X, Wallet, Landmark } from 'lucide-react';
import {
  PAYROLL_STATUS_LABELS,
  computePayroll,
  payrollStatus,
  resolvePayrollRules,
  yearToDate
} from '@/lib/payroll';
import type {
  EmployeeRecord,
  PayrollComputation,
  PayrollJurisdiction,
  PayrollRunRecord
} from '@/lib/payroll';
import { longDate } from '@/lib/accounting-engine';

interface PayrollViewProps {
  employees: EmployeeRecord[];
  runs: PayrollRunRecord[];
  fiscalYearEnd: string;
  /** The ruleset this company is configured for — shown, never assumed. */
  jurisdiction: PayrollJurisdiction;
  onSaveEmployee: (input: {
    id?: string;
    name: string;
    role: string;
    annualSalary: number;
    pensionPct: number;
    employerPensionPct: number;
  }) => Promise<void>;
  onDeleteEmployee: (id: string) => Promise<void>;
  onPostRun: (input: {
    periodStart: string;
    periodEnd: string;
    payDate: string;
    periodsPerYear: number;
  }) => Promise<void>;
  onSettle: (runId: string, kind: 'pay' | 'remit', date: string) => Promise<void>;
}

interface EmployeeDraft {
  name: string;
  role: string;
  annualSalary: string;
  pensionPct: string;
  employerPensionPct: string;
}

interface PeriodDraft {
  periodStart: string;
  periodEnd: string;
  payDate: string;
  periodsPerYear: number;
}

const EMPTY_DRAFT: EmployeeDraft = {
  name: '',
  role: '',
  annualSalary: '48000',
  pensionPct: '5',
  employerPensionPct: '5'
};

const num = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const money = (n: number) =>
  Number.isInteger(n)
    ? `$${n.toLocaleString('en-US')}`
    : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The default period is the month the fiscal year ends in: a company with a
 * 31 December year end closes its December payroll last, and opening on the
 * right month saves the student having to work out which one that is.
 */
function defaultPeriod(fiscalYearEnd: string): PeriodDraft {
  const [year, month] = fiscalYearEnd.split('-');
  return {
    periodStart: `${year}-${month}-01`,
    periodEnd: fiscalYearEnd,
    payDate: fiscalYearEnd,
    periodsPerYear: 12
  };
}

const STATUS_STYLES: Record<string, string> = {
  POSTED: 'bg-amber-100 text-amber-800',
  PART_SETTLED: 'bg-sky-100 text-sky-800',
  SETTLED: 'bg-emerald-100 text-emerald-800'
};

const inputClass =
  'w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white';

export function PayrollView({
  employees,
  runs,
  fiscalYearEnd,
  jurisdiction,
  onSaveEmployee,
  onDeleteEmployee,
  onPostRun,
  onSettle
}: PayrollViewProps) {
  const [drafting, setDrafting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<EmployeeDraft>(EMPTY_DRAFT);
  const [period, setPeriod] = useState<PeriodDraft>(() => defaultPeriod(fiscalYearEnd));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /**
   * The preview the student reads before posting.
   *
   * Computed by the same function the server calls, from the same
   * year-to-date figures, so the numbers on screen are the numbers that will
   * reach the ledger — not a second implementation that happens to agree
   * until someone edits one of them.
   */
  const preview: PayrollComputation | null = useMemo(() => {
    if (employees.length === 0) return null;
    return computePayroll({
      employees,
      jurisdiction,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      payDate: period.payDate,
      periodsPerYear: period.periodsPerYear,
      ytd: yearToDate(runs, fiscalYearEnd)
    });
  }, [employees, runs, period, fiscalYearEnd, jurisdiction]);

  // The rules the preview above just used — resolved the same way, so the
  // banner describes the table that produced the numbers on screen.
  const rules = resolvePayrollRules(jurisdiction);

  function startAdd() {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setDrafting(true);
    setError('');
  }

  function startEdit(employee: EmployeeRecord) {
    setEditingId(employee.id);
    setDraft({
      name: employee.name,
      role: employee.role,
      annualSalary: String(employee.annualSalary),
      pensionPct: String(employee.pensionPct),
      employerPensionPct: String(employee.employerPensionPct)
    });
    setDrafting(true);
    setError('');
  }

  async function submitEmployee(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.name.trim() || !draft.role.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onSaveEmployee({
        id: editingId ?? undefined,
        name: draft.name.trim(),
        role: draft.role.trim(),
        annualSalary: num(draft.annualSalary),
        pensionPct: num(draft.pensionPct),
        employerPensionPct: num(draft.employerPensionPct)
      });
      setDrafting(false);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That employee could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function removeEmployee(id: string) {
    setBusy(true);
    setError('');
    try {
      await onDeleteEmployee(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That employee could not be removed.');
    } finally {
      setBusy(false);
    }
  }

  async function submitRun(e: React.FormEvent) {
    e.preventDefault();
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      await onPostRun({
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        payDate: period.payDate,
        periodsPerYear: period.periodsPerYear
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payroll could not be posted.');
    } finally {
      setBusy(false);
    }
  }

  async function settle(run: PayrollRunRecord, kind: 'pay' | 'remit') {
    setBusy(true);
    setError('');
    try {
      // The remittance follows the payment date rather than being invented
      // here: withheld tax is usually sent on the 15th of the following
      // month, and hard-coding a date would teach the wrong rhythm.
      const date = kind === 'pay' ? run.payDate : period.payDate;
      await onSettle(run.id, kind, date);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That settlement could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  const th = 'px-3 py-2 text-[11px] font-semibold text-slate-500 text-right whitespace-nowrap';
  const td = 'px-3 py-2 text-xs text-slate-800 text-right tabular-nums whitespace-nowrap';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Payroll — Gross, Net and Cost</h2>
        <p className="text-sm text-slate-600 mt-1">
          Three figures that are routinely confused and never the same: what the employee{' '}
          <strong>earns</strong>, what they <strong>take home</strong>, and what the business{' '}
          <strong>costs</strong>. Set up the people, run a period, read the preview, then post it. The
          preview is computed by the same function the server posts with, so the figures you approve
          are the figures that reach the ledger.
        </p>
      </div>

      {/* ------------------------------------------------------- rates */}
      <div
        className="bg-slate-50 rounded-2xl border border-slate-200 px-4 py-3 text-[11px] text-slate-600 leading-relaxed"
        data-testid="payroll-ruleset"
      >
        <span className="font-bold text-slate-800">{rules.label}</span> — {rules.jurisdiction.country}{' '}
        {rules.jurisdiction.taxYear}, {rules.jurisdiction.profile} filer · effective{' '}
        {longDate(rules.effectiveFrom)} to {longDate(rules.effectiveTo)}. Social Security{' '}
        {rules.socialSecurityRate * 100}% employee and employer, wages to{' '}
        {money(rules.socialSecurityWageBase)} · Medicare {rules.medicareRate * 100}% each side, no cap ·
        Additional Medicare {rules.additionalMedicareRate * 100}% on the employee only above{' '}
        {money(rules.additionalMedicareThreshold)} · standard deduction {money(rules.standardDeduction)}.
        A pre-tax pension contribution comes off income tax but not off Social Security or Medicare.
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900" data-testid="payroll-error">
          {error}
        </div>
      )}

      {/* ---------------------------------------------------- employees */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-400" />
            <h3 className="text-sm font-bold text-slate-900">People on payroll</h3>
            <span className="text-[11px] text-slate-500">{employees.length} on the register</span>
          </div>
          {!drafting && (
            <button
              type="button"
              data-testid="add-employee"
              onClick={startAdd}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              Add employee
            </button>
          )}
        </div>

        {drafting && (
          <form onSubmit={submitEmployee} data-testid="employee-form" className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-900">
                {editingId ? 'Edit employee' : 'New employee'}
              </h4>
              <button type="button" onClick={() => setDrafting(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Name</label>
                <input
                  data-testid="employee-name"
                  value={draft.name}
                  onChange={e => setDraft({ ...draft, name: e.target.value })}
                  placeholder="e.g. Priya Nair"
                  required
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Role</label>
                <input
                  data-testid="employee-role"
                  value={draft.role}
                  onChange={e => setDraft({ ...draft, role: e.target.value })}
                  placeholder="e.g. Finance Assistant"
                  required
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Annual salary ($)</label>
                <input
                  data-testid="employee-salary"
                  type="number" min="1" step="any"
                  value={draft.annualSalary}
                  onChange={e => setDraft({ ...draft, annualSalary: e.target.value })}
                  required
                  className={`${inputClass} tabular-nums`}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Employee pension (%)</label>
                <input
                  data-testid="employee-pension"
                  type="number" min="0" max="100" step="any"
                  value={draft.pensionPct}
                  onChange={e => setDraft({ ...draft, pensionPct: e.target.value })}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Employer match (%)</label>
                <input
                  data-testid="employee-employer-pension"
                  type="number" min="0" max="100" step="any"
                  value={draft.employerPensionPct}
                  onChange={e => setDraft({ ...draft, employerPensionPct: e.target.value })}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  data-testid="employee-submit"
                  disabled={busy}
                  className="w-full px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Saving…' : editingId ? 'Save changes' : 'Add to register'}
                </button>
              </div>
            </div>
          </form>
        )}

        {employees.length === 0 ? (
          <p className="text-xs text-slate-500" data-testid="employees-empty">
            No one on the register yet. Add the people this business pays — the salary and the pension
            rates are what every figure below is computed from.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full" data-testid="employee-table">
              <thead>
                <tr className="border-b border-slate-200">
                  <th className="px-3 py-2 text-[11px] font-semibold text-slate-500 text-left">Employee</th>
                  <th className="px-3 py-2 text-[11px] font-semibold text-slate-500 text-left">Role</th>
                  <th className={th}>Salary</th>
                  <th className={th}>Pension</th>
                  <th className={th}>Match</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {employees.map(employee => (
                  <tr key={employee.id} data-testid="employee-row" className="border-b border-slate-100 last:border-0">
                    <td className="px-3 py-2 text-xs font-semibold text-slate-900">{employee.name}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">{employee.role}</td>
                    <td className={td}>{money(employee.annualSalary)}</td>
                    <td className={td}>{employee.pensionPct}%</td>
                    <td className={td}>{employee.employerPensionPct}%</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        data-testid="edit-employee"
                        onClick={() => startEdit(employee)}
                        className="text-[11px] font-semibold text-brand-700 hover:text-brand-800 mr-3"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        data-testid="delete-employee"
                        onClick={() => removeEmployee(employee.id)}
                        className="text-[11px] font-semibold text-rose-600 hover:text-rose-700"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* --------------------------------------------------- run + preview */}
      {preview && (
        <form onSubmit={submitRun} className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Run payroll</h3>
            <span className="text-[11px] text-slate-500">
              Year to date already posted: {money(Object.values(yearToDate(runs, fiscalYearEnd)).reduce((s, n) => s + n, 0))}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Period from</label>
              <input
                data-testid="period-start"
                type="date"
                value={period.periodStart}
                onChange={e => setPeriod({ ...period, periodStart: e.target.value })}
                className={`${inputClass} tabular-nums`}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Period to</label>
              <input
                data-testid="period-end"
                type="date"
                value={period.periodEnd}
                onChange={e => setPeriod({ ...period, periodEnd: e.target.value })}
                className={`${inputClass} tabular-nums`}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Pay date</label>
              <input
                data-testid="pay-date"
                type="date"
                value={period.payDate}
                onChange={e => setPeriod({ ...period, payDate: e.target.value })}
                className={`${inputClass} tabular-nums`}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Paid</label>
              <select
                data-testid="periods-per-year"
                value={period.periodsPerYear}
                onChange={e => setPeriod({ ...period, periodsPerYear: Number(e.target.value) })}
                className={inputClass}
              >
                <option value={12}>Monthly (12/yr)</option>
                <option value={24}>Twice a month (24/yr)</option>
                <option value={26}>Fortnightly (26/yr)</option>
                <option value={52}>Weekly (52/yr)</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full" data-testid="payroll-preview">
              <thead>
                <tr className="border-b border-slate-200">
                  <th className="px-3 py-2 text-[11px] font-semibold text-slate-500 text-left">Employee</th>
                  <th className={th}>Gross</th>
                  <th className={th}>Fed. tax</th>
                  <th className={th}>Soc. Sec.</th>
                  <th className={th}>Medicare</th>
                  <th className={th}>Pension</th>
                  <th className={th}>Net pay</th>
                  <th className={th}>Employer cost</th>
                </tr>
              </thead>
              <tbody>
                {preview.lines.map(line => (
                  <tr key={line.employeeId} className="border-b border-slate-100 last:border-0">
                    <td className="px-3 py-2 text-xs">
                      <span className="font-semibold text-slate-900">{line.name}</span>
                      <span className="text-slate-500"> · {line.role}</span>
                    </td>
                    <td className={td}>{money(line.grossPay)}</td>
                    <td className={td}>{money(line.incomeTax)}</td>
                    <td className={td}>{money(line.socialSecurity)}</td>
                    <td className={td}>
                      {money(line.medicare + line.additionalMedicare)}
                    </td>
                    <td className={td}>{money(line.pensionEmployee)}</td>
                    <td className={`${td} font-semibold text-slate-900`}>{money(line.netPay)}</td>
                    <td className={`${td} font-semibold text-slate-900`}>{money(line.employerCost)}</td>
                  </tr>
                ))}
                <tr data-testid="payroll-totals" className="border-t-2 border-slate-300 bg-slate-50">
                  <td className="px-3 py-2 text-xs font-bold text-slate-900">Total</td>
                  <td className={`${td} font-bold`}>{money(preview.totals.grossPay)}</td>
                  <td className={`${td} font-bold`}>{money(preview.totals.incomeTax)}</td>
                  <td className={`${td} font-bold`}>{money(preview.totals.socialSecurity)}</td>
                  <td className={`${td} font-bold`}>
                    {money(preview.totals.medicare + preview.totals.additionalMedicare)}
                  </td>
                  <td className={`${td} font-bold`}>{money(preview.totals.pensionEmployee)}</td>
                  <td className={`${td} font-bold text-emerald-700`}>{money(preview.totals.netPay)}</td>
                  <td className={`${td} font-bold text-slate-900`}>{money(preview.totals.employerCost)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div
            data-testid="payroll-insight"
            className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-[11px] text-slate-700 leading-relaxed"
          >
            <span className="font-bold text-slate-900">
              {money(preview.totals.grossPay)} gross → {money(preview.totals.netPay)} to the staff →{' '}
              {money(preview.totals.employerCost)} to the business.
            </span>{' '}
            The employer's own contributions are{' '}
            {money(preview.totals.employerCost - preview.totals.grossPay)} on top of gross pay. Once
            everything is settled the business has parted with{' '}
            <strong>{money(preview.totals.totalCashOut)}</strong> — the same figure as the employer
            cost, because net pay and everything withheld from it add back to it.
          </div>

          <div className="flex items-center justify-end gap-3">
            <span className="text-[11px] text-slate-500">
              Posts one journal and recognises the expense in the period worked.
            </span>
            <button
              type="submit"
              data-testid="post-payroll"
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-50"
            >
              Post payroll
            </button>
          </div>
        </form>
      )}

      {/* ---------------------------------------------------------- runs */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <h3 className="text-sm font-bold text-slate-900">Posted runs</h3>

        {runs.length === 0 ? (
          <p className="text-xs text-slate-500" data-testid="runs-empty">
            Nothing posted yet. A run appears here once it is on the ledger, and it settles in two
            independent steps: pay the staff, then remit what was withheld for them.
          </p>
        ) : (
          <div className="space-y-3">
            {runs.map(run => {
              const status = payrollStatus(run);
              const gross = run.lines.reduce((s, l) => s + l.grossPay, 0);
              const net = run.lines.reduce((s, l) => s + l.netPay, 0);
              const cost = run.lines.reduce((s, l) => s + l.employerCost, 0);
              return (
                <div
                  key={run.id}
                  data-testid="run-row"
                  className="rounded-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center gap-3 justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-slate-900" data-testid="run-number">{run.number}</span>
                      <span className="text-[11px] text-slate-500">
                        {run.periodStart} → {run.periodEnd} · paid {run.payDate}
                      </span>
                      <span
                        data-testid="run-status"
                        data-status={status}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${STATUS_STYLES[status]}`}
                      >
                        {PAYROLL_STATUS_LABELS[status]}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600 mt-1">
                      {run.lines.length} employee{run.lines.length === 1 ? '' : 's'} · gross{' '}
                      <span className="font-semibold text-slate-800">{money(gross)}</span> · net{' '}
                      <span className="font-semibold text-slate-800">{money(net)}</span> · cost{' '}
                      <span className="font-semibold text-slate-800">{money(cost)}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      {run.paidDate ? `Net paid ${run.paidDate}` : 'Net pay outstanding'}
                      {' · '}
                      {run.remittedDate ? `remitted ${run.remittedDate}` : 'withholding outstanding'}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {!run.paidDate && (
                      <button
                        type="button"
                        data-testid="pay-run"
                        disabled={busy}
                        onClick={() => settle(run, 'pay')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-[11px] font-semibold disabled:opacity-50"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        Pay {money(net)}
                      </button>
                    )}
                    {!run.remittedDate && (
                      <button
                        type="button"
                        data-testid="remit-run"
                        disabled={busy}
                        onClick={() => settle(run, 'remit')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-[11px] font-semibold disabled:opacity-50"
                      >
                        <Landmark className="w-3.5 h-3.5" />
                        Remit
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
