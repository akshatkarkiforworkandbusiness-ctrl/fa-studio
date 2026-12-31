'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, CheckCircle2, FileText, Lightbulb, Plus, RotateCcw, Trash2 } from 'lucide-react';

import {
  PRACTICE_TOPICS,
  availableTopics,
  generatePracticeProblem,
  gradeEvent,
  gradeProblem
} from '@/lib/practice-lab';
import type {
  EventGrade,
  HintLevel,
  PracticeDifficulty,
  PracticeProblem,
  PracticeTopic
} from '@/lib/practice-lab';
import type {
  AccountDef,
  ComputedAccount,
  FinancialStatements,
  JournalLineInput
} from '@/lib/accounting-engine';
import type { AttemptEvidence } from '@/lib/mastery';

interface PracticeLabViewProps {
  accounts: AccountDef[];
  ledger: Record<string, ComputedAccount>;
  statements: FinancialStatements;
  fiscalYearEnd: string;
  companyName: string;
  onPostJournal: (payload: {
    reference: string;
    date: string;
    description: string;
    lines: JournalLineInput[];
  }) => Promise<void>;
  /** Set by the exam diagnosis: arrive on a topic rather than on MIXED. */
  requestedTopic?: PracticeTopic | null;
  /** Called once the request has been applied, so it is never applied twice. */
  onTopicConsumed?: () => void;
  /**
   * One graded, posted problem, reported to the Study Hub. This is the
   * only road that leads to "Mastered": the lab is where the product sees
   * the student write, grade and post the entry for real.
   */
  onAttempt?: (evidence: AttemptEvidence) => void;
}

interface EntryRow {
  accountCode: string;
  debit: string;
  credit: string;
}

const fmt = (n: number) =>
  n < 0 ? `($${Math.abs(Math.round(n)).toLocaleString('en-US')})` : `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * Journal amounts exactly as they are graded.
 *
 * `fmt` rounds to whole dollars, which suits a statement line but not an
 * answer being marked to the cent: a student copying `$461` from the model
 * answer would be marked wrong against an expected `460.93`.
 */
const exact = (n: number) => {
  const v = Math.round(n * 100) / 100;
  return Number.isInteger(v)
    ? `$${v.toLocaleString('en-US')}`
    : `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const DIFFICULTIES: Array<{ id: PracticeDifficulty; label: string; note: string }> = [
  { id: 'FOUNDATION', label: 'Foundation', note: 'Two single-step entries.' },
  { id: 'APPLIED', label: 'Applied', note: 'Three entries across different standards.' },
  { id: 'EXAM', label: 'Exam', note: 'Four entries, as in a Section B question.' }
];

