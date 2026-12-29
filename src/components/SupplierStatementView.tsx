'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Handshake, ListChecks } from 'lucide-react';
import type {
  ItemChoice,
  LedgerLine,
  ReconcilingCandidate,
  Reconciliation,
  StatementLine
} from '@/lib/supplier-reconciliation';
import { buildFromSeed, withReconciliation } from '@/lib/supplier-reconciliation';
import { MULTI_COMPANY_SCENARIOS } from '@/lib/scenarios';

interface StatementHeader {
  id: string;
  supplier: string;
  reference: string;
  statementDate: string;
  reconciledAt: string | null;
}

interface Candidate extends ReconcilingCandidate {
  position: number;
  choice: ItemChoice | null;
}

interface StatementState {
  statement: StatementHeader;
  statementLines: StatementLine[];
  ledgerLines: LedgerLine[];
  candidates: Candidate[];
  reconciliation: Reconciliation;
}

interface SupplierStatementViewProps {
  companyId: string;
  /** Needed to find the template when there is no session to read from. */
  slug: string;
}

const money = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Two printouts of one month and the work of making them agree.
 *
 * The screen is deliberately built as a comparison rather than a form: the
 * two lists sit side by side because finding the difference *is* reading
 * them against each other, and the worksheet underneath only ever restates
 * what the student has already concluded from that reading. Nothing here
 * posts — a reconciliation explains the gap, and the corrections it
 * identifies are made through the ledger like any other entry.
 */
