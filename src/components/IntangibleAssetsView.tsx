'use client';

import React, { useMemo, useState } from 'react';
import { Lightbulb, Check, X, AlertTriangle, Calculator, Play } from 'lucide-react';
import type { AccountDef, JournalLineInput } from '@/lib/accounting-engine';
import {
  DEVELOPMENT_CRITERIA,
  buildAmortisationJournal,
  buildDevelopmentCapitalisationJournal,
  buildDevelopmentExpenseJournal,
  computeAmortisation,
  evaluateDevelopmentGate,
  splitResearchDevelopment,
  type DevelopmentCriterionId,
  type ExpenditurePhase
} from '@/lib/ias38';

interface IntangibleAssetsViewProps {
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

const ALL_YES: Record<DevelopmentCriterionId, boolean> = {
  technicalFeasibility: true,
  intentionToComplete: true,
  abilityToUseOrSell: true,
  futureBenefits: true,
  resourcesAvailable: true,
  reliableMeasurement: true
};

export function IntangibleAssetsView({ accounts, onPostJournal }: IntangibleAssetsViewProps) {
  const [phase, setPhase] = useState<ExpenditurePhase>('DEVELOPMENT');
  const [expenditure, setExpenditure] = useState('48000');
  const [answers, setAnswers] = useState<Record<DevelopmentCriterionId, boolean>>({ ...ALL_YES });

  const assetAccounts = useMemo(
    () => accounts.filter(a => a.category === 'Asset' && a.subtype !== 'NCA_Contra'),
    [accounts]
  );
  const accumAccounts = useMemo(
    () => accounts.filter(a => a.subtype === 'NCA_Contra'),
    [accounts]
  );
  const expenseAccounts = useMemo(
    () => accounts.filter(a => a.category === 'Expense' && a.subtype !== 'TAX'),
    [accounts]
  );
  const fundingAccounts = useMemo(
    () => accounts.filter(a => a.category === 'Asset' && a.code === '1200' || a.category === 'Liability'),
    [accounts]
  );

  const [assetAccount, setAssetAccount] = useState(
    accounts.find(a => a.code === '1120')?.code ?? assetAccounts[0]?.code ?? ''
  );
  const [accumAccount, setAccumAccount] = useState(
    accounts.find(a => a.code === '1130')?.code ?? accumAccounts[0]?.code ?? ''
  );
  const [expenseAccount, setExpenseAccount] = useState(
    accounts.find(a => a.code === '5300')?.code ?? expenseAccounts[0]?.code ?? ''
  );
  const [fundingAccount, setFundingAccount] = useState(
    accounts.find(a => a.code === '1200')?.code ?? fundingAccounts[0]?.code ?? ''
  );

  // ---- amortisation ----
  const [amortCost, setAmortCost] = useState('90000');
  const [amortResidual, setAmortResidual] = useState('0');
  const [amortLife, setAmortLife] = useState('5');
  const [amortElapsed, setAmortElapsed] = useState('3');

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, boolean>>({});

  const num = (raw: string) => {
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  };

  const gate = evaluateDevelopmentGate(answers);
  const split = splitResearchDevelopment(phase, num(expenditure), phase === 'DEVELOPMENT' ? gate : undefined);

  const amortisation = useMemo(() => {
    try {
      return {
        result: computeAmortisation({
          cost: num(amortCost),
          residualValue: num(amortResidual),
          usefulLifeYears: num(amortLife),
          periodsElapsed: num(amortElapsed),
          reviewAtYearEnd: true
        }),
        error: null as string | null
      };
    } catch (e) {
      return { result: null, error: e instanceof Error ? e.message : 'Cannot compute amortisation.' };
    }
  }, [amortCost, amortResidual, amortLife, amortElapsed]);

  async function post(key: string, build: () => Parameters<typeof onPostJournal>[0] | null) {
    setBusy(key);
    setError(null);
    try {
      const journal = build();
      if (!journal) throw new Error('There is nothing to post for that entry.');
      await onPostJournal(journal);
      setDone(prev => ({ ...prev, [key]: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The journal could not be posted.');
    } finally {
      setBusy(null);
    }
  }

  const date = '2025-12-31';

  return (
    <div className="space-y-4">
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-lg bg-brand-50 text-brand-700 shrink-0">
            <Lightbulb className="w-4 h-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-base font-bold text-slate-900">IAS 38 — Intangible Assets</h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
              Internally generated intangibles are the standard&apos;s hard case. Research is always
              expensed; development may be capitalised — but only while every one of the six criteria
              in IAS 38.57 is met. Five out of six is expensing, not a near miss.
            </p>
          </div>
        </div>
      </header>

      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Phase and expenditure" standard="IAS 38.54–55" icon={Lightbulb}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Phase">
              <select
                className={input}
                value={phase}
                onChange={e => setPhase(e.target.value as ExpenditurePhase)}
                aria-label="Expenditure phase"
              >
                <option value="RESEARCH">Research</option>
                <option value="DEVELOPMENT">Development</option>
              </select>
            </Field>
            <Field label="Expenditure in the period">
              <input
                className={input}
                inputMode="decimal"
                value={expenditure}
                onChange={e => setExpenditure(e.target.value)}
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Capitalise to (asset)">
              <select
                className={input}
                value={assetAccount}
                onChange={e => setAssetAccount(e.target.value)}
                aria-label="Intangible asset account"
              >
                {assetAccounts.map(a => (
                  <option key={a.code} value={a.code}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Credit (cash or payable)">
              <select
                className={input}
                value={fundingAccount}
                onChange={e => setFundingAccount(e.target.value)}
                aria-label="Funding account"
              >
                {fundingAccounts.map(a => (
                  <option key={a.code} value={a.code}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Expense to (research / failed gate)">
              <select
                className={input}
                value={expenseAccount}
                onChange={e => setExpenseAccount(e.target.value)}
                aria-label="Expense account"
              >
                {expenseAccounts.map(a => (
                  <option key={a.code} value={a.code}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div
            className={`rounded-xl border px-4 py-3 ${
              split.capitalised > 0
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : 'border-slate-300 bg-slate-50 text-slate-700'
            }`}
          >
            <p className="text-[11px] font-bold uppercase tracking-wide">
              {split.decision === 'CAPITALISE' ? 'Capitalise' : 'Expense to profit or loss'}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-x-6 gap-y-1 text-xs tabular-nums">
              <span>Capitalised: <strong>{fmt(split.capitalised)}</strong></span>
              <span>Expensed: <strong>{fmt(split.expensed)}</strong></span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed opacity-90">{split.basis}</p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy !== null || split.capitalised <= 0}
              onClick={() =>
                post('capitalise', () =>
                  buildDevelopmentCapitalisationJournal({
                    reference: 'IAS38-CAP',
                    date,
                    split,
                    assetAccount,
                    cashOrPayableAccount: fundingAccount
                  })
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              {done.capitalise ? 'Capitalised' : busy === 'capitalise' ? 'Posting…' : 'Post capitalisation'}
            </button>
            <button
              type="button"
              disabled={busy !== null || split.expensed <= 0}
              onClick={() =>
                post('expense', () =>
                  buildDevelopmentExpenseJournal({
                    reference: 'IAS38-EXP',
                    date,
                    split,
                    expenseAccount,
                    cashOrPayableAccount: fundingAccount
                  })
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              {done.expense ? 'Expensed' : busy === 'expense' ? 'Posting…' : 'Post expense'}
            </button>
          </div>
        </Card>

        <Card
          title="Step 5 — The six-criteria gate"
          standard="IAS 38.57(a)–(f)"
          icon={gate.allMet ? Check : AlertTriangle}
        >
          <p className="text-[11px] text-slate-500">
            {gate.metCount} of {gate.total} criteria met.
          </p>

          <ul className="space-y-2">
            {DEVELOPMENT_CRITERIA.map(criterion => {
              const met = answers[criterion.id];
              return (
                <li key={criterion.id}>
                  <label
                    className={`flex items-start gap-2.5 rounded-xl border p-2.5 cursor-pointer ${
                      met ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={met}
                      onChange={e => setAnswers(prev => ({ ...prev, [criterion.id]: e.target.checked }))}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-slate-800">
                        {criterion.ref} — {criterion.question}
                      </span>
                      <span className="block text-[11px] text-slate-500 leading-relaxed">
                        {criterion.hint}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          {!gate.allMet && gate.unmet.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-900">
              <p className="font-bold">
                Capitalisation blocked — {gate.unmet.length} unmet:
              </p>
              <ul className="mt-1 list-disc pl-4">
                {gate.unmet.map(u => (
                  <li key={u.id}>{u.ref}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </div>

      <Card title="Amortise the capitalised asset" standard="IAS 38.97 and 38.104" icon={Calculator}>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Cost">
            <input className={input} inputMode="decimal" value={amortCost} onChange={e => setAmortCost(e.target.value)} />
          </Field>
          <Field label="Residual value">
            <input
              className={input}
              inputMode="decimal"
              value={amortResidual}
              onChange={e => setAmortResidual(e.target.value)}
            />
          </Field>
          <Field label="Useful life (years)">
            <input className={input} inputMode="numeric" value={amortLife} onChange={e => setAmortLife(e.target.value)} />
          </Field>
          <Field label="Years elapsed">
            <input
              className={input}
              inputMode="numeric"
              value={amortElapsed}
              onChange={e => setAmortElapsed(e.target.value)}
            />
          </Field>
        </div>

        {amortisation.error ? (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-900">
            {amortisation.error}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Field label="Amortisation expense account">
                <select
                  className={input}
                  value={expenseAccount}
                  onChange={e => setExpenseAccount(e.target.value)}
                  aria-label="Amortisation expense account"
                >
                  {expenseAccounts.map(a => (
                    <option key={a.code} value={a.code}>
                      {a.code} — {a.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Accumulated amortisation account">
                <select
                  className={input}
                  value={accumAccount}
                  onChange={e => setAccumAccount(e.target.value)}
                  aria-label="Accumulated amortisation account"
                >
                  {accumAccounts.map(a => (
                    <option key={a.code} value={a.code}>
                      {a.code} — {a.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <dl className="rounded-xl border border-slate-200 divide-y divide-slate-100">
              {[
                ['Annual charge', amortisation.result?.annualCharge ?? 0],
                ['Accumulated amortisation', amortisation.result?.accumulatedAmortisation ?? 0],
                ['Carrying amount', amortisation.result?.carryingAmount ?? 0]
              ].map(([label, value]) => (
                <div key={label as string} className="flex items-center justify-between px-3 py-2">
                  <dt className="text-[11px] text-slate-600">{label}</dt>
                  <dd className="text-xs font-semibold tabular-nums">{exact(value as number)}</dd>
                </div>
              ))}
            </dl>

            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] text-slate-500 leading-relaxed">
                IAS 38.104 and 38.102 — review the useful life and residual value at every financial year end.
                A life kept for the sake of not revisiting it is not a review.
              </p>
              <button
                type="button"
                disabled={busy !== null || !amortisation.result}
                onClick={() =>
                  post('amortise', () =>
                    amortisation.result
                      ? buildAmortisationJournal({
                          reference: 'IAS38-AMORT',
                          date,
                          result: amortisation.result,
                          amortisationExpenseAccount: expenseAccount,
                          accumulatedAmortisationAccount: accumAccount
                        })
                      : null
                  )
                }
                className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-40"
              >
                <Calculator className="w-3.5 h-3.5" aria-hidden="true" />
                {done.amortise ? 'Posted' : busy === 'amortise' ? 'Posting…' : 'Post amortisation'}
              </button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
