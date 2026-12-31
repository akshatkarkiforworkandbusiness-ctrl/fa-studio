'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FileText, Inbox, Plus, RotateCcw, Trash2 } from 'lucide-react';

import { buildWorkInbox } from '@/lib/work-inbox';
import type { WorkItem } from '@/lib/work-inbox';
import { gradeEvent } from '@/lib/practice-lab';
import type { EventGrade } from '@/lib/practice-lab';
import type { AccountDef, ComputedAccount, JournalLineInput } from '@/lib/accounting-engine';

interface InboxViewProps {
  /** Which company's chart (and attempt history) this inbox belongs to. */
  companyId: string;
  accounts: AccountDef[];
  ledger: Record<string, ComputedAccount>;
  fiscalYearEnd: string;
  companyName: string;
  onPostJournal: (payload: {
    reference: string;
    date: string;
    description: string;
    lines: JournalLineInput[];
  }) => Promise<void>;
}

interface EntryRow {
  accountCode: string;
  debit: string;
  credit: string;
}

interface Attempt {
  /** Whether the classification the student picked was the right one. */
  classification: boolean;
  /** What they picked, kept so the feedback can quote it back. */
  picked: string;
  /** The journal as it stood when they pressed Check. */
  journal: EventGrade;
  /**
   * The lines as submitted. Kept alongside the grade so pressing Check
   * again with nothing changed is recognised as the same attempt rather
   * than recorded as a new one (F-15 — the history counts tries, not
   * clicks).
   */
  lines: JournalLineInput[];
}

/** One persisted check as `/api/companies/[id]/inbox-attempts` returns it. */
interface AttemptRow {
  id: string;
  itemId: string;
  attemptNo: number;
  picked: string;
  classificationCorrect: boolean;
  gradeJson: string;
  linesJson: string;
  postedReference: string | null;
  createdAt: string;
}

const blankRow = (): EntryRow => ({ accountCode: '', debit: '', credit: '' });

