'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileWarning, Send, ShieldCheck } from 'lucide-react';
import { evaluateBatch, type Disposition, type ReviewDocument } from '@/lib/document-review';
import { MULTI_COMPANY_SCENARIOS } from '@/lib/scenarios';

interface DocRow extends ReviewDocument {
  disposition: Disposition | null;
  journalRef: string | null;
}

interface BatchState {
  documents: DocRow[];
  processed: boolean;
  result: {
    decided: number;
    pending: number;
    wrong: number;
    cleared: boolean;
    findings: string[];
  };
  fiscalYearEnd: string;
}

interface DocumentReviewViewProps {
  companyId: string;
  slug: string;
  fiscalYearEnd: string;
}

const money = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const CHOICES: Array<{ value: Disposition; label: string; hint: string }> = [
  { value: 'POST', label: 'Post', hint: 'Process it into the ledger' },
  { value: 'DEFER', label: 'Defer', hint: 'Hold it for the next period' },
  { value: 'RETURN', label: 'Return', hint: 'Send it back for approval' },
  { value: 'REJECT', label: 'Reject', hint: 'Refuse it as a duplicate' }
];

/**
 * A batch of supplier documents, each one decided before anything is let
 * into the ledger.
 *
 * Decisions are taken one at a time and judged all together: the screen
 * says how many are outstanding and, once everything is decided, whether
 * the batch is wrong and in what way — never which document is at fault.
 * That is the difference between a review and a quiz with four options,
 * and it is why the approval flag and the date are shown plainly while
 * the verdict on them is not.
 */