export function SupplierStatementView({ companyId, slug }: SupplierStatementViewProps) {
  const [state, setState] = useState<StatementState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Signed out: the statement is worked straight off the scenario template
  // and the choices are held here, because there is no session to record
  // them against. The arithmetic is identical either way.
  const [guest, setGuest] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch(`/api/companies/${companyId}/supplier-statement`, { cache: 'no-store' });
      if (res.status === 401 || res.status === 403) {
        const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug)?.supplierStatement;
        if (!seed) {
          setError('Sign in to work a supplier statement.');
          return;
        }
        const base = buildFromSeed(seed, companyId);
        setState(
          withReconciliation({
            ...base,
            candidates: base.candidates.map(c => ({ ...c, choice: null }))
          }) as StatementState
        );
        setGuest(true);
        return;
      }
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Unable to load the supplier statement.');
      setState(body as StatementState);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load the supplier statement.');
    }
  }, [companyId, slug]);

  useEffect(() => {
    void load();
  }, [load]);

  async function choose(candidate: Candidate, choice: ItemChoice | null) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (guest) {
        setState(prev =>
          prev
            ? (withReconciliation({
                ...prev,
                candidates: prev.candidates.map(c =>
                  c.id === candidate.id ? { ...c, choice } : c
                )
              }) as StatementState)
            : prev
        );
        setNotice('Decision recorded.');
        return;
      }
      const res = await fetch(`/api/companies/${companyId}/supplier-statement`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'choose', candidateId: candidate.id, choice })
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Unable to record that decision.');
      setState(body as StatementState);
      setNotice('Decision recorded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record that decision.');
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return (
      <div className="space-y-4">
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">
          Supplier statement reconciliation
        </h2>
        <div
          className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-500"
          data-testid="recon-loading"
        >
          {error || 'Loading the supplier statement…'}
        </div>
      </div>
    );
  }

  const { statement, statementLines, ledgerLines, candidates, reconciliation: r } = state;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">
            Supplier statement reconciliation
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            {statement.supplier} · {statement.reference} · statement dated{' '}
            {statement.statementDate}
          </p>
        </div>
        {r.reconciled && (
          <span
            className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800"
            data-testid="recon-reconciled"
          >
            <CheckCircle2 size={13} /> Reconciled
          </span>
        )}
      </div>

      {error && (
        <div
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
          data-testid="recon-error"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
          data-testid="recon-notice"
        >
          {notice}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <ListPanel
          title={`Their statement — ${statement.supplier}`}
          testId="statement-lines"
          totalId="statement-total"
          lines={statementLines}
          emptyHint="The supplier has recorded nothing against you this period."
        />
        <ListPanel
          title="Your purchase day book"
          testId="ledger-lines"
          totalId="ledger-total"
          lines={ledgerLines}
          emptyHint="You have recorded nothing against this supplier this period."
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4" data-testid="recon-worksheet">
        <h3 className="text-sm font-bold text-slate-900">The reconciliation</h3>
        <p className="mt-1 text-xs text-slate-500">
          Start from your own balance and adjust it towards theirs. An item on their statement that
          you have not recorded moves your balance up or down to meet it; an item in your books that
          they have not raised comes back out again.
        </p>

        <div className="mt-3 space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-4 rounded-lg bg-slate-50 px-3 py-2">
            <span className="text-slate-600">Balance per your purchase day book</span>
            <span className="font-semibold tabular-nums text-slate-900" data-testid="ledger-balance">
              {money(r.ledgerBalance)}
            </span>
          </div>

          {r.rows.map(row => (
            <div
              key={row.candidate.id}
              className="flex items-center justify-between gap-4 px-3 py-1.5"
              data-testid="worksheet-row"
            >
              <span className="text-slate-600">
                {row.choice === 'ADD' ? 'Add' : 'Deduct'} — {row.candidate.description}
              </span>
              <span
                className={`font-semibold tabular-nums ${
                  row.effect >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
                data-testid="worksheet-effect"
              >
                {row.effect >= 0 ? '+' : '−'}
                {money(Math.abs(row.effect))}
              </span>
            </div>
          ))}

          <div className="flex items-center justify-between gap-4 rounded-lg bg-slate-50 px-3 py-2">
            <span className="text-slate-600">Adjusted balance</span>
            <span
              className="font-semibold tabular-nums text-slate-900"
              data-testid="adjusted-balance"
            >
              {money(r.adjustedLedger)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 px-3 py-1.5">
            <span className="text-slate-600">Balance per their statement</span>
            <span
              className="font-semibold tabular-nums text-slate-900"
              data-testid="statement-balance"
            >
              {money(r.statementBalance)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-slate-200 px-3 pt-2">
            <span className="font-semibold text-slate-900">Difference</span>
            <span
              className={`font-bold tabular-nums ${
                r.residual === 0 ? 'text-emerald-700' : 'text-rose-700'
              }`}
              data-testid="recon-difference"
            >
              {money(r.residual)}
            </span>
          </div>
        </div>

        {r.findings.length > 0 && (
          <div
            className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            data-testid="recon-findings"
          >
            {r.findings.map(f => (
              <p key={f}>{f}</p>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center gap-2">
          <ListChecks size={15} className="text-slate-500" />
          <h3 className="text-sm font-bold text-slate-900">Items put forward as explanations</h3>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Each one has been raised as a possible reason for the gap. Check it against{' '}
          <span className="font-semibold">both</span> lists before you accept it: an item already
          agreed by both sides is not a difference, and one that appears on neither list belongs to
          another period entirely.
        </p>

        <div className="mt-3 space-y-2" data-testid="candidate-list">
          {candidates.map(candidate => (
            <div
              key={candidate.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
              data-testid={`candidate-${candidate.reference}`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-slate-800">{candidate.description}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {candidate.reference} · {candidate.date} · {money(candidate.amount)}
                  {candidate.choice && (
                    <span className="ml-2 font-semibold text-slate-600">
                      — {CHOICE_LABEL[candidate.choice]}
                    </span>
                  )}
                </p>
              </div>

              <div className="flex shrink-0 gap-1.5">
                <ChoiceButton
                  label="Rule out"
                  testId={`rule-out-${candidate.reference}`}
                  active={candidate.choice === 'IGNORE'}
                  disabled={busy}
                  onClick={() => choose(candidate, candidate.choice === 'IGNORE' ? null : 'IGNORE')}
                />
                <ChoiceButton
                  label="Add"
                  testId={`add-${candidate.reference}`}
                  active={candidate.choice === 'ADD'}
                  disabled={busy}
                  onClick={() => choose(candidate, candidate.choice === 'ADD' ? null : 'ADD')}
                />
                <ChoiceButton
                  label="Deduct"
                  testId={`deduct-${candidate.reference}`}
                  active={candidate.choice === 'DEDUCT'}
                  disabled={busy}
                  onClick={() => choose(candidate, candidate.choice === 'DEDUCT' ? null : 'DEDUCT')}
                />
              </div>
            </div>
          ))}
        </div>

        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-500" data-testid="recon-progress">
          <Handshake size={13} />
          {r.reviewed} of {candidates.length} reviewed · {r.rejected} ruled out ·{' '}
          {r.pending} still to look at
        </p>
      </div>
    </div>
  );
}

const CHOICE_LABEL: Record<ItemChoice, string> = {
  IGNORE: 'Ruled out',
  ADD: 'Added',
  DEDUCT: 'Deducted'
};

function ChoiceButton({
  label,
  testId,
  active,
  disabled,
  onClick
}: {
  label: string;
  testId: string;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      aria-pressed={active}
      className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
        active
          ? 'border-slate-900 bg-slate-900 text-white'
          : 'border-slate-300 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-900'
      } disabled:opacity-50`}
    >
      {label}
    </button>
  );
}

function ListPanel({
  title,
  testId,
  totalId,
  lines,
  emptyHint
}: {
  title: string;
  testId: string;
  totalId: string;
  lines: Array<{ id: string; date: string; reference: string; debit: number; credit: number }>;
  emptyHint: string;
}) {
  const total = lines.reduce((sum, l) => sum + l.debit - l.credit, 0);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-bold text-slate-900">{title}</h3>
      {lines.length === 0 ? (
        <div className="mt-3 rounded-lg border border-dashed border-slate-300 px-3 py-6 text-center text-xs text-slate-500">
          {emptyHint}
        </div>
      ) : (
        <table className="mt-3 w-full text-xs">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-slate-400">
              <th className="pb-1 font-semibold">Date</th>
              <th className="pb-1 font-semibold">Ref</th>
              <th className="pb-1 text-right font-semibold">Dr</th>
              <th className="pb-1 text-right font-semibold">Cr</th>
            </tr>
          </thead>
          <tbody data-testid={testId}>
            {lines.map(line => (
              <tr key={line.id} className="border-t border-slate-100" data-testid={`${testId}-row`}>
                <td className="py-1.5 pr-2 text-slate-600">{line.date}</td>
                <td className="py-1.5 pr-2 font-medium text-slate-800">{line.reference}</td>
                <td className="py-1.5 pr-2 text-right tabular-nums text-slate-700">
                  {line.debit ? money(line.debit) : '—'}
                </td>
                <td className="py-1.5 text-right tabular-nums text-slate-700">
                  {line.credit ? money(line.credit) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-200">
              <td colSpan={2} className="pt-1.5 text-[11px] font-semibold text-slate-500">
                Balance
              </td>
              <td colSpan={2} className="pt-1.5 text-right font-bold tabular-nums text-slate-900" data-testid={totalId}>
                {money(total)}
              </td>
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}
