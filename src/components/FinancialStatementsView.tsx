'use client';

import React, { useEffect, useState } from 'react';
import {
  earlyAdoptionNote,
  defaultPresentationFor,
  longDate,
  type CashFlowStatement,
  type FinancialStatements,
  type PresentationMode
} from '@/lib/accounting-engine';
import {
  RATIO_OPTIONS,
  RATIO_QUESTION,
  RISK_NOTE_MIN_LENGTH,
  type ResolvedStatementReview,
  type StatementReviewChecks,
  type StatementReviewEvidence,
  type StatementReviewStatus
} from '@/lib/statement-review';

const fmt = (n: number) => (n < 0 ? `($${Math.abs(Math.round(n)).toLocaleString('en-US')})` : `$${Math.round(n).toLocaleString('en-US')}`);

const STATUS_LABEL: Record<StatementReviewStatus, string> = {
  NOT_STARTED: 'Not started',
  VIEWED: 'Opened',
  DRAFTED: 'Drafted',
  SIGNED_OFF: 'Signed off',
  INVALIDATED: 'Reopened'
};

const STATUS_CLASS: Record<StatementReviewStatus, string> = {
  NOT_STARTED: 'bg-slate-100 text-slate-600',
  VIEWED: 'bg-sky-100 text-sky-800',
  DRAFTED: 'bg-amber-100 text-amber-800',
  SIGNED_OFF: 'bg-emerald-100 text-emerald-800',
  INVALIDATED: 'bg-rose-100 text-rose-800'
};

/** The three confirmations, in the language the close mission uses. */
const CONFIRMATIONS: Array<{ key: keyof StatementReviewChecks; label: string }> = [
  { key: 'equation', label: 'The statement of financial position balances — assets = liabilities + equity' },
  { key: 'captions', label: 'Revenue and expenses have landed in the right captions' },
  { key: 'completeness', label: 'Nothing obvious is missing from the pack' }
];