const exact = (n: number) => {
  const v = Math.round(n * 100) / 100;
  return Number.isInteger(v)
    ? `$${v.toLocaleString('en-US')}`
    : `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const STATUS_STYLE: Record<EventGrade['status'], { badge: string; label: string }> = {
  CORRECT: { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'Correct' },
  NO_ENTRY_REQUIRED: { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'No entry required' },
  PARTIAL: { badge: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Partly right' },
  INCORRECT: { badge: 'bg-red-50 text-red-700 border-red-200', label: 'Not yet' },
  UNANSWERED: { badge: 'bg-slate-100 text-slate-600 border-slate-200', label: 'Not answered' }
};

const isPassing = (g: EventGrade) => g.status === 'CORRECT' || g.status === 'NO_ENTRY_REQUIRED';

/** Stored lines, read back defensively — a corrupt record is not an outage. */
const parseLines = (json: string): JournalLineInput[] => {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as JournalLineInput[]) : [];
  } catch {
    return [];
  }
};

/** The grade label a stored attempt was shown, for the history strip. */
const storedStatusLabel = (json: string): string => {
  try {
    const g = JSON.parse(json) as EventGrade;
    return STATUS_STYLE[g.status]?.label ?? 'Checked';
  } catch {
    return 'Checked';
  }
};

/** `Dr 5500 $400 · Cr 1200 $400` — a whole submitted entry on one line. */
const linesSummary = (lines: JournalLineInput[]) =>
  lines
    .map(l => `${l.debit > 0 ? 'Dr' : 'Cr'} ${l.accountCode} ${exact(l.debit > 0 ? l.debit : l.credit)}`)
    .join(' · ');

/** True while the rows are still the two blanks the queue reset put there. */
const isBlankRows = (rows: EntryRow[] | undefined) =>
  Boolean(rows) && rows!.length === 2 && rows!.every(r => !r.accountCode && !r.debit && !r.credit);

const FIRST_SEED = 20250630;

export function InboxView({
  companyId,
  accounts,
  ledger,
  fiscalYearEnd,
  companyName,
  onPostJournal
}: InboxViewProps) {
  const [seed, setSeed] = useState(FIRST_SEED);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Record<string, EntryRow[]>>({});
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({});
  const [showAnswer, setShowAnswer] = useState<Record<string, boolean>>({});
  const [posted, setPosted] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Every check this account ever made, per document (F-15). */
  const [attemptHistory, setAttemptHistory] = useState<Record<string, AttemptRow[]>>({});
  /**
   * The in-flight save of each document's latest check. Posting must wait
   * for it: stamping "posted" against whichever row the server already has
   * would credit the entry to a try that was never posted.
   */
  const pendingRecords = useRef<Record<string, Promise<void>>>({});

  const rawItems = useMemo(
    () =>
      buildWorkInbox({
        accounts,
        seed,
        fiscalYearEnd,
        company: companyName,
        count: 5
      }),
    [accounts, seed, fiscalYearEnd, companyName]
  );

  /**
   * The queue is a pure function of the company's chart and the seed it was
   * generated from. Every posting while signed in re-syncs the company from
   * the server, which hands `accounts` over as a fresh array — rebuilding
   * the very same documents. Equal queues must keep their identity: if this
   * reference changed on every re-sync, the reset effect below would wipe
   * the attempt, the reveal and the confirmation the student just earned
   * every time a journal posts (the guest flow passes only because its
   * accounts reference survives the post untouched). Only a genuinely
   * different queue — new seed, other company, different chart content —
   * may change the reference.
   */
  const queueKey = `${companyId}:${seed}:${fiscalYearEnd}:${companyName}:${rawItems.map(i => i.id).join(',')}`;
  const stableQueue = useRef<{ key: string; items: WorkItem[] } | null>(null);
  const items = useMemo(() => {
    const prev = stableQueue.current;
    if (prev && prev.key === queueKey) return prev.items;
    stableQueue.current = { key: queueKey, items: rawItems };
    return rawItems;
  }, [queueKey, rawItems]);

  const ctx = useMemo(() => ({ accounts, ledger }), [accounts, ledger]);

  // A new queue, or a different company, means the state held against the
  // old item ids no longer describes anything on screen — including the
  // attempt history: a reset wipes the server's copy (the journals those
  // attempts posted are gone), so keeping the local copy would claim
  // postings the ledger no longer has.
  useEffect(() => {
    const blank: Record<string, EntryRow[]> = {};
    for (const item of items) blank[item.id] = [blankRow(), blankRow()];
    setRows(blank);
    setChoice({});
    setAttempts({});
    setShowAnswer({});
    setPosted({});
    setBusyId(null);
    setAttemptHistory({});
    setSelectedId(items[0]?.id ?? null);
  }, [items]);

  // F-15: hang the server's record of every check back on the queue. The
  // latest attempt per document restores what was picked, what was written
  // and how it was graded — a reload must not erase the attempt that
  // produced the ledger entry still sitting in the books. Rows are only
  // ever appended server-side, so nothing here can overwrite newer local
  // work: a row already in `history` wins over a refetch.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/companies/${companyId}/inbox-attempts`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { signedIn?: boolean; attempts?: AttemptRow[] };
        if (cancelled || !data.attempts?.length) return;

        const grouped: Record<string, AttemptRow[]> = {};
        for (const row of data.attempts) (grouped[row.itemId] ??= []).push(row);

        setAttemptHistory(prev => {
          const next = { ...prev };
          for (const [itemId, fetched] of Object.entries(grouped)) {
            const known = new Set((next[itemId] ?? []).map(r => r.id));
            next[itemId] = [...fetched.filter(r => !known.has(r.id)), ...(next[itemId] ?? [])];
          }
          return next;
        });

        setAttempts(prev => {
          const next = { ...prev };
          for (const [itemId, list] of Object.entries(grouped)) {
            if (next[itemId]) continue;
            const last = list[list.length - 1];
            try {
              next[itemId] = {
                classification: last.classificationCorrect,
                picked: last.picked,
                journal: JSON.parse(last.gradeJson) as EventGrade,
                lines: parseLines(last.linesJson)
              };
            } catch {
              /* one corrupt record must not blank the rest of the queue */
            }
          }
          return next;
        });

        setChoice(prev => {
          const next = { ...prev };
          for (const [itemId, list] of Object.entries(grouped)) {
            if (!next[itemId]) next[itemId] = list[list.length - 1].picked;
          }
          return next;
        });

        setRows(prev => {
          const next = { ...prev };
          for (const [itemId, list] of Object.entries(grouped)) {
            // Replace only the untouched blanks: anything the student has
            // typed since arriving outranks a refetch.
            if (!isBlankRows(next[itemId])) continue;
            const lines = parseLines(list[list.length - 1].linesJson);
            if (lines.length) {
              next[itemId] = lines.map(l => ({
                accountCode: l.accountCode,
                debit: l.debit ? String(l.debit) : '',
                credit: l.credit ? String(l.credit) : ''
              }));
            }
          }
          return next;
        });

        setPosted(prev => {
          const next = { ...prev };
          for (const [itemId, list] of Object.entries(grouped)) {
            if (!next[itemId] && list.some(r => r.postedReference)) next[itemId] = true;
          }
          return next;
        });
      } catch {
        // History is best-effort: the inbox works without it, exactly as
        // it did before it was remembered.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const numericOf = (itemId: string): JournalLineInput[] =>
    (rows[itemId] ?? [])
      .map(r => ({
        accountCode: r.accountCode,
        debit: Number(r.debit) || 0,
        credit: Number(r.credit) || 0
      }))
      .filter(l => l.accountCode && (l.debit > 0 || l.credit > 0));

  function updateRow(itemId: string, index: number, patch: Partial<EntryRow>) {
    setRows(prev => ({
      ...prev,
      [itemId]: (prev[itemId] ?? []).map((r, i) => (i === index ? { ...r, ...patch } : r))
    }));
  }

  function addRow(itemId: string) {
    setRows(prev => ({ ...prev, [itemId]: [...(prev[itemId] ?? []), blankRow()] }));
  }

  function removeRow(itemId: string, index: number) {
    setRows(prev => ({ ...prev, [itemId]: (prev[itemId] ?? []).filter((_, i) => i !== index) }));
  }

  function check(item: WorkItem) {
    const picked = choice[item.id] ?? '';
    if (!picked) return;
    const answer = numericOf(item.id);
    if (!answer.length) return;

    const prev = attempts[item.id];
    // Check again with nothing changed is the same attempt, not a new
    // one: the history records tries, not clicks.
    if (prev && prev.picked === picked && JSON.stringify(prev.lines) === JSON.stringify(answer)) return;

    const classification = picked === item.answer;
    const journal = gradeEvent(item.event, ctx, answer);
    setAttempts(state => ({
      ...state,
      [item.id]: { classification, picked, journal, lines: answer }
    }));
    // The record is written alongside the state, never in front of it:
    // a failed save must not stop the work on screen. The promise is kept
    // so `post` can wait for exactly this attempt before stamping it.
    pendingRecords.current[item.id] = recordAttempt(item, classification, picked, journal, answer);
  }

  /** Append one check to the account's history (F-15). Guests: 401, ignored. */
  async function recordAttempt(
    item: WorkItem,
    classification: boolean,
    picked: string,
    journal: EventGrade,
    lines: JournalLineInput[]
  ) {
    try {
      const res = await fetch(`/api/companies/${companyId}/inbox-attempts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'attempt',
          itemId: item.id,
          queueSeed: seed,
          topic: item.topic,
          picked,
          classificationCorrect: classification,
          grade: journal,
          lines,
          passed: isPassing(journal)
        })
      });
      if (!res.ok) return;
      const data = (await res.json()) as { attempt?: AttemptRow };
      const row = data.attempt;
      if (!row) return;
      setAttemptHistory(prev => ({ ...prev, [item.id]: [...(prev[item.id] ?? []), row] }));
    } catch {
      /* best-effort: the work on screen is never held hostage to its record */
    }
  }

  async function post(item: WorkItem) {
    const attempt = attempts[item.id];
    if (!attempt || !isPassing(attempt.journal)) return;
    const lines = numericOf(item.id);
    if (!lines.length) return;

    setBusyId(item.id);
    try {
      const reference = `INBX-${item.id.slice(-6).toUpperCase()}`;
      await onPostJournal({
        reference,
        date: fiscalYearEnd,
        description: item.event.title,
        lines
      });
      setPosted(prev => ({ ...prev, [item.id]: true }));
      // Link the record to the entry it became — but only once the check
      // that earned it has actually been written, or the stamp would land
      // on the previous try (or, for a guest, on nothing at all).
      await pendingRecords.current[item.id];
      void recordPosting(item.id, reference);
    } finally {
      setBusyId(null);
    }
  }

  /** Stamp the posted journal's reference on the attempt that earned it. */
  async function recordPosting(itemId: string, reference: string) {
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(`/api/companies/${companyId}/inbox-attempts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'posted', itemId, reference })
        });
        if (res.ok) {
          const data = (await res.json()) as { attempt?: AttemptRow };
          const row = data.attempt;
          if (!row) return;
          setAttemptHistory(prev => {
            const list = prev[itemId];
            if (!list) return prev;
            return { ...prev, [itemId]: list.map(r => (r.id === row.id ? row : r)) };
          });
          return;
        }
        // 409 means the attempt has not landed yet — worth another try.
        // Anything else (a guest's 401, a malformed body) never will.
        if (res.status !== 409) return;
      } catch {
        /* network: retry */
      }
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }

  const attempted = items.filter(i => attempts[i.id]).length;
  const classified = items.filter(i => attempts[i.id]?.classification).length;
  const cleared = items.filter(i => posted[i.id]).length;

  const selected = items.find(i => i.id === selectedId) ?? items[0] ?? null;
  const attempt = selected ? attempts[selected.id] : undefined;
  /** The durable record for the open document — first try through now. */
  const historyRows = selected
    ? [...(attemptHistory[selected.id] ?? [])].sort((a, b) => a.attemptNo - b.attemptNo)
    : [];
  const doc = selected ? selected.event.document(ctx) : null;
  const answerLines = selected ? numericOf(selected.id) : [];
  const totalDr = answerLines.reduce((s, l) => s + l.debit, 0);
  const totalCr = answerLines.reduce((s, l) => s + l.credit, 0);
  const balanced = answerLines.length > 0 && Math.abs(totalDr - totalCr) < 0.005;

  if (!selected || !doc) {
    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Work inbox</h2>
          <p className="text-sm text-slate-600 mt-1">
            Source documents arrive here for you to classify and journalise.
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-8 shadow-xs text-center space-y-4">
          <p className="text-sm text-slate-600">This chart of accounts cannot produce any work yet.</p>
          <button
            type="button"
            onClick={() => setSeed(s => s + 1)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" /> Try again
          </button>
        </div>
      </div>
    );
  }

  // The classification locks at the first check — you cannot un-see the
  // answer — but the journal does not: a student who got the entry wrong
  // must be able to work it again, which is the whole point of the model
  // answer appearing once they have tried.
  const canCheck =
    Boolean(choice[selected.id]) && answerLines.length > 0 && !posted[selected.id];

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Work inbox</h2>
          <p className="text-sm text-slate-600 mt-1 max-w-2xl">
            Documents arrive here instead of being picked from a menu. Read each one, decide what
            it actually is, then post the entry. The syllabus area stays hidden until you have
            committed — because working out what a thing is comes before knowing what to do with it.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setSeed(s => s + 1)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> New queue
          </button>
        </div>
      </div>

      {/* Queue summary */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-center gap-x-6 gap-y-2">
        <span className="text-sm font-bold text-slate-900">
          {cleared} of {items.length} cleared
        </span>
        <span className="text-xs text-slate-500">{items.length - attempted} still unopened</span>
        <span className="text-xs text-slate-500">
          Classified correctly: {classified} of {attempted} attempted
        </span>
        <span className="ml-auto text-[11px] font-semibold text-slate-400">
          Nothing here is marked until you press Check
        </span>
      </div>

      <div className="grid lg:grid-cols-[290px_1fr] gap-5 items-start">
        {/* The queue */}
        <aside className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-2">
            <Inbox className="w-4 h-4 text-slate-400" aria-hidden="true" />
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Incoming
            </span>
          </div>
          <ul className="divide-y divide-slate-100">
            {items.map(item => {
              const isActive = item.id === selected.id;
              const isOpen = Boolean(attempts[item.id]);
              const isDone = Boolean(posted[item.id]);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    data-testid="inbox-queue-item"
                    aria-current={isActive ? 'true' : undefined}
                    className={`w-full text-left px-4 py-3 transition ${
                      isActive ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold text-slate-500">
                        {item.event.document(ctx).ref}
                      </span>
                      {isDone ? (
                        <span className="text-[10px] font-bold text-emerald-600">POSTED</span>
                      ) : isOpen ? (
                        <span className="text-[10px] font-bold text-amber-600">CHECKED</span>
                      ) : (
                        <span className="text-[10px] font-bold text-slate-400">NEW</span>
                      )}
                    </div>
                    <p className="text-xs font-semibold text-slate-800 mt-0.5 truncate">
                      {item.event.document(ctx).from}
                    </p>
                    {/* Deliberately no topic here: the syllabus area is the
                        answer to the question, not a label on the envelope. */}
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* The document and the work */}
        <section className="space-y-5">
          {/* Source document */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs" data-testid="inbox-document">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-dashed border-slate-200">
              <span className="font-mono text-[11px] font-bold text-slate-700">{doc.ref}</span>
              <span className="text-[11px] font-semibold text-slate-500">From {doc.from}</span>
            </div>
            <p className="mt-3.5 text-sm leading-relaxed text-slate-800">{doc.narrative}</p>
            <ul className="mt-3.5 space-y-1.5">
              {doc.details.map((line, i) => (
                <li key={i} className="text-xs font-mono text-slate-600 bg-slate-50 rounded-lg px-2.5 py-1.5">
                  {line}
                </li>
              ))}
            </ul>
          </div>

          {/* Classification — the question the queue exists to ask */}
          <fieldset
            className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs"
            data-testid="inbox-classification"
          >
            <legend className="px-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">
              What is this?
            </legend>
            <p className="text-xs text-slate-500 mb-3">
              Pick what the document calls for. You are not told which standard it belongs to
              until you have said.
            </p>
            <div className="space-y-2">
              {selected.choices.map(c => {
                const isPicked = choice[selected.id] === c;
                const reveal = attempt && c === selected.answer;
                const wrongPick = attempt && isPicked && !attempt.classification;
                return (
                  <label
                    key={c}
                    className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-xs leading-snug cursor-pointer transition ${
                      reveal
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                        : wrongPick
                          ? 'border-red-300 bg-red-50 text-red-900'
                          : isPicked
                            ? 'border-slate-900 bg-slate-50 text-slate-900'
                            : 'border-slate-200 text-slate-700 hover:border-slate-300'
                    } ${attempt ? 'cursor-default' : ''}`}
                  >
                    <input
                      type="radio"
                      name={`classify-${selected.id}`}
                      value={c}
                      checked={isPicked}
                      disabled={Boolean(attempt)}
                      onChange={() => setChoice(prev => ({ ...prev, [selected.id]: c }))}
                      className="mt-0.5 shrink-0"
                      aria-label={c}
                    />
                    <span className="font-medium">{c}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {/* Journal */}
          <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white shadow-xs">
            <div className="grid grid-cols-[1fr_110px_110px_36px] gap-px bg-slate-200 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <div className="bg-slate-50 px-3 py-2">Account</div>
              <div className="bg-slate-50 px-3 py-2 text-right">Debit</div>
              <div className="bg-slate-50 px-3 py-2 text-right">Credit</div>
              <div className="bg-slate-50 px-3 py-2" aria-hidden="true" />
            </div>
            {(rows[selected.id] ?? []).map((row, i) => (
              <div key={i} className="grid grid-cols-[1fr_110px_110px_36px] gap-px bg-slate-100">
                <select
                  value={row.accountCode}
                  disabled={Boolean(posted[selected.id])}
                  onChange={e => updateRow(selected.id, i, { accountCode: e.target.value })}
                  aria-label={`Account for line ${i + 1}`}
                  className="bg-white px-3 py-2 text-xs text-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                >
                  <option value="">Select account…</option>
                  {accounts.map(a => (
                    <option key={a.code} value={a.code}>
                      {a.code} — {a.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={row.debit}
                  disabled={Boolean(posted[selected.id])}
                  onChange={e => updateRow(selected.id, i, { debit: e.target.value, credit: '' })}
                  aria-label={`Debit for line ${i + 1}`}
                  className="bg-white px-3 py-2 text-xs text-right text-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                />
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={row.credit}
                  disabled={Boolean(posted[selected.id])}
                  onChange={e => updateRow(selected.id, i, { credit: e.target.value, debit: '' })}
                  aria-label={`Credit for line ${i + 1}`}
                  className="bg-white px-3 py-2 text-xs text-right text-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
                />
                <button
                  type="button"
                  disabled={Boolean(posted[selected.id]) || (rows[selected.id] ?? []).length <= 1}
                  onClick={() => removeRow(selected.id, i)}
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
                disabled={Boolean(posted[selected.id])}
                onClick={() => addRow(selected.id)}
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add line
              </button>
              <div className="flex items-center gap-3 text-[11px] font-semibold">
                <span className="text-slate-500">Dr {exact(totalDr)}</span>
                <span className="text-slate-500">Cr {exact(totalCr)}</span>
                <span
                  className={
                    answerLines.length === 0
                      ? 'text-slate-400'
                      : balanced
                        ? 'text-emerald-600'
                        : 'text-red-600'
                  }
                >
                  {answerLines.length === 0
                    ? 'empty'
                    : balanced
                      ? 'balances'
                      : 'does not balance'}
                </span>
              </div>
            </div>
          </div>

          {/* Check */}
          {!posted[selected.id] && (
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={!canCheck}
                onClick={() => check(selected)}
                data-testid="inbox-check"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-40"
              >
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                {attempt ? 'Check again' : 'Check this document'}
              </button>
              {!choice[selected.id] && (
                <span className="text-[11px] text-slate-500">Classify it first.</span>
              )}
              {choice[selected.id] && answerLines.length === 0 && (
                <span className="text-[11px] text-slate-500">Enter the journal entry.</span>
              )}
              {attempt && !isPassing(attempt.journal) && (
                <span className="text-[11px] text-slate-500">
                  Not right yet — try again, or open the model answer.
                </span>
              )}
            </div>
          )}

          {/* Reveal — only ever reached after an attempt */}
          {attempt && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3" data-testid="inbox-reveal">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${
                    attempt.classification
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-red-50 text-red-700 border-red-200'
                  }`}
                >
                  {attempt.classification ? 'Right classification' : 'Misclassified'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${STATUS_STYLE[attempt.journal.status].badge}`}
                >
                  {STATUS_STYLE[attempt.journal.status].label}
                </span>
                <span className="text-[11px] font-semibold text-slate-600">
                  {attempt.journal.marksAwarded} / {attempt.journal.marksAvailable} marks
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[11px] font-bold text-slate-600">
                  {selected.topicLabel}
                </span>
              </div>

              <p className="text-xs text-slate-700 leading-relaxed">
                <span className="font-bold">{selected.event.title}.</span>{' '}
                {attempt.classification ? (
                  <>
                    You called it: <span className="font-semibold">{selected.answer}</span>.
                  </>
                ) : (
                  <>
                    You picked <span className="font-semibold">“{attempt.picked}”</span>; it was{' '}
                    <span className="font-semibold">{selected.answer}</span>.
                  </>
                )}
              </p>

              {attempt.journal.feedback.length > 0 && (
                <ul className="space-y-1">
                  {attempt.journal.feedback.map((f, i) => (
                    <li key={i} className="text-xs text-slate-700 leading-relaxed">
                      • {f}
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {isPassing(attempt.journal) && !posted[selected.id] && (
                  <button
                    type="button"
                    disabled={busyId === selected.id}
                    onClick={() => post(selected)}
                    data-testid="inbox-post"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-60"
                  >
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                    {busyId === selected.id ? 'Posting…' : 'Post to ledger'}
                  </button>
                )}
                {!isPassing(attempt.journal) && (
                  <button
                    type="button"
                    onClick={() => setShowAnswer(prev => ({ ...prev, [selected.id]: !prev[selected.id] }))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                  >
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                    {showAnswer[selected.id] ? 'Hide model answer' : 'Show model answer'}
                  </button>
                )}
              </div>

              {showAnswer[selected.id] && (
                <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Model answer
                  </p>
                  <ul className="space-y-0.5">
                    {selected.event.expected(ctx).map((line, i) => (
                      <li key={i} className="text-xs font-mono text-slate-800">
                        {line.debit > 0 ? 'Dr' : 'Cr'} {line.accountCode} —{' '}
                        {accounts.find(a => a.code === line.accountCode)?.name ?? line.accountCode}
                        {'  '}
                        {exact(line.debit > 0 ? line.debit : line.credit)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="text-xs text-slate-700 leading-relaxed">{selected.event.rationale}</p>
              <p className="text-[11px] font-semibold text-slate-500">{selected.event.standard}</p>

              {/* F-15 — first attempt and final attempt both stay on the
                  record: what was picked, what was written, how it was
                  graded, and the entry it became. */}
              {historyRows.length > 1 && (
                <div
                  className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5"
                  data-testid="inbox-history"
                >
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Attempt history — first try to now
                  </p>
                  <ul className="space-y-1">
                    {historyRows.map(row => (
                      <li
                        key={row.id}
                        className="text-[11px] leading-snug flex flex-wrap items-center gap-x-2 gap-y-0.5"
                      >
                        <span className="font-bold text-slate-700">#{row.attemptNo}</span>
                        <span
                          className={
                            row.classificationCorrect
                              ? 'text-emerald-700 font-semibold'
                              : 'text-red-700 font-semibold'
                          }
                        >
                          {row.classificationCorrect
                            ? `“${row.picked}” — right`
                            : `“${row.picked}” — misclassified`}
                        </span>
                        <span className="text-slate-600">{storedStatusLabel(row.gradeJson)}</span>
                        <span className="font-mono text-slate-500">
                          {linesSummary(parseLines(row.linesJson)) || 'no lines'}
                        </span>
                        {row.postedReference && (
                          <span className="text-emerald-700 font-bold">posted {row.postedReference}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {posted[selected.id] && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 space-y-1.5">
              <p className="text-xs font-bold text-emerald-700">
                Posted to the general ledger — the trial balance and the statements have moved with it.
              </p>
              <p className="text-[11px] text-emerald-900 leading-relaxed">
                The item stays in the queue as a record of what you cleared.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
