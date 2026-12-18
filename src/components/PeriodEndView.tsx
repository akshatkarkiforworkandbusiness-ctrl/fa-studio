'use client';

import React, { useMemo, useState } from 'react';
import { Lock, Unlock, Receipt, Wallet, ShieldAlert, PackageSearch, Calculator, Plus, Trash2 } from 'lucide-react';
import type { AccountDef, ComputedAccount, FinancialStatements, JournalLineInput } from '@/lib/accounting-engine';
import { ACCT } from '@/lib/account-codes';
import {
  buildAccrualJournal,
  buildAllowanceJournal,
  buildPrepaymentReleaseJournal,
  buildPrepaymentSchedule,
  buildWriteDownJournal,
  computeInventoryWriteDown,
  computeProvisionSchedule,
  computeReceivablesAllowance,
  prepaymentBalanceAt,
  r2
} from '@/lib/period-end';

interface PeriodEndViewProps {
  accounts: AccountDef[];
  ledger: Record<string, ComputedAccount>;
  statements: FinancialStatements;
  fiscalYearEnd: string;
  closed: boolean;
  onPostJournal: (payload: {
    reference: string;
    date: string;
    description: string;
    lines: JournalLineInput[];
  }) => Promise<void>;
  onCloseYear: () => Promise<void>;
}

const fmt = (n: number) => (n < 0 ? `($${Math.abs(Math.round(n)).toLocaleString('en-US')})` : `$${Math.round(n).toLocaleString('en-US')}`);
const exact = (n: number) => n.toFixed(2);

function Card({
  title,
  standard,
  icon: Icon,
  children
}: {
  title: string;
  standard: string;
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col">
      <div className="flex items-start justify-between gap-3 pb-3 mb-3 border-b border-slate-100">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-lg bg-brand-50 text-brand-700 shrink-0">
            <Icon className="w-4 h-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-slate-900">{title}</h3>
            <p className="text-[11px] text-slate-500">{standard}</p>
          </div>
        </div>
      </div>
      <div className="space-y-3 text-xs">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-[11px] font-semibold text-slate-600">{label}</span>
      <span className="block mt-1">{children}</span>
    </label>
  );
}

const input =
  'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs tabular-nums focus:border-brand-500 focus:outline-none';

const AGING_BUCKETS = [
  { label: 'Not yet due', amount: 0, ratePercent: 0 },
  { label: '1–30 days past due', amount: 0, ratePercent: 2.5 },
  { label: '31–60 days past due', amount: 0, ratePercent: 10 },
  { label: 'Over 60 days past due', amount: 0, ratePercent: 50 }
];