const STATUS_STYLE: Record<EventGrade['status'], { badge: string; label: string }> = {
  CORRECT: { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'Correct' },
  NO_ENTRY_REQUIRED: { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'No entry required' },
  PARTIAL: { badge: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Partly right' },
  INCORRECT: { badge: 'bg-red-50 text-red-700 border-red-200', label: 'Not yet' },
  UNANSWERED: { badge: 'bg-slate-100 text-slate-600 border-slate-200', label: 'Not answered' }
};

/** The figures whose movement proves a posting reached the statements. */
const IMPACT_ROWS: Array<{ key: keyof FinancialStatements; label: string }> = [
  { key: 'revenue', label: 'Revenue' },
  { key: 'grossProfit', label: 'Gross profit' },
  { key: 'operatingProfit', label: 'Operating profit' },
  { key: 'profitBeforeIncomeTax', label: 'Profit before income tax' },
  { key: 'totalAssets', label: 'Total assets' },
  { key: 'totalLiabilities', label: 'Total liabilities' },
  { key: 'totalEquity', label: 'Total equity' }
];

const isPassing = (g: EventGrade) => g.status === 'CORRECT' || g.status === 'NO_ENTRY_REQUIRED';

export function PracticeLabView({
  accounts,
  ledger,
  statements,
  fiscalYearEnd,
  companyName,
  onPostJournal,
  requestedTopic,
  onTopicConsumed,
  onAttempt
}: PracticeLabViewProps) {
  const [problem, setProblem] = useState<PracticeProblem | null>(null);
  const [topic, setTopic] = useState<PracticeTopic>('MIXED');
  const [difficulty, setDifficulty] = useState<PracticeDifficulty>('APPLIED');
  const [rows, setRows] = useState<Record<string, EntryRow[]>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [hintLevel, setHintLevel] = useState<Record<string, HintLevel>>({});
  const [showAnswer, setShowAnswer] = useState<Record<string, boolean>>({});
  const [posted, setPosted] = useState<Record<string, boolean>>({});
  /** Grade earned at the moment of posting, frozen against later ledger movement. */
  const [settled, setSettled] = useState<Record<string, EventGrade>>({});
  const [busyEvent, setBusyEvent] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<FinancialStatements | null>(null);

  const topics = useMemo(() => availableTopics(accounts), [accounts]);
  const ctx = useMemo(() => ({ accounts, ledger }), [accounts, ledger]);

  function regenerate(nextTopic: PracticeTopic, nextDifficulty: PracticeDifficulty, seed?: number) {
    const built = generatePracticeProblem({
      accounts,
      company: companyName,
      topic: nextTopic,
      difficulty: nextDifficulty,
      seed,
      fiscalYearEnd
    });
    setProblem(built);
    setBaseline({ ...statements });
    if (!built) {
      setRows({});
    } else {
      const blank: Record<string, EntryRow[]> = {};
      for (const event of built.events) {
        blank[event.id] = [
          { accountCode: '', debit: '', credit: '' },
          { accountCode: '', debit: '', credit: '' }
        ];
      }
      setRows(blank);
    }
    setRevealed({});
    setHintLevel({});
    setShowAnswer({});
    setPosted({});
    setSettled({});
    setBusyEvent(null);
  }

  // A different company means a different chart, so the old problem may ask
  // for accounts the new books do not carry. Rebuild against the new chart.
  useEffect(() => {
    const usable = topics.includes(topic) ? topic : 'MIXED';
    if (usable !== topic) setTopic(usable);
    regenerate(usable, difficulty);
    // Regenerate only when the chart itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts]);

  // The exam diagnosis can prescribe a topic. Applied once — the parent
  // clears the request — and only when this chart actually carries it, since
  // a topic the company has no accounts for cannot be generated. Falling back
  // to the current topic is the same rule the chart-change effect applies.
  useEffect(() => {
    if (!requestedTopic) return;
    if (topics.includes(requestedTopic)) {
      setTopic(requestedTopic);
      regenerate(requestedTopic, difficulty);
    }
    onTopicConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedTopic]);

  const numericOf = (eventId: string): JournalLineInput[] =>
    (rows[eventId] ?? [])
      .map(r => ({
        accountCode: r.accountCode,
        debit: Number(r.debit) || 0,
        credit: Number(r.credit) || 0
      }))
      .filter(l => l.accountCode && (l.debit > 0 || l.credit > 0));

  const gradeOf = (eventId: string): EventGrade | null => {
    if (settled[eventId]) return settled[eventId];
    const event = problem?.events.find(e => e.id === eventId);
    if (!event) return null;
    return gradeEvent(event, ctx, numericOf(eventId));
  };

  const grade = problem
    ? gradeProblem(
        problem,
        ctx,
        Object.fromEntries(problem.events.map(e => [e.id, numericOf(e.id)])),
        settled
      )
    : null;

  function updateRow(eventId: string, index: number, patch: Partial<EntryRow>) {
    setRows(prev => {
      const list = (prev[eventId] ?? []).map((r, i) => (i === index ? { ...r, ...patch } : r));
      return { ...prev, [eventId]: list };
    });
  }

  function addRow(eventId: string) {
    setRows(prev => ({
      ...prev,
      [eventId]: [...(prev[eventId] ?? []), { accountCode: '', debit: '', credit: '' }]
    }));
  }

  function removeRow(eventId: string, index: number) {
    setRows(prev => ({ ...prev, [eventId]: (prev[eventId] ?? []).filter((_, i) => i !== index) }));
  }

  async function postEvent(eventId: string) {
    const built = problem;
    const event = built?.events.find(e => e.id === eventId);
    if (!event || !built) return;
    const lines = numericOf(eventId);
    if (!lines.length) return;

    // Snapshot before the write: once the ledger moves, the model answer for
    // a balance-sheet estimate becomes "nothing to do", and the grade earned
    // a moment ago would no longer be reproducible from the live books.
    const snapshot = gradeOf(eventId);

    setBusyEvent(eventId);
    try {
      await onPostJournal({
        reference: `PRAC-${event.id.slice(0, 6).toUpperCase()}-${built.seed.toString(36).slice(-4).toUpperCase()}`,
        date: fiscalYearEnd,
        description: event.title,
        lines
      });
      setPosted(prev => ({ ...prev, [eventId]: true }));
      if (snapshot) setSettled(prev => ({ ...prev, [eventId]: snapshot }));
      // Evidence, only once the entry is genuinely on the ledger: a problem
      // counts toward mastery when it was solved correctly AND posted, which
      // is what the Study Hub badge is built from.
      onAttempt?.({
        topic: built.topic,
        problemId: built.id,
        correct: !!snapshot && isPassing(snapshot)
      });
    } finally {
      setBusyEvent(null);
    }
  }

  /* ---------------------------------------------------------------- *
   * Every hook above this line: the early returns follow.
   * ---------------------------------------------------------------- */

  const scored = grade;

  if (!problem || !scored) {
    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Exam Journal Lab</h2>
          <p className="text-sm text-slate-600 mt-1">
            Generate an exam-style question, work the journal entries, and post them to the live
            ledger — the financial statements recompute the moment you do.
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-8 shadow-xs text-center space-y-4">
          <p className="text-sm text-slate-600">
            This chart of accounts cannot support a practice question yet.
          </p>
          <button
            type="button"
            onClick={() => regenerate(topic, difficulty)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" /> Try again
          </button>
        </div>
      </div>
    );
  }

  const postedCount = problem.events.filter(e => posted[e.id]).length;
  const complete = postedCount + problem.events.filter(e => !posted[e.id] && isPassing(gradeOf(e.id) as EventGrade)).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Exam Journal Lab</h2>
          <p className="text-sm text-slate-600 mt-1">
            Complex exam-style journals and adjustments. Solve them, check them, then post them to
            the live ledger and watch the statements move.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            Topic
            <select
              value={topic}
              onChange={e => {
                const next = e.target.value as PracticeTopic;
                setTopic(next);
                regenerate(next, difficulty);
              }}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900"
            >
              {PRACTICE_TOPICS.filter(t => topics.includes(t.id)).map(t => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            Difficulty
            <select
              value={difficulty}
              onChange={e => {
                const next = e.target.value as PracticeDifficulty;
                setDifficulty(next);
                regenerate(topic, next);
              }}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900"
            >
              {DIFFICULTIES.map(d => (
                <option key={d.id} value={d.id}>{d.label}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => regenerate(topic, difficulty)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> New question
          </button>
        </div>
      </div>

      {/* Score */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-center gap-x-6 gap-y-2">
        <span className="text-sm font-bold text-slate-900">
          {fmt(scored.score)} / {fmt(scored.maxScore)} marks
        </span>
        <span className="text-xs text-slate-500">
          {complete} of {problem.events.length} entries settled
        </span>
        <span className="text-xs text-slate-500">{problem.totalMarks} marks available</span>
        <span className="ml-auto text-xs font-semibold text-slate-500">
          {DIFFICULTIES.find(d => d.id === difficulty)?.note}
        </span>
      </div>

      {/* Live statement impact — proof that posting is instant. */}
      {baseline && (
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center gap-2 pb-3 mb-3 border-b border-slate-100">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-brand-50 text-brand-700">
              <BarChart3 className="w-4 h-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Effect on the statements</h3>
              <p className="text-[11px] text-slate-500">
                Measured against the figures when this question was set. Every posting below
                changes them immediately.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {IMPACT_ROWS.map(row => {
              const before = Number(baseline[row.key]) || 0;
              const after = Number(statements[row.key]) || 0;
              const delta = Math.round(after - before);
              return (
                <div key={row.key} className="rounded-xl border border-slate-100 bg-slate-50/60 p-2.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    {row.label}
                  </p>
                  <p className="text-sm font-bold text-slate-900 mt-0.5">{fmt(after)}</p>
                  <p
                    className={`text-[11px] font-semibold mt-0.5 ${
                      delta > 0 ? 'text-emerald-600' : delta < 0 ? 'text-red-600' : 'text-slate-400'
                    }`}
                  >
                    {delta === 0 ? 'no change' : `${delta > 0 ? '+' : ''}${fmt(delta)}`}
                  </p>
                </div>
              );
            })}
          </div>
          {!statements.isBalanced && (
            <p className="mt-3 text-xs font-semibold text-red-600">
              The statements are out of balance — check the last entry you posted.
            </p>
          )}
        </section>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-2">
        {problem.preamble.map((line, i) => (
          <p key={i} className="text-sm text-slate-600">{line}</p>
        ))}
      </div>

      {problem.events.map((event, index) => {
        const eventRows = rows[event.id] ?? [];
        const answer = numericOf(event.id);
        const eventGrade = gradeOf(event.id);
        const isPosted = Boolean(posted[event.id]);
        const isOpen = Boolean(revealed[event.id]);
        const passing = eventGrade ? isPassing(eventGrade) : false;
        const totalDr = answer.reduce((s, l) => s + l.debit, 0);
        const totalCr = answer.reduce((s, l) => s + l.credit, 0);
        const balanced = Math.abs(totalDr - totalCr) < 0.005 && answer.length > 0;
        const hints = event.hints(ctx);
        const level = hintLevel[event.id] ?? 0;

        return (
          <section
            key={event.id}
            className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col"
          >
            <div className="flex items-start justify-between gap-3 pb-3 mb-3 border-b border-slate-100">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-lg bg-brand-50 text-brand-700 shrink-0 text-xs font-bold">
                  {index + 1}
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">{event.title}</h3>
                  <p className="text-[11px] text-slate-500">{event.standard}</p>
                </div>
              </div>
              <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                {event.marks} marks
              </span>
            </div>

            <p className="text-sm text-slate-700 whitespace-pre-line leading-relaxed">
              {event.prompt(ctx)}
            </p>

            {/* Journal editor */}
            <div className="mt-4 rounded-xl border border-slate-200 overflow-hidden">
              <div className="grid grid-cols-[1fr_110px_110px_36px] gap-px bg-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <div className="bg-slate-50 px-3 py-2">Account</div>
                <div className="bg-slate-50 px-3 py-2 text-right">Debit</div>
                <div className="bg-slate-50 px-3 py-2 text-right">Credit</div>
                <div className="bg-slate-50 px-3 py-2" aria-hidden="true" />
              </div>
              {eventRows.map((row, i) => (
                <div
                  key={i}
                  className="grid grid-cols-[1fr_110px_110px_36px] gap-px bg-slate-100"
                >
                  <select
                    value={row.accountCode}
                    disabled={isPosted}
                    onChange={e => updateRow(event.id, i, { accountCode: e.target.value })}
                    aria-label={`Account for line ${i + 1}`}
                    className="bg-white px-3 py-2 text-xs text-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                  >
                    <option value="">Select account…</option>
                    {accounts.map(a => (
                      <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={row.debit}
                    disabled={isPosted}
                    onChange={e => updateRow(event.id, i, { debit: e.target.value, credit: '' })}
                    aria-label={`Debit for line ${i + 1}`}
                    className="bg-white px-3 py-2 text-xs text-right text-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                  />
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={row.credit}
                    disabled={isPosted}
                    onChange={e => updateRow(event.id, i, { credit: e.target.value, debit: '' })}
                    aria-label={`Credit for line ${i + 1}`}
                    className="bg-white px-3 py-2 text-xs text-right text-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                  />
                  <button
                    type="button"
                    disabled={isPosted || eventRows.length <= 1}
                    onClick={() => removeRow(event.id, i)}
                    aria-label={`Remove line ${i + 1}`}
                    className="bg-white text-slate-400 hover:text-red-600 disabled:opacity-30 disabled:hover:text-slate-400"
                  >
                    <Trash2 className="w-3.5 h-3.5 mx-auto" aria-hidden="true" />
                  </button>
                </div>
              ))}
              <div className="flex items-center justify-between gap-3 bg-slate-50 px-3 py-2">
                <button
                  type="button"
                  disabled={isPosted}
                  onClick={() => addRow(event.id)}
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add line
                </button>
                <div className="flex items-center gap-3 text-[11px] font-semibold">
                  <span className="text-slate-500">Dr {exact(totalDr)}</span>
                  <span className="text-slate-500">Cr {exact(totalCr)}</span>
                  <span
                    className={
                      answer.length === 0
                        ? 'text-slate-400'
                        : balanced
                          ? 'text-emerald-600'
                          : 'text-red-600'
                    }
                  >
                    {answer.length === 0 ? 'empty' : balanced ? 'balances' : 'does not balance'}
                  </span>
                </div>
              </div>
            </div>

            {/* Hint ladder */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isPosted || level >= 3}
                onClick={() => setHintLevel(prev => ({ ...prev, [event.id]: Math.min(3, level + 1) as HintLevel }))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <Lightbulb className="w-3.5 h-3.5" aria-hidden="true" />
                {level === 0 ? 'Show me a hint' : `Hint ${level} of 3`}
              </button>
              {level > 0 && (
                <span className="text-[11px] text-slate-500">Hints used: {level}/3</span>
              )}
              {!isPosted && !isOpen && (
                <button
                  type="button"
                  onClick={() => setRevealed(prev => ({ ...prev, [event.id]: true }))}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> Check answer
                </button>
              )}
              {isOpen && !isPosted && (
                <button
                  type="button"
                  onClick={() => setRevealed(prev => ({ ...prev, [event.id]: false }))}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Hide feedback
                </button>
              )}
            </div>

            {level > 0 && (
              <div className="mt-3 rounded-xl border border-amber-100 bg-amber-50/60 p-3 space-y-1.5">
                {[1, 2, 3].slice(0, level).map(run => (
                  <p key={run} className="text-xs text-amber-900 leading-relaxed">
                    <span className="font-bold">Hint {run}.</span> {hints[run - 1]}
                  </p>
                ))}
              </div>
            )}

            {isOpen && eventGrade && (
              <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${STATUS_STYLE[eventGrade.status].badge}`}
                  >
                    {STATUS_STYLE[eventGrade.status].label}
                  </span>
                  <span className="text-[11px] font-semibold text-slate-600">
                    {eventGrade.marksAwarded} / {eventGrade.marksAvailable} marks
                  </span>
                  {eventGrade.expectedCount > 0 && (
                    <span className="text-[11px] text-slate-500">
                      {eventGrade.matched} of {eventGrade.expectedCount} lines right
                    </span>
                  )}
                </div>

                {eventGrade.feedback.length > 0 && (
                  <ul className="space-y-1">
                    {eventGrade.feedback.map((f, i) => (
                      <li key={i} className="text-xs text-slate-700 leading-relaxed">• {f}</li>
                    ))}
                  </ul>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {passing && !isPosted && eventGrade.status === 'CORRECT' && (
                    <button
                      type="button"
                      disabled={busyEvent === event.id}
                      onClick={() => postEvent(event.id)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-60"
                    >
                      <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                      {busyEvent === event.id ? 'Posting…' : 'Post to ledger'}
                    </button>
                  )}
                  {passing && eventGrade.status === 'NO_ENTRY_REQUIRED' && (
                    <span className="text-[11px] font-semibold text-emerald-700">
                      Nothing to post — this one is settled.
                    </span>
                  )}
                  {!passing && (
                    <button
                      type="button"
                      onClick={() => setShowAnswer(prev => ({ ...prev, [event.id]: !prev[event.id] }))}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-white"
                    >
                      <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                      {showAnswer[event.id] ? 'Hide model answer' : 'Show model answer'}
                    </button>
                  )}
                </div>

                {showAnswer[event.id] && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      Model answer
                    </p>
                    <ul className="space-y-0.5">
                      {event.expected(ctx).map((line, i) => (
                        <li key={i} className="text-xs font-mono text-slate-800">
                          {line.debit > 0 ? 'Dr' : 'Cr'} {line.accountCode} —{' '}
                          {accounts.find(a => a.code === line.accountCode)?.name ?? line.accountCode}
                          {'  '}
                          {exact(line.debit > 0 ? line.debit : line.credit)}
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-slate-600 leading-relaxed">{event.rationale}</p>
                  </div>
                )}
              </div>
            )}

            {isPosted && (
              <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 space-y-2">
                <p className="text-xs font-bold text-emerald-700">
                  Posted to the general ledger — the statements above have already moved.
                </p>
                <p className="text-xs text-emerald-900 leading-relaxed">{event.rationale}</p>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