export function DocumentReviewView({ companyId, slug, fiscalYearEnd }: DocumentReviewViewProps) {
  const [state, setState] = useState<BatchState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Signed out there is no server to record a decision against, so the
  // batch is worked against the same rule locally and held here.
  const [guest, setGuest] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch(`/api/companies/${companyId}/document-review`, { cache: 'no-store' });
      if (res.status === 401 || res.status === 403) {
        const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug)?.reviewDocuments ?? [];
        setState(guestState(seed, fiscalYearEnd));
        setGuest(true);
        return;
      }
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Unable to load the document batch.');
      setState(body as BatchState);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load the document batch.');
    }
  }, [companyId, slug, fiscalYearEnd]);

  useEffect(() => {
    void load();
  }, [load]);

  async function choose(doc: DocRow, disposition: Disposition | null) {
    if (busy || state?.processed) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (guest) {
        setState(guestState(state!.documents, state!.fiscalYearEnd, {
          ...Object.fromEntries(state!.documents.map(d => [d.id, d.disposition])),
          [doc.id]: disposition
        }));
        return;
      }
      const res = await fetch(`/api/companies/${companyId}/document-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'decide', docId: doc.id, disposition })
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Unable to record that decision.');
      setState(body as BatchState);
      setNotice('Decision recorded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record that decision.');
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (busy || !state || state.processed) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (guest) {
        const check = evaluateLocally(state);
        if (!check.cleared) {
          setState(check.state);
          return;
        }
        setState({ ...check.state, processed: true });
        setNotice('Batch processed.');
        return;
      }
      const res = await fetch(`/api/companies/${companyId}/document-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'submit' })
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Unable to process the batch.');
      setState(body as BatchState);
      setNotice(
        (body as BatchState).processed
          ? 'Batch processed — the posted documents are now in the ledger.'
          : 'Batch not released.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process the batch.');
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return (
      <div className="space-y-4">
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">
          Document review — before close
        </h2>
        <div
          className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-500"
          data-testid="doc-loading"
        >
          {error || 'Loading the batch…'}
        </div>
      </div>
    );
  }

  const { documents, result, processed } = state;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">
            Document review — before close
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            {documents.length} supplier documents awaiting disposition · year end{' '}
            {state.fiscalYearEnd}
          </p>
        </div>
        {processed && (
          <span
            className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800"
            data-testid="doc-processed"
          >
            <ShieldCheck size={13} /> Batch processed
          </span>
        )}
      </div>

      {error && (
        <div
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
          data-testid="doc-error"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
          data-testid="doc-notice"
        >
          {notice}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-slate-900">The rules you are applying</h3>
          <p
            className="text-[11px] text-slate-500"
            data-testid="doc-progress"
          >
            {result.decided} of {documents.length} decided
            {result.pending > 0 && ` · ${result.pending} outstanding`}
          </p>
        </div>
        <ul className="mt-2 space-y-1 text-[11px] text-slate-600">
          <li>
            <span className="font-semibold">Cut-off</span> — a document dated after{' '}
            {state.fiscalYearEnd} is next period&rsquo;s cost, not this one&rsquo;s. Defer it.
          </li>
          <li>
            <span className="font-semibold">Approval</span> — a document that needs a sign-off and
            does not have one cannot be posted. Return it.
          </li>
          <li>
            <span className="font-semibold">Duplicate</span> — the same stock code, figure and day
            under two invoice numbers is one transaction entered twice. Keep the first, reject the
            later.
          </li>
        </ul>
      </div>

      {result.findings.length > 0 && (
        <div
          className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"
          data-testid="doc-findings"
        >
          {result.findings.map(f => (
            <p key={f}>{f}</p>
          ))}
        </div>
      )}

      <div className="space-y-3" data-testid="doc-list">
        {documents.map(doc => (
          <div
            key={doc.id}
            className={`rounded-xl border bg-white p-4 ${
              doc.disposition ? 'border-slate-200' : 'border-slate-300'
            }`}
            data-testid={`doc-${doc.reference}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-slate-900">{doc.reference}</span>
                  <span className="text-xs text-slate-500">{doc.counterparty}</span>
                  {doc.requiresApproval && !doc.approved && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800"
                      data-testid={`approval-${doc.reference}`}
                    >
                      <AlertTriangle size={10} /> Awaiting approval
                    </span>
                  )}
                  {doc.journalRef && (
                    <span className="text-[10px] font-semibold text-emerald-700">
                      {doc.journalRef}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  {doc.documentDate} · stock code <span className="font-medium">{doc.stockCode}</span>{' '}
                  · {money(doc.amount)} · would post to {doc.accountCode}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap gap-1.5">
                {CHOICES.map(c => (
                  <button
                    key={c.value}
                    type="button"
                    title={c.hint}
                    onClick={() => choose(doc, doc.disposition === c.value ? null : c.value)}
                    disabled={busy || processed}
                    aria-pressed={doc.disposition === c.value}
                    data-testid={`disposition-${c.value}-${doc.reference}`}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                      doc.disposition === c.value
                        ? c.value === 'POST'
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-300 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-900'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
        <p className="text-[11px] text-slate-600">
          {processed
            ? 'Every document has been dispositioned and the batch released. Nothing further can be changed.'
            : 'Nothing enters the ledger until the whole batch is decided and every decision is right — a batch that is partly processed is worse than one that is not processed at all.'}
        </p>
        <button
          type="button"
          onClick={submit}
          disabled={busy || processed || result.pending > 0}
          data-testid="doc-submit"
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {processed ? <CheckCircle2 size={14} /> : <Send size={14} />}
          {processed ? 'Processed' : 'Submit batch'}
        </button>
      </div>

      {!processed && result.pending > 0 && (
        <p className="flex items-center gap-1.5 text-[11px] text-slate-500" data-testid="doc-blocked">
          <FileWarning size={13} />
          Decide every document before submitting.
        </p>
      )}
    </div>
  );
}

/** What the scenarios seed — the same shape the route turns into records. */
type SeedDocument = {
  reference: string;
  counterparty: string;
  documentDate: string;
  stockCode: string;
  amount: number;
  accountCode: string;
  requiresApproval?: boolean;
  approved?: boolean;
};

/** The signed-out batch: the same seed, the same rule, held locally. */
function guestState(
  seed: SeedDocument[],
  fiscalYearEnd: string,
  choices: Record<string, Disposition | null> = {}
): BatchState {
  const documents: DocRow[] = seed.map((d, i) => ({
    id: `d${i}`,
    position: i,
    reference: d.reference,
    counterparty: d.counterparty,
    documentDate: d.documentDate,
    stockCode: d.stockCode,
    amount: d.amount,
    accountCode: d.accountCode,
    requiresApproval: d.requiresApproval ?? false,
    approved: d.approved ?? true,
    disposition: choices[`d${i}`] ?? null,
    journalRef: null
  }));

  // A placeholder result, replaced by the evaluation below — the batch
  // starts undecided, and this is what that looks like.
  const base: BatchState = {
    documents,
    processed: false,
    result: { decided: 0, pending: documents.length, wrong: 0, cleared: false, findings: [] },
    fiscalYearEnd
  };
  return evaluateLocally(base).state;
}

function evaluateLocally(state: BatchState): { state: BatchState; cleared: boolean } {
  const batch = evaluateBatch({
    documents: state.documents,
    choices: Object.fromEntries(state.documents.map(d => [d.id, d.disposition])),
    fiscalYearEnd: state.fiscalYearEnd,
    recordedReferences: []
  });

  return {
    cleared: batch.cleared,
    state: {
      ...state,
      result: {
        decided: batch.decided,
        pending: batch.pending,
        wrong: batch.wrong,
        cleared: batch.cleared,
        findings: batch.findings
      }
    }
  };
}