export function PeriodEndView({
  accounts,
  ledger,
  statements,
  fiscalYearEnd,
  closed,
  onPostJournal,
  onCloseYear
}: PeriodEndViewProps) {
  const year = fiscalYearEnd.slice(0, 4);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const expenseAccounts = useMemo(
    () => accounts.filter(a => a.category === 'Expense' && a.subtype !== 'TAX'),
    [accounts]
  );
  const assetAccounts = useMemo(() => accounts.filter(a => a.category === 'Asset'), [accounts]);
  const provisionAccount = accounts.find(a => a.code === '2200');
  const receivables = useMemo(
    () => statements.currentAssets.find(c => /receiv/i.test(c.name))?.amount ?? 0,
    [statements]
  );
  const inventoryBalance = ledger[ACCT.INVENTORY]?.balance ?? 0;
  const allowanceBalance = ledger[ACCT.RECEIVABLES_ALLOWANCE]?.balance ?? 0;

  // ---- accrual ----
  const [accrualExpense, setAccrualExpense] = useState(expenseAccounts[0]?.code ?? '');
  const [accrualAmount, setAccrualAmount] = useState('');
  const [accrualNote, setAccrualNote] = useState('');

  // ---- prepayment ----
  const [ppAmount, setPpAmount] = useState('');
  const [ppMonths, setPpMonths] = useState('12');
  const [ppStart, setPpStart] = useState('2025-01');
  const [ppExpense, setPpExpense] = useState(expenseAccounts[0]?.code ?? '');
  const [ppReleaseMonth, setPpReleaseMonth] = useState('');

  // ---- allowance ----
  const [allowMethod, setAllowMethod] = useState<'PERCENT' | 'AGING'>('PERCENT');
  const [allowPercent, setAllowPercent] = useState('5');
  const [buckets, setBuckets] = useState(AGING_BUCKETS);

  // ---- NRV ----
  const [nrvRows, setNrvRows] = useState([{ name: '', cost: '', nrv: '' }]);

  // ---- provisions ----
  const [provAmount, setProvAmount] = useState('');
  const [provRate, setProvRate] = useState('10');
  const [provYears, setProvYears] = useState('3');
  const [provExpense, setProvExpense] = useState(expenseAccounts[0]?.code ?? '');

  async function act(id: string, fn: () => Promise<void>) {
    setBusy(id);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The request failed.');
    } finally {
      setBusy(null);
    }
  }

  const allowancePreview = computeReceivablesAllowance({
    method: allowMethod,
    receivableBalance: receivables,
    percent: Number(allowPercent),
    buckets
  });

  const nrvPreview = computeInventoryWriteDown(
    nrvRows
      .filter(r => r.name.trim() !== '' || Number(r.cost) > 0)
      .map((r, i) => ({ code: `ROW-${i}`, name: r.name || `Item ${i + 1}`, cost: Number(r.cost) || 0, nrv: Number(r.nrv) || 0 }))
  );

  const schedule = useMemo(() => {
    const amount = Number(ppAmount);
    if (!Number.isFinite(amount) || amount <= 0 || Number(ppMonths) <= 0) return [];
    return buildPrepaymentSchedule({ amount, startMonth: ppStart, months: Number(ppMonths) });
  }, [ppAmount, ppMonths, ppStart]);

  const provision = useMemo(() => {
    const amount = Number(provAmount);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return computeProvisionSchedule({
      estimatedAmount: amount,
      discountRatePercent: Number(provRate),
      years: Number(provYears)
    });
  }, [provAmount, provRate, provYears]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Period-End Close</h2>
        <p className="text-sm text-slate-600 mt-1">
          Accrue and prepay, strike allowances and write-downs, discount provisions, then close the year.
          Every figure below is computed from the live ledger, not typed in by hand.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800">
          {error}
        </div>
      )}

      {/* ---------------- Year-end close ---------------- */}
      <section
        className={`rounded-2xl border p-5 shadow-xs ${closed ? 'bg-slate-900 border-slate-800 text-white' : 'bg-white border-brand-200'}`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className={`inline-flex items-center justify-center w-9 h-9 rounded-xl shrink-0 ${closed ? 'bg-white/10' : 'bg-brand-50 text-brand-700'}`}>
              {closed ? <Lock className="w-5 h-5" /> : <Unlock className="w-5 h-5" />}
            </span>
            <div>
              <h3 className="text-sm font-bold">FY {year} is {closed ? 'closed' : 'open'}</h3>
              <p className={`text-xs mt-1 leading-relaxed ${closed ? 'text-slate-300' : 'text-slate-600'}`}>
                {closed
                  ? `The closing entry has transferred profit or loss to retained earnings, and the API now rejects further postings for FY ${year}. The trial balance below the statements is therefore a post-closing trial balance.`
                  : `Closing posts one compound entry — Dr income, Cr expense, with the difference to retained earnings — so profit for the period lands in equity. The statement of financial position is unchanged by it.`}
              </p>
              {closed && (
                <p className={`text-[11px] mt-2 ${closed ? 'text-slate-400' : 'text-slate-500'}`}>
                  To reopen, reverse <code className="font-mono">CLOSE-{fiscalYearEnd}</code> from Journals &amp; Ledger.
                </p>
              )}
            </div>
          </div>
          {!closed && (
            <button
              type="button"
              disabled={busy === 'close'}
              onClick={() => act('close', onCloseYear)}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-bold shadow-xs disabled:opacity-50 shrink-0"
            >
              <Lock className="w-4 h-4" />
              {busy === 'close' ? 'Closing…' : `Close FY ${year}`}
            </button>
          )}
        </div>

        {!closed && (
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-100 tabular-nums">
            {[
              ['Revenue', statements.revenue],
              ['Operating profit', statements.operatingProfit],
              ['Profit for the period', statements.netProfit],
              ['Closing retained earnings', statements.retainedEarningsClose]
            ].map(([label, value]) => (
              <div key={label as string} className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2">
                <dt className="text-[10px] uppercase font-semibold text-slate-500">{label as string}</dt>
                <dd className="font-bold text-slate-900 mt-0.5">{fmt(value as number)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* ---------------- Accruals ---------------- */}
        <Card title="Accrue an expense" standard="IAS 1 accrual basis — incurred, so a present obligation exists" icon={Receipt}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Expense account">
              <select value={accrualExpense} onChange={e => setAccrualExpense(e.target.value)} className={input}>
                {expenseAccounts.map(a => (
                  <option key={a.code} value={a.code}>{a.code} · {a.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Amount">
              <input type="number" min={0} step="0.01" value={accrualAmount} onChange={e => setAccrualAmount(e.target.value)} className={input} placeholder="0.00" />
            </Field>
          </div>
          <Field label="Narrative">
            <input value={accrualNote} onChange={e => setAccrualNote(e.target.value)} className={input} placeholder="December utilities accrued but not invoiced" />
          </Field>
          <p className="text-[11px] leading-snug text-slate-500">
            Dr expense · Cr Accruals (2120). Reverse it from Journals &amp; Ledger when the invoice arrives, so the
            estimate never leaves a residue in the next period.
          </p>
          <button
            type="button"
            disabled={busy === 'accrual' || !(Number(accrualAmount) > 0) || closed}
            onClick={() =>
              act('accrual', async () => {
                const amount = r2(Number(accrualAmount));
                await onPostJournal(
                  buildAccrualJournal({
                    expenseAccount: accrualExpense,
                    amount,
                    date: fiscalYearEnd,
                    reference: `ACCR-${Date.now().toString().slice(-6)}`,
                    description: accrualNote.trim() || 'Period-end accrual'
                  })
                );
                setAccrualAmount('');
                setAccrualNote('');
              })
            }
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50"
          >
            {busy === 'accrual' ? 'Posting…' : 'Post accrual'}
          </button>
        </Card>

        {/* ---------------- Prepayments ---------------- */}
        <Card title="Release a prepayment" standard="IAS 1 accrual basis — systematic allocation over the coverage period" icon={Wallet}>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Prepaid amount">
              <input type="number" min={0} step="0.01" value={ppAmount} onChange={e => setPpAmount(e.target.value)} className={input} placeholder="0.00" />
            </Field>
            <Field label="Months">
              <input type="number" min={1} max={120} value={ppMonths} onChange={e => setPpMonths(e.target.value)} className={input} />
            </Field>
            <Field label="First month">
              <input type="month" value={ppStart} onChange={e => setPpStart(e.target.value)} className={input} />
            </Field>
          </div>
          <Field label="Charge to expense account">
            <select value={ppExpense} onChange={e => setPpExpense(e.target.value)} className={input}>
              {expenseAccounts.map(a => (
                <option key={a.code} value={a.code}>{a.code} · {a.name}</option>
              ))}
            </select>
          </Field>

          {schedule.length > 0 && (
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="max-h-40 overflow-y-auto">
                <table className="w-full text-[11px] tabular-nums">
                  <thead className="bg-slate-50 text-slate-500 sticky top-0">
                    <tr>
                      <th className="text-left font-semibold px-2.5 py-1.5">Month</th>
                      <th className="text-right font-semibold px-2.5 py-1.5">Release</th>
                      <th className="text-right font-semibold px-2.5 py-1.5">Unexpired after</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule.map(release => (
                      <tr key={release.period} className="border-t border-slate-100">
                        <td className="px-2.5 py-1.5 text-slate-700">{release.period}</td>
                        <td className="px-2.5 py-1.5 text-right text-slate-700">{exact(release.amount)}</td>
                        <td className="px-2.5 py-1.5 text-right text-slate-500">
                          {exact(prepaymentBalanceAt(schedule, release.period))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="Release month">
              <select value={ppReleaseMonth} onChange={e => setPpReleaseMonth(e.target.value)} className={input}>
                <option value="">Select…</option>
                {schedule.map(r => (
                  <option key={r.period} value={r.period}>{r.period} — {exact(r.amount)}</option>
                ))}
              </select>
            </Field>
            <div className="flex items-end">
              <button
                type="button"
                disabled={busy === 'pp' || !ppReleaseMonth || closed}
                onClick={() =>
                  act('pp', async () => {
                    const release = schedule.find(r => r.period === ppReleaseMonth);
                    if (!release) return;
                    await onPostJournal(
                      buildPrepaymentReleaseJournal({
                        release,
                        assetAccount: assetAccounts.find(a => a.code === '1230')?.code,
                        expenseAccount: ppExpense,
                        date: `${release.period}-01`,
                        reference: `PP-${release.period}`
                      })
                    );
                    setPpReleaseMonth('');
                  })
                }
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50"
              >
                {busy === 'pp' ? 'Posting…' : 'Post release'}
              </button>
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Prepayments account (1230) currently holds {fmt(ledger['1230']?.balance ?? 0)}.
          </p>
        </Card>

        {/* ---------------- Receivables allowance ---------------- */}
        <Card title="Loss allowance on receivables" standard="IFRS 9.5.5.17 — expected credit losses" icon={ShieldAlert}>
          <div className="flex gap-2">
            {(['PERCENT', 'AGING'] as const).map(m => (
              <button
                key={m}
                type="button"
                onClick={() => setAllowMethod(m)}
                className={`flex-1 px-3 py-1.5 rounded-lg text-[11px] font-bold ${allowMethod === m ? 'bg-brand-50 text-brand-800 border border-brand-200' : 'bg-slate-50 text-slate-600 border border-slate-200'}`}
              >
                {m === 'PERCENT' ? 'Percentage of balance' : 'Ageing analysis'}
              </button>
            ))}
          </div>

          {allowMethod === 'PERCENT' ? (
            <Field label="Expected credit loss rate (%)">
              <input type="number" min={0} max={100} step="0.1" value={allowPercent} onChange={e => setAllowPercent(e.target.value)} className={input} />
            </Field>
          ) : (
            <div className="space-y-1.5">
              {buckets.map((b, i) => (
                <div key={b.label} className="grid grid-cols-[1fr_70px_60px] gap-2 items-center">
                  <span className="text-[11px] text-slate-600">{b.label}</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={b.amount}
                    aria-label={`${b.label} amount`}
                    onChange={e => setBuckets(prev => prev.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) || 0 } : x)))}
                    className={input}
                  />
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.1"
                    value={b.ratePercent}
                    aria-label={`${b.label} rate`}
                    onChange={e => setBuckets(prev => prev.map((x, j) => (j === i ? { ...x, ratePercent: Number(e.target.value) || 0 } : x)))}
                    className={input}
                  />
                </div>
              ))}
            </div>
          )}

          <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 space-y-1 tabular-nums">
            <div className="flex justify-between text-slate-600">
              <span>Trade receivables</span><span>{exact(receivables)}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Existing allowance (1290)</span><span>{exact(allowanceBalance)}</span>
            </div>
            <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200">
              <span>Required allowance</span><span>{exact(allowancePreview.allowance)}</span>
            </div>
          </div>

          <button
            type="button"
            disabled={busy === 'allow' || closed}
            onClick={() =>
              act('allow', async () => {
                const draft = buildAllowanceJournal({
                  targetAllowance: allowancePreview.allowance,
                  currentBalance: allowanceBalance,
                  date: fiscalYearEnd,
                  reference: `ALLOW-${year}`,
                  description: 'Movement in the loss allowance on trade receivables'
                });
                if (!draft) {
                  setError('The allowance is already at its required level — nothing to post.');
                  return;
                }
                await onPostJournal(draft);
              })
            }
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50"
          >
            {busy === 'allow' ? 'Posting…' : 'Post allowance movement'}
          </button>
        </Card>

        {/* ---------------- IAS 2 NRV ---------------- */}
        <Card title="Inventory at net realisable value" standard="IAS 2.28–34 — write each item down to NRV" icon={PackageSearch}>
          <div className="space-y-1.5">
            <div className="grid grid-cols-[1fr_80px_80px_24px] gap-2 text-[10px] uppercase font-semibold text-slate-500">
              <span>Item</span><span className="text-right">Cost</span><span className="text-right">NRV</span><span />
            </div>
            {nrvRows.map((row, i) => (
              <div key={i} className="grid grid-cols-[1fr_80px_80px_24px] gap-2 items-center">
                <input
                  value={row.name}
                  aria-label={`Item ${i + 1} name`}
                  onChange={e => setNrvRows(prev => prev.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))}
                  className={input}
                  placeholder="Component"
                />
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={row.cost}
                  aria-label={`Item ${i + 1} cost`}
                  onChange={e => setNrvRows(prev => prev.map((r, j) => (j === i ? { ...r, cost: e.target.value } : r)))}
                  className={input}
                />
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={row.nrv}
                  aria-label={`Item ${i + 1} NRV`}
                  onChange={e => setNrvRows(prev => prev.map((r, j) => (j === i ? { ...r, nrv: e.target.value } : r)))}
                  className={input}
                />
                <button
                  type="button"
                  aria-label={`Remove item ${i + 1}`}
                  disabled={nrvRows.length === 1}
                  onClick={() => setNrvRows(prev => prev.filter((_, j) => j !== i))}
                  className="text-slate-400 hover:text-rose-600 disabled:opacity-30"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setNrvRows(prev => [...prev, { name: '', cost: '', nrv: '' }])}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-brand-700 hover:text-brand-800"
          >
            <Plus className="w-3.5 h-3.5" /> Add item
          </button>

          <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 space-y-1 tabular-nums">
            <div className="flex justify-between text-slate-600"><span>Total cost</span><span>{exact(nrvPreview.totalCost)}</span></div>
            <div className="flex justify-between text-slate-600"><span>Total NRV</span><span>{exact(nrvPreview.totalNRV)}</span></div>
            <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200">
              <span>Write-down required</span>
              <span className={nrvPreview.writeDown > 0 ? 'text-rose-700' : ''}>{exact(nrvPreview.writeDown)}</span>
            </div>
          </div>
          {nrvPreview.lines.some(l => l.shortfall > 0 && l.cost - l.shortfall > l.nrv - l.shortfall) && (
            <p className="text-[11px] leading-snug text-slate-500">
              Items already at or above NRV are left untouched: IAS 2.29 does not allow a write-down on one item to be
              offset by an unrealised gain on another.
            </p>
          )}

          <button
            type="button"
            disabled={busy === 'nrv' || !nrvPreview.isImpaired || closed}
            onClick={() =>
              act('nrv', async () => {
                const draft = buildWriteDownJournal(nrvPreview, {
                  inventoryAccount: ACCT.INVENTORY,
                  expenseAccount: ACCT.IMPAIRMENT_EXPENSE,
                  date: fiscalYearEnd,
                  reference: `NRV-${year}`,
                  description: 'Inventory written down to net realisable value'
                });
                if (!draft) return;
                await onPostJournal(draft);
                setNrvRows([{ name: '', cost: '', nrv: '' }]);
              })
            }
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50"
          >
            {busy === 'nrv' ? 'Posting…' : `Write down inventory (${exact(inventoryBalance)} on hand)`}
          </button>
        </Card>

        {/* ---------------- IAS 37 provisions ---------------- */}
        <Card title="Provision at present value" standard="IAS 37.45 — discount, then unwind" icon={Calculator}>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Expected outflow">
              <input type="number" min={0} step="0.01" value={provAmount} onChange={e => setProvAmount(e.target.value)} className={input} placeholder="0.00" />
            </Field>
            <Field label="Discount rate (%)">
              <input type="number" min={0} max={100} step="0.1" value={provRate} onChange={e => setProvRate(e.target.value)} className={input} />
            </Field>
            <Field label="Years to settle">
              <input type="number" min={1} max={50} value={provYears} onChange={e => setProvYears(e.target.value)} className={input} />
            </Field>
          </div>
          <Field label="Charge to expense account">
            <select value={provExpense} onChange={e => setProvExpense(e.target.value)} className={input}>
              {expenseAccounts.map(a => (
                <option key={a.code} value={a.code}>{a.code} · {a.name}</option>
              ))}
            </select>
          </Field>

          {provision && (
            <>
              <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 space-y-1 tabular-nums">
                <div className="flex justify-between text-slate-600"><span>Recognised at present value</span><span>{exact(provision.presentValue)}</span></div>
                <div className="flex justify-between text-slate-600"><span>Expected cash outflow</span><span>{exact(provision.expectedOutflow)}</span></div>
                <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200">
                  <span>Unwinding of discount (finance cost)</span><span>{exact(provision.totalInterest)}</span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <table className="w-full text-[11px] tabular-nums">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="text-left font-semibold px-2.5 py-1.5">Year</th>
                      <th className="text-right font-semibold px-2.5 py-1.5">Carried at</th>
                      <th className="text-right font-semibold px-2.5 py-1.5">Interest</th>
                      <th className="text-right font-semibold px-2.5 py-1.5">Closing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {provision.schedule.map(row => (
                      <tr key={row.year} className="border-t border-slate-100">
                        <td className="px-2.5 py-1.5 text-slate-700">{row.year}</td>
                        <td className="px-2.5 py-1.5 text-right text-slate-700">{exact(row.openingPV)}</td>
                        <td className="px-2.5 py-1.5 text-right text-slate-700">{exact(row.interest)}</td>
                        <td className="px-2.5 py-1.5 text-right text-slate-700">{exact(row.closingPV)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {provisionAccount ? (
            <button
              type="button"
              disabled={busy === 'prov' || !provision || closed}
              onClick={() =>
                act('prov', async () => {
                  if (!provision) return;
                  await onPostJournal({
                    reference: `PROV-${year}`,
                    date: fiscalYearEnd,
                    description: `Provision recognised at present value of ${exact(provision.presentValue)}`,
                    lines: [
                      { accountCode: provExpense, debit: provision.presentValue, credit: 0 },
                      { accountCode: provisionAccount.code, debit: 0, credit: provision.presentValue }
                    ]
                  });
                })
              }
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50"
            >
              {busy === 'prov' ? 'Posting…' : `Post provision to ${provisionAccount.code} · ${provisionAccount.name}`}
            </button>
          ) : (
            <p className="text-[11px] leading-snug text-slate-500">
              {`This company's chart has no provision account (2200), so the discounting is shown as a measurement tool only.`}
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