export function FinancialStatementsView({
  companyName,
  fiscalYearEnd,
  statements,
  cashFlow,
  review,
  onSubmit
}: {
  companyName: string;
  fiscalYearEnd: string;
  statements: FinancialStatements;
  cashFlow: CashFlowStatement;
  review: ResolvedStatementReview;
  onSubmit: (
    mode: 'draft' | 'sign-off',
    evidence: StatementReviewEvidence
  ) => Promise<{ ok: boolean; errors?: string[] }>;
}) {
  // The default follows the reporting period, not the syllabus: a year
  // ended in 2025 opens on IAS 1, a year the standard applies to opens on
  // IFRS 18. A company with a different year end takes its own default;
  // the same period keeps whatever view the student picked.
  const [mode, setMode] = useState<PresentationMode>(defaultPresentationFor(fiscalYearEnd));
  useEffect(() => {
    setMode(defaultPresentationFor(fiscalYearEnd));
  }, [fiscalYearEnd]);
  const disclosure = earlyAdoptionNote(fiscalYearEnd, mode);
  // Seeded from whatever was last saved, so a reopened review comes back
  // with the student's own evidence rather than a blank form.
  const [checks, setChecks] = useState<StatementReviewChecks>(
    () => review.checks ?? { equation: false, captions: false, completeness: false }
  );
  const [ratioAnswer, setRatioAnswer] = useState(() => review.ratioAnswer ?? '');
  const [riskNote, setRiskNote] = useState(() => review.riskNote ?? '');
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const signed = review.status === 'SIGNED_OFF';

  async function submit(kind: 'draft' | 'sign-off') {
    setSaving(true);
    const result = await onSubmit(kind, { checks, ratioAnswer, riskNote });
    setSaving(false);
    setErrors(result.ok ? [] : result.errors ?? ['The sign-off could not be saved.']);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Live Financial Statements &amp; Ratios</h2>
          <p className="text-sm text-slate-600 mt-1">{companyName} — Toggle between the IAS 1 presentation and the IFRS 18 Operating / Investing / Financing categories the syllabus examines. For a year ended before 1 January 2027, IFRS 18 is early adoption — the pack says so.</p>
        </div>
        <div className="inline-flex rounded-xl bg-slate-200/70 p-1">
          <button type="button" onClick={() => setMode('ias1')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${mode === 'ias1' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}>IAS 1</button>
          <button type="button" onClick={() => setMode('ifrs18')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${mode === 'ifrs18' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}>IFRS 18 (2027)</button>
        </div>
      </div>

      {disclosure && (
        <div
          data-testid="early-adoption-note"
          className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900 space-y-1"
        >
          <p className="font-bold uppercase tracking-[0.08em] text-[11px] text-amber-700">
            IFRS 18 early-adoption presentation (illustrative)
          </p>
          <p>{disclosure}</p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* P&L */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-2 text-xs tabular-nums">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Statement of Profit or Loss</h3>
              <p className="text-[11px] text-slate-500">Year ended {longDate(fiscalYearEnd)}</p>
            </div>
            <span className="px-2.5 py-0.5 rounded-full bg-brand-50 text-brand-800 font-bold">
              {mode === 'ifrs18' ? (disclosure ? 'IFRS 18 · early adoption' : 'IFRS 18') : 'IAS 1'}
            </span>
          </div>

          {mode === 'ifrs18' && <div className="text-[11px] font-bold uppercase text-brand-700 pt-1">Operating Category</div>}
          <div className="flex justify-between"><span>Revenue</span><span>{fmt(statements.revenue)}</span></div>
          <div className="flex justify-between"><span>Cost of Sales</span><span>{fmt(-statements.cos)}</span></div>
          <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200"><span>Gross Profit</span><span>{fmt(statements.grossProfit)}</span></div>

          {statements.operatingExpenses.map(e => (
            <div key={e.code} className="flex justify-between pl-4 text-slate-600"><span>{e.name}</span><span>{fmt(-e.amount)}</span></div>
          ))}
          {/* IFRS 18.52 puts a disposal gain in the operating category —
              there is no "other income and expenses" category to put it in —
              and below gross profit, so it never inflates that subtotal. */}
          <div className="flex justify-between pl-4 text-slate-600">
            <span>Gain / (Loss) on Disposal of Assets</span><span>{fmt(statements.otherIncome)}</span>
          </div>
          <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200">
            <span>{mode === 'ifrs18' ? 'Operating Profit (IFRS 18 Subtotal)' : 'Profit from Operations'}</span>
            <span>{fmt(statements.operatingProfit)}</span>
          </div>

          {mode === 'ifrs18' && <div className="text-[11px] font-bold uppercase text-sky-700 pt-2">Investing Category</div>}
          <div className="flex justify-between pl-4 text-slate-600"><span>Investment / Interest Income</span><span>{fmt(statements.investIncome)}</span></div>
          {mode === 'ifrs18' && (
            <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200">
              <span>Profit Before Financing &amp; Income Taxes</span><span>{fmt(statements.profitBeforeFinancing)}</span>
            </div>
          )}

          {mode === 'ifrs18' && <div className="text-[11px] font-bold uppercase text-amber-700 pt-2">Financing Category</div>}
          <div className="flex justify-between pl-4 text-slate-600"><span>Finance Costs</span><span>{fmt(-statements.financeCosts)}</span></div>

          <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200">
            <span>Profit Before Income Taxes</span><span>{fmt(statements.profitBeforeIncomeTax)}</span>
          </div>

          {mode === 'ifrs18' && <div className="text-[11px] font-bold uppercase text-purple-700 pt-2">Income Tax Category</div>}
          <div className="flex justify-between pl-4 text-slate-600"><span>Income Tax Expense</span><span>{fmt(-statements.incomeTaxExpense)}</span></div>

          <div className="flex justify-between font-extrabold text-sm text-slate-900 pt-2 mt-2 border-t-2 border-slate-900">
            <span>Profit for the Year</span><span>{fmt(statements.netProfit)}</span>
          </div>
        </div>

        {/* SOFP */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-2 text-xs tabular-nums">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Statement of Financial Position</h3>
              <p className="text-[11px] text-slate-500">As at {longDate(fiscalYearEnd)}</p>
            </div>
            <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">Balanced</span>
          </div>

          <div className="text-[11px] font-bold uppercase text-slate-500">Non-Current Assets (NBV)</div>
          {statements.nonCurrentAssets.map(a => (
            <div key={a.name} className="flex justify-between pl-4 text-slate-700"><span>{a.name}</span><span>{fmt(a.nbv)}</span></div>
          ))}
          <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200"><span>Total Non-Current Assets</span><span>{fmt(statements.totalNCA)}</span></div>

          <div className="text-[11px] font-bold uppercase text-slate-500 pt-2">Current Assets</div>
          {statements.currentAssets.map(a => (
            <div key={a.code} className="flex justify-between pl-4 text-slate-700"><span>{a.name}</span><span>{fmt(a.amount)}</span></div>
          ))}
          <div className="flex justify-between font-extrabold text-sm text-brand-800 py-1.5 px-2 rounded bg-brand-50/50 border-y border-brand-200">
            <span>TOTAL ASSETS</span><span>{fmt(statements.totalAssets)}</span>
          </div>

          <div className="text-[11px] font-bold uppercase text-slate-500 pt-2">Equity &amp; Liabilities</div>
          <div className="flex justify-between pl-4"><span>Ordinary Share Capital</span><span>{fmt(statements.shareCapital)}</span></div>
          <div className="flex justify-between pl-4"><span>Retained Earnings (Closing)</span><span>{fmt(statements.retainedEarningsClose)}</span></div>
          <div className="flex justify-between pl-4" title="Revaluation surplus accumulated in other comprehensive income (IAS 16.39). Not part of profit for the period.">
            <span className="text-slate-700">Revaluation Surplus (OCI)</span>
            <span className={statements.revaluationSurplus < 0 ? 'text-rose-700' : 'text-slate-700'}>{fmt(statements.revaluationSurplus)}</span>
          </div>
          <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200"><span>Total Equity</span><span>{fmt(statements.totalEquity)}</span></div>
          <div className="flex justify-between pl-4"><span>Non-Current Liabilities</span><span>{fmt(statements.totalNCL)}</span></div>
          <div className="flex justify-between pl-4"><span>Current Liabilities</span><span>{fmt(statements.totalCL)}</span></div>
          <div className="flex justify-between font-extrabold text-sm text-brand-800 py-1.5 px-2 rounded bg-brand-50/50 border-y border-brand-200">
            <span>TOTAL EQUITY &amp; LIABILITIES</span><span>{fmt(statements.totalEquityAndLiabilities)}</span>
          </div>
        </div>
      </div>

      {/* IAS 7 — Statement of Cash Flows */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3 text-xs tabular-nums">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Statement of Cash Flows</h3>
            <p className="text-[11px] text-slate-500">Indirect method — IAS 7, syllabus outcome G5</p>
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-full font-bold ${
              cashFlow.isReconciled ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
            }`}
          >
            {cashFlow.isReconciled ? 'Reconciled' : 'Does not reconcile'}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {cashFlow.sections.map(section => (
            <div key={section.id} className="space-y-1.5">
              <div className="text-[11px] font-bold uppercase text-slate-500">{section.title}</div>
              {section.lines.length === 0 && (
                <div className="pl-4 italic text-slate-400">No cash flows in this category</div>
              )}
              {section.lines.map(line => (
                <div
                  key={line.label}
                  className={
                    line.flagged
                      ? 'flex justify-between font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1'
                      : line.emphasis
                        ? 'flex justify-between font-bold text-slate-900 pt-1 mt-1 border-t border-slate-200'
                        : 'flex justify-between pl-4 text-slate-600'
                  }
                >
                  <span>{line.label}</span>
                  <span>{fmt(line.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between font-bold text-slate-900 pt-1 mt-1 border-t border-slate-200">
                <span>{section.subtotalLabel}</span>
                <span>{fmt(section.subtotal)}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-1 pt-2 border-t-2 border-slate-900">
          <div className="flex justify-between text-slate-600">
            <span>Net increase/(decrease) in cash</span><span>{fmt(cashFlow.netChange)}</span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Cash at beginning of period</span><span>{fmt(cashFlow.openingCash)}</span>
          </div>
          <div className="flex justify-between font-extrabold text-sm text-slate-900 pt-1 border-t border-slate-200">
            <span>Cash at end of period</span><span>{fmt(cashFlow.closingCash)}</span>
          </div>
        </div>
      </div>

      {/* Ratios Strip */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        <h3 className="text-sm font-bold text-slate-900 mb-3">Key Financial Ratios (ACCA FA Chapter 18)</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 tabular-nums">
          {[
            ['Gross Margin', `${statements.ratios.grossMargin.toFixed(1)}%`],
            ['Operating Margin', `${statements.ratios.operatingMargin.toFixed(1)}%`],
            ['ROCE', `${statements.ratios.roce.toFixed(1)}%`],
            ['Current Ratio', `${statements.ratios.currentRatio.toFixed(2)}x`],
            ['Quick Ratio', `${statements.ratios.quickRatio.toFixed(2)}x`],
            ['Gearing', `${statements.ratios.gearing.toFixed(1)}%`]
          ].map(([k, v]) => (
            <div key={k} className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-semibold text-slate-500">{k}</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">{v}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Review & sign-off — opening the tab is not a review */}
      <div
        className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4"
        data-testid="statement-signoff"
      >
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Review &amp; Sign-off</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl">
              Opening these statements records <span className="font-semibold">opened</span>, not
              <span className="font-semibold"> reviewed</span>. Signing off records what you checked, the conclusion you
              reached and when you reached it — and it belongs to these numbers: post anything afterwards and the review
              reopens, because the pack you signed is no longer the pack on screen.
            </p>
          </div>
          <span
            className={`shrink-0 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${STATUS_CLASS[review.status]}`}
            data-testid="statement-review-status"
          >
            {STATUS_LABEL[review.status]}
          </span>
        </div>

        {signed && review.signedOffAt && (
          <div
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900 space-y-2"
            data-testid="statement-signed"
          >
            <div className="font-bold">
              Signed off {new Date(review.signedOffAt).toLocaleString()} by {review.reviewer ?? 'unknown reviewer'}
            </div>
            <ul className="space-y-0.5">
              {CONFIRMATIONS.filter(c => review.checks?.[c.key]).map(c => (
                <li key={c.key}>✓ {c.label}</li>
              ))}
            </ul>
            <div>
              Tie-out answered:{' '}
              <span className="font-semibold">
                {RATIO_OPTIONS.find(o => o.id === review.ratioAnswer)?.label ?? review.ratioAnswer}
              </span>
            </div>
            <div>
              Note: <span className="italic">“{review.riskNote}”</span>
            </div>
          </div>
        )}

        {review.status === 'INVALIDATED' && (
          <div
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
            data-testid="statement-review-reopened"
          >
            <span className="font-bold">Review reopened.</span> The ledger moved after this sign-off, so the pack on
            screen is no longer the pack that was signed. Read it again and sign off once more.
          </div>
        )}

        {!signed && (
          <div className="space-y-4">
            <fieldset className="space-y-1.5">
              <legend className="text-[11px] font-bold uppercase text-slate-500">Confirm what you checked</legend>
              {CONFIRMATIONS.map(c => (
                <label key={c.key} className="flex items-start gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={checks[c.key]}
                    onChange={e =>
                      setChecks(prev => ({ ...prev, [c.key]: e.target.checked }) as StatementReviewChecks)
                    }
                    className="mt-0.5"
                    data-testid={`signoff-check-${c.key}`}
                  />
                  <span>{c.label}</span>
                </label>
              ))}
            </fieldset>

            <fieldset className="space-y-1.5">
              <legend className="text-[11px] font-bold uppercase text-slate-500">{RATIO_QUESTION}</legend>
              {RATIO_OPTIONS.map(option => (
                <label key={option.id} className="flex items-start gap-2 text-xs text-slate-700">
                  <input
                    type="radio"
                    name="signoff-ratio"
                    checked={ratioAnswer === option.id}
                    onChange={() => setRatioAnswer(option.id)}
                    className="mt-0.5"
                    data-testid={`signoff-ratio-${option.id}`}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </fieldset>

            <div className="space-y-1.5">
              <label htmlFor="signoff-note" className="text-[11px] font-bold uppercase text-slate-500">
                Risk or variance you noticed
              </label>
              <textarea
                id="signoff-note"
                value={riskNote}
                onChange={e => setRiskNote(e.target.value)}
                rows={3}
                placeholder="One line: what would you flag to a reviewer, and why?"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
                data-testid="signoff-note"
              />
              <p className="text-[11px] text-slate-500">
                At least {RISK_NOTE_MIN_LENGTH} characters — a note, not a tick.
              </p>
            </div>

            {errors.length > 0 && (
              <ul
                className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900 space-y-1"
                data-testid="signoff-errors"
              >
                {errors.map(e => (
                  <li key={e}>• {e}</li>
                ))}
              </ul>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void submit('draft')}
                disabled={saving}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                data-testid="signoff-draft"
              >
                Save draft
              </button>
              <button
                type="button"
                onClick={() => void submit('sign-off')}
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 disabled:opacity-50"
                data-testid="signoff-submit"
              >
                Sign off the reporting pack
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
