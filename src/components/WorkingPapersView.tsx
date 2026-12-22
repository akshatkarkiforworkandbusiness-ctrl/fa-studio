'use client';

import React, { useMemo, useState } from 'react';
import { FileCheck2, Check, X } from 'lucide-react';
import type { ComputedAccount, FinancialStatements } from '@/lib/accounting-engine';
import { buildWorkingPapers } from '@/lib/working-papers';
import type { LeadLine, Tickmark } from '@/lib/working-papers';

/**
 * The working-paper set: tie-outs, trial balance, and a lead schedule that
 * names the accounts behind every statement line.
 *
 * Nothing here is asserted by hand. `buildWorkingPapers` recomputes each
 * figure from the ledger and then checks it against what the statement
 * reports, so the tickmarks are earned rather than decorative — a line that
 * does not tie shows up in the checks panel in red instead of quietly
 * agreeing with itself.
 */

const money = (n: number) => {
  const abs = Math.abs(Math.round(n * 100) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return n < 0 ? `(${abs})` : abs;
};

const TICKS: Record<Tickmark, { title: string; cls: string }> = {
  T: { title: 'Agreed to trial balance', cls: 'bg-sky-100 text-sky-800 ring-sky-200' },
  F: { title: 'Footed — the components were added up', cls: 'bg-violet-100 text-violet-800 ring-violet-200' },
  X: { title: 'Cross-referenced to other working papers', cls: 'bg-amber-100 text-amber-800 ring-amber-200' }
};

type Sheet = 'TB' | 'P&L' | 'SOFP';

interface WorkingPapersViewProps {
  companyName: string;
  /** The reporting ledger — the same one the statements are struck from. */
  ledger: Record<string, ComputedAccount>;
  statements: FinancialStatements;
}

function Tick({ tick }: { tick: Tickmark }) {
  const t = TICKS[tick];
  return (
    <span
      title={t.title}
      className={`inline-flex h-4 w-4 items-center justify-center rounded text-[9px] font-extrabold ring-1 ${t.cls}`}
    >
      {tick}
    </span>
  );
}

function LeadRow({ line, byRef }: { line: LeadLine; byRef: Map<string, LeadLine> }) {
  return (
    <li className="border-b border-slate-100 last:border-b-0">
      <div className="flex items-start gap-3 px-4 py-3">
        <span className="w-12 shrink-0 pt-0.5 text-[11px] font-bold tabular-nums text-brand-700">{line.ref}</span>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-xs font-bold text-slate-900">{line.label}</div>

          {line.accounts.length > 0 && (
            <ul className="space-y-0.5">
              {line.accounts.map((a, i) => (
                <li key={a.code} className="flex justify-between gap-3 text-[11px] text-slate-600">
                  <span className="min-w-0 truncate">
                    <span className="font-semibold text-slate-700">{a.code}</span> {a.name}
                    {line.tbRefs[i] && (
                      <span className="ml-1.5 font-medium text-slate-400">→ {line.tbRefs[i]}</span>
                    )}
                  </span>
                  <span className="shrink-0 tabular-nums">{money(a.amount)}</span>
                </li>
              ))}
            </ul>
          )}

          {line.footing.length > 0 && (
            <ul className="space-y-0.5">
              {line.footing.map(f => {
                const component = byRef.get(f.ref);
                return (
                  <li key={f.ref} className="flex justify-between gap-3 text-[11px] text-slate-600">
                    <span className="min-w-0 truncate">
                      <span className="font-semibold text-slate-700">{f.sign > 0 ? '+' : '−'} {f.ref}</span>{' '}
                      {component?.label ?? 'unknown line'}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {money(f.sign * (component?.reported ?? 0))}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="shrink-0 space-y-1 text-right">
          <div className="text-xs font-bold tabular-nums text-slate-900">{money(line.reported)}</div>
          <div className="flex justify-end gap-1">
            {line.ticks.map(t => <Tick key={t} tick={t} />)}
          </div>
        </div>
      </div>
    </li>
  );
}

export function WorkingPapersView({ companyName, ledger, statements }: WorkingPapersViewProps) {
  const [sheet, setSheet] = useState<Sheet>('TB');

  const wp = useMemo(() => buildWorkingPapers(ledger, statements), [ledger, statements]);
  const byRef = useMemo(() => new Map(wp.lines.map(l => [l.ref, l])), [wp]);

  const lines = wp.lines.filter(l => l.statement === sheet);
  const failed = wp.checks.filter(c => !c.ok);

  const tabs: Array<{ id: Sheet; label: string; count: number }> = [
    { id: 'TB', label: 'Trial balance', count: wp.trialBalance.rows.length },
    { id: 'P&L', label: 'Profit or loss', count: wp.lines.filter(l => l.statement === 'P&L').length },
    { id: 'SOFP', label: 'Financial position', count: wp.lines.filter(l => l.statement === 'SOFP').length }
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Working Papers</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-600">
            {companyName} — the trial balance, a lead schedule behind every line of the statements, and
            the tie-outs that prove the three agree. Struck before closing entries, so it is the same
            view the statements are built from.
          </p>
        </div>
      </div>

      {/* The proof. Everything below is only trustworthy because of this. */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">Tie-outs</h3>
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
              failed.length === 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
            }`}
          >
            {wp.checks.length - failed.length} / {wp.checks.length} passed
          </span>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {wp.checks.map(c => (
            <div
              key={c.ref}
              className={`rounded-xl border p-3 ${
                c.ok ? 'border-emerald-200 bg-emerald-50/60' : 'border-rose-300 bg-rose-50'
              }`}
            >
              <div className="flex items-start gap-2">
                <span
                  className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                    c.ok ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
                  }`}
                >
                  {c.ok ? <Check className="h-3 w-3" aria-hidden="true" /> : <X className="h-3 w-3" aria-hidden="true" />}
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-slate-500">{c.ref}</div>
                  <div className="text-xs font-semibold text-slate-900">{c.label}</div>
                  <p className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-600">{c.detail}</p>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Tickmarks</span>
          {(Object.keys(TICKS) as Tickmark[]).map(t => (
            <span key={t} className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
              <Tick tick={t} /> {TICKS[t].title}
            </span>
          ))}
        </div>
      </section>

      {/* Sheets */}
      <div className="inline-flex rounded-xl bg-slate-200/70 p-1">
        {tabs.map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSheet(t.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              sheet === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {t.label} ({t.count})
          </button>
        ))}
      </div>

      {sheet === 'TB' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="border-b border-slate-200 px-4 py-3">
            <h3 className="text-sm font-bold text-slate-900">Trial balance</h3>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Every account on the reporting ledger, with the cross-reference the lead schedule points at.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2 text-left font-bold">Ref</th>
                  <th className="px-2 py-2 text-left font-bold">Code</th>
                  <th className="px-2 py-2 text-left font-bold">Account</th>
                  <th className="px-2 py-2 text-right font-bold">Debit</th>
                  <th className="px-4 py-2 text-right font-bold">Credit</th>
                </tr>
              </thead>
              <tbody>
                {wp.trialBalance.rows.map(r => {
                  const nil = r.dr === 0 && r.cr === 0;
                  return (
                    <tr key={r.code} className={`border-b border-slate-100 ${nil ? 'text-slate-400' : 'text-slate-700'}`}>
                      <td className="px-4 py-1.5 font-medium tabular-nums text-brand-700">{r.ref}</td>
                      <td className="px-2 py-1.5 font-semibold tabular-nums">{r.code}</td>
                      <td className="px-2 py-1.5">{r.name}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{r.dr ? money(r.dr) : '—'}</td>
                      <td className="px-4 py-1.5 text-right tabular-nums">{r.cr ? money(r.cr) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50 text-xs font-bold text-slate-900">
                  <td className="px-4 py-2.5" colSpan={3}>Total</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{money(wp.trialBalance.totalDr)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{money(wp.trialBalance.totalCr)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {sheet !== 'TB' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="border-b border-slate-200 px-4 py-3">
            <h3 className="text-sm font-bold text-slate-900">
              {sheet === 'P&L' ? 'Profit or loss' : 'Statement of financial position'} — lead schedule
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Each line shows what it is built from: the accounts and their trial-balance references, or
              the other working papers it foots.
            </p>
          </div>
          <ul>
            {lines.map(line => (
              <LeadRow key={line.ref} line={line} byRef={byRef} />
            ))}
          </ul>
          <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-600">
            <FileCheck2 className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            {lines.length} line{lines.length === 1 ? '' : 's'} — every one agrees with the statement it
            documents, or it appears in the tie-outs above in red.
          </div>
        </div>
      )}
    </div>
  );
}
