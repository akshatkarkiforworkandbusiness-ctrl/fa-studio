'use client';

import React, { useMemo, useState } from 'react';
import { Receipt, Plus, Trash2, Play, Check, AlertTriangle } from 'lucide-react';
import type { AccountDef, JournalLineInput } from '@/lib/accounting-engine';
import {
  allocateTransactionPrice,
  buildRevenueReleaseJournal,
  buildRevenueSchedule,
  buildSchedulePeriods,
  computeTransactionPrice,
  monthLabels,
  type AllocatedObligation,
  type RevenueScheduleRow,
  type SatisfactionMethod
} from '@/lib/ifrs15';

interface RevenueContractViewProps {
  accounts: AccountDef[];
  onPostJournal: (payload: {
    reference: string;
    date: string;
    description: string;
    lines: JournalLineInput[];
  }) => Promise<void>;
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
      <div className="flex items-start gap-2.5 pb-3 mb-3 border-b border-slate-100">
        <span className="mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-lg bg-brand-50 text-brand-700 shrink-0">
          <Icon className="w-4 h-4" aria-hidden="true" />
        </span>
        <div>
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          <p className="text-[11px] text-slate-500">{standard}</p>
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

let obligationSeq = 3;

const DEFAULT_OBLIGATIONS: Array<{
  id: string;
  description: string;
  standaloneSellingPrice: number;
  satisfactionMethod: SatisfactionMethod;
}> = [
  {
    id: 'po-1',
    description: 'Platform licence, 12 months',
    standaloneSellingPrice: 24000,
    satisfactionMethod: 'OVER_TIME'
  },
  {
    id: 'po-2',
    description: 'Implementation & onboarding',
    standaloneSellingPrice: 6000,
    satisfactionMethod: 'AT_POINT'
  },
  {
    id: 'po-3',
    description: 'Premium support, 12 months',
    standaloneSellingPrice: 10000,
    satisfactionMethod: 'OVER_TIME'
  }
];

export function RevenueContractView({ accounts, onPostJournal }: RevenueContractViewProps) {
  const [contractRef, setContractRef] = useState('CT-2026-014');
  const [customer, setCustomer] = useState('Northstar FinTech Corp');
  const [fixedConsideration, setFixedConsideration] = useState('36000');
  const [variableConsideration, setVariableConsideration] = useState('0');
  const [constraintPercent, setConstraintPercent] = useState('100');
  const [financingComponent, setFinancingComponent] = useState('0');
  const [obligations, setObligations] = useState(DEFAULT_OBLIGATIONS);
  const [selectedId, setSelectedId] = useState('po-1');
  const [periodCount, setPeriodCount] = useState('12');
  const [startMonth, setStartMonth] = useState('2026-01');

  const liabilityAccounts = useMemo(
    () => accounts.filter(a => a.category === 'Liability'),
    [accounts]
  );
  const incomeAccounts = useMemo(() => accounts.filter(a => a.category === 'Income'), [accounts]);

  const [liabilityAccount, setLiabilityAccount] = useState(
    accounts.find(a => a.code === '2120')?.code ?? liabilityAccounts[0]?.code ?? ''
  );
  const [revenueAccount, setRevenueAccount] = useState(
    accounts.find(a => a.code === '4000')?.code ?? incomeAccounts[0]?.code ?? ''
  );

  const [busyPeriod, setBusyPeriod] = useState<number | null>(null);
  const [posted, setPosted] = useState<Record<number, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  const num = (raw: string) => {
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  };

  // The whole model is derived, never typed in twice: change the contract and
  // the transaction price, the allocation and every schedule row move with it.
  const model = useMemo(() => {
    try {
      const price = computeTransactionPrice({
        contractRef,
        customer,
        fixedConsideration: num(fixedConsideration),
        variableConsideration: num(variableConsideration),
        variableConstraintPercent: num(constraintPercent),
        financingComponent: num(financingComponent),
        obligations
      });
      const allocation = allocateTransactionPrice(price.transactionPrice, obligations);
      const selected =
        allocation.obligations.find(o => o.id === selectedId) ?? allocation.obligations[0];
      const count = Math.max(1, Math.min(120, Math.round(num(periodCount)) || 1));
      const labels = monthLabels(startMonth, count);
      const schedule = selected
        ? buildRevenueSchedule(selected, buildSchedulePeriods(selected, count, i => labels[i - 1]))
        : [];
      return { price, allocation, selected, schedule, error: null as string | null };
    } catch (e) {
      return {
        price: null,
        allocation: null,
        selected: null as AllocatedObligation | null,
        schedule: [] as RevenueScheduleRow[],
        error: e instanceof Error ? e.message : 'The contract could not be evaluated.'
      };
    }
  }, [
    contractRef,
    customer,
    fixedConsideration,
    variableConsideration,
    constraintPercent,
    financingComponent,
    obligations,
    selectedId,
    periodCount,
    startMonth
  ]);

  const schedule = model.schedule;

  function addObligation() {
    obligationSeq += 1;
    setObligations(prev => [
      ...prev,
      {
        id: `po-${obligationSeq}`,
        description: 'New performance obligation',
        standaloneSellingPrice: 0,
        satisfactionMethod: 'OVER_TIME'
      }
    ]);
  }

  function removeObligation(id: string) {
    setObligations(prev => (prev.length > 1 ? prev.filter(o => o.id !== id) : prev));
  }

  function updateObligation(id: string, patch: Partial<(typeof obligations)[number]>) {
    setObligations(prev => prev.map(o => (o.id === id ? { ...o, ...patch } : o)));
  }

  async function postPeriod(row: RevenueScheduleRow) {
    if (!model.selected) return;
    setBusyPeriod(row.period);
    setError(null);
    try {
      const journal = buildRevenueReleaseJournal({
        reference: `REV-${contractRef}-P${row.period}`.slice(0, 40),
        date: '2025-12-31',
        contractRef,
        customer,
        obligationDescription: model.selected.description,
        row,
        liabilityAccount,
        revenueAccount
      });
      if (!journal) throw new Error('There is no revenue to recognise in that period.');
      await onPostJournal(journal);
      setPosted(prev => ({ ...prev, [row.period]: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The revenue could not be posted.');
    } finally {
      setBusyPeriod(null);
    }
  }

  const hasSchedule = schedule.length > 0;

  return (
    <div className="space-y-4">
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-lg bg-brand-50 text-brand-700 shrink-0">
            <Receipt className="w-4 h-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-base font-bold text-slate-900">IFRS 15 — Revenue from Contracts</h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
              Steps 2 to 5 of the five-step model. Set the contract once and the transaction price,
              the allocation and every schedule row are computed from it — no release amount is typed
              in twice. A fixed figure on a worksheet and a figure in the ledger drift apart; this
              cannot.
            </p>
          </div>
        </div>
      </header>

      {model.error && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>{model.error}</span>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Step 3 — Determine the transaction price" standard="IFRS 15.47–65" icon={Receipt}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Contract reference">
              <input className={input} value={contractRef} onChange={e => setContractRef(e.target.value)} />
            </Field>
            <Field label="Customer">
              <input className={input} value={customer} onChange={e => setCustomer(e.target.value)} />
            </Field>
            <Field label="Fixed consideration">
              <input
                className={input}
                inputMode="decimal"
                value={fixedConsideration}
                onChange={e => setFixedConsideration(e.target.value)}
              />
            </Field>
            <Field label="Variable consideration (rebates, bonuses)">
              <input
                className={input}
                inputMode="decimal"
                value={variableConsideration}
                onChange={e => setVariableConsideration(e.target.value)}
              />
            </Field>
            <Field label="Constraint on variable consideration (%)">
              <input
                className={input}
                inputMode="numeric"
                value={constraintPercent}
                onChange={e => setConstraintPercent(e.target.value)}
              />
            </Field>
            <Field label="Financing adjustment (IFRS 15.60)">
              <input
                className={input}
                inputMode="decimal"
                value={financingComponent}
                onChange={e => setFinancingComponent(e.target.value)}
              />
            </Field>
          </div>

          <dl className="rounded-xl border border-slate-200 divide-y divide-slate-100">
            {[
              ['Fixed consideration', model.price?.fixedConsideration ?? 0],
              ['Variable included after the constraint', model.price?.variableConsiderationIncluded ?? 0],
              ['Variable excluded until it resolves', model.price?.variableConsiderationExcluded ?? 0],
              ['Financing adjustment', model.price?.financingComponent ?? 0]
            ].map(([label, value]) => (
              <div key={label as string} className="flex items-center justify-between px-3 py-2">
                <dt className="text-[11px] text-slate-600">{label}</dt>
                <dd className="text-xs font-semibold tabular-nums">{fmt(value as number)}</dd>
              </div>
            ))}
            <div className="flex items-center justify-between px-3 py-2 bg-brand-50">
              <dt className="text-[11px] font-bold text-brand-900">Transaction price</dt>
              <dd className="text-sm font-bold tabular-nums text-brand-900">
                {fmt(model.price?.transactionPrice ?? 0)}
              </dd>
            </div>
          </dl>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            IFRS 15.56 — variable consideration is included only to the extent it is highly probable
            it will not reverse. Lower the constraint percentage to leave part of it out until the
            uncertainty resolves.
          </p>
        </Card>

        <Card title="Step 2 — Identify performance obligations" standard="IFRS 15.22–30" icon={Plus}>
          <div className="space-y-2">
            {obligations.map(o => (
              <div key={o.id} className="rounded-xl border border-slate-200 p-2.5 space-y-2">
                <div className="flex items-start gap-2">
                  <input
                    className={`${input} flex-1`}
                    value={o.description}
                    onChange={e => updateObligation(o.id, { description: e.target.value })}
                    aria-label="Performance obligation description"
                  />
                  <button
                    type="button"
                    onClick={() => removeObligation(o.id)}
                    disabled={obligations.length <= 1}
                    className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:text-red-600 hover:border-red-200 disabled:opacity-40"
                    aria-label={`Remove ${o.description}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    className={input}
                    inputMode="decimal"
                    value={o.standaloneSellingPrice}
                    onChange={e => updateObligation(o.id, { standaloneSellingPrice: Number(e.target.value) || 0 })}
                    aria-label="Standalone selling price"
                  />
                  <select
                    className={input}
                    value={o.satisfactionMethod}
                    onChange={e =>
                      updateObligation(o.id, { satisfactionMethod: e.target.value as SatisfactionMethod })
                    }
                    aria-label="How the obligation is satisfied"
                  >
                    <option value="OVER_TIME">Satisfied over time</option>
                    <option value="AT_POINT">Satisfied at a point in time</option>
                  </select>
                </div>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={addObligation}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add obligation
          </button>
        </Card>
      </div>

      <Card
        title="Step 4 — Allocate on a relative standalone-selling-price basis"
        standard="IFRS 15.73–76"
        icon={Receipt}
      >
        {model.allocation ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-semibold">Performance obligation</th>
                  <th className="py-2 pr-3 font-semibold text-right">Standalone price</th>
                  <th className="py-2 pr-3 font-semibold text-right">Share</th>
                  <th className="py-2 pr-3 font-semibold text-right">Allocated price</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {model.allocation.obligations.map(o => (
                  <tr key={o.id}>
                    <td className="py-2 pr-3">
                      <span className="font-medium text-slate-800">{o.description}</span>
                      <span className="ml-2 text-[11px] text-slate-500">
                        {o.satisfactionMethod === 'OVER_TIME' ? 'over time' : 'point in time'}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{exact(o.standaloneSellingPrice)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {((o.standaloneSellingPrice / model.allocation.totalStandaloneSellingPrice) * 100).toFixed(1)}%
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums font-semibold">{exact(o.allocatedPrice)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300">
                  <td className="py-2 pr-3 font-bold">Total</td>
                  <td className="py-2 pr-3 text-right tabular-nums font-bold">
                    {exact(model.allocation.totalStandaloneSellingPrice)}
                  </td>
                  <td />
                  <td className="py-2 pr-3 text-right tabular-nums font-bold">
                    {exact(model.allocation.transactionPrice)}
                  </td>
                </tr>
              </tfoot>
            </table>
            <p className="pt-2 text-[11px] text-slate-500">
              A discount is allocated in proportion to the standalone prices — not to whichever
              obligation the contract happens to list first. The exception in IFRS 15.81–83 applies
              only where observable evidence shows the entire discount belongs to one or more, but not
              all, of the obligations: the entity regularly sells each item separately, regularly
              sells a bundle of some of them at a discount, and the discount on that bundle is
              substantially the same as the discount in this contract (IFRS 15.82). Where all three
              hold, the discount goes entirely to those obligations, and IFRS 15.83 then requires it
              to be allocated before the residual approach in IFRS 15.79(c) is used. Rounding of{' '}
              {exact(Math.abs(model.allocation.roundingDifference))} sits on the largest obligation so
              the allocation sums to the transaction price exactly.
            </p>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Nothing to allocate yet.</p>
        )}
      </Card>

      <Card title="Step 5 — Recognise revenue as the obligation is satisfied" standard="IFRS 15.31–45" icon={Play}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Obligation">
            <select
              className={input}
              value={model.selected?.id ?? ''}
              onChange={e => {
                setSelectedId(e.target.value);
                setPosted({});
              }}
              aria-label="Performance obligation to schedule"
            >
              {model.allocation?.obligations.map(o => (
                <option key={o.id} value={o.id}>
                  {o.description}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Periods">
            <input
              className={input}
              inputMode="numeric"
              value={periodCount}
              onChange={e => {
                setPeriodCount(e.target.value);
                setPosted({});
              }}
            />
          </Field>
          <Field label="First month (YYYY-MM)">
            <input
              className={input}
              value={startMonth}
              onChange={e => {
                setStartMonth(e.target.value);
                setPosted({});
              }}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Contract liability account">
            <select
              className={input}
              value={liabilityAccount}
              onChange={e => setLiabilityAccount(e.target.value)}
              aria-label="Contract liability account"
            >
              {liabilityAccounts.map(a => (
                <option key={a.code} value={a.code}>
                  {a.code} — {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Revenue account">
            <select
              className={input}
              value={revenueAccount}
              onChange={e => setRevenueAccount(e.target.value)}
              aria-label="Revenue account"
            >
              {incomeAccounts.map(a => (
                <option key={a.code} value={a.code}>
                  {a.code} — {a.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {hasSchedule ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-semibold">Period</th>
                  <th className="py-2 pr-3 font-semibold text-right">Recognised</th>
                  <th className="py-2 pr-3 font-semibold text-right">Cumulative</th>
                  <th className="py-2 pr-3 font-semibold text-right">Contract liability</th>
                  <th className="py-2 pr-3 font-semibold text-right">Posting</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {schedule.map(row => (
                  <tr key={row.period} className={posted[row.period] ? 'bg-emerald-50/60' : undefined}>
                    <td className="py-2 pr-3 font-medium text-slate-700">{row.label}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{exact(row.recognised)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{exact(row.cumulativeRecognised)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-slate-500">
                      {exact(row.contractLiability)}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      <button
                        type="button"
                        onClick={() => postPeriod(row)}
                        disabled={busyPeriod !== null || row.recognised <= 0}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-white disabled:opacity-40"
                      >
                        {posted[row.period] ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" /> Posted
                          </>
                        ) : busyPeriod === row.period ? (
                          'Posting…'
                        ) : (
                          <>
                            <Play className="w-3 h-3" aria-hidden="true" /> Post
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Add a performance obligation to build a schedule.</p>
        )}

        <p className="text-[11px] text-slate-500 leading-relaxed">
          Each row posts{' '}
          <span className="font-semibold text-slate-700">Dr contract liability / Cr revenue</span>{' '}
          for exactly that period&apos;s slice. An obligation satisfied at a point in time recognises
          nothing until control transfers, then everything at once — a straight-line curve over it
          would recognise revenue the entity has not earned.
        </p>
      </Card>
    </div>
  );
}
