'use client';

import React, { useState } from 'react';
import { Plus, FileText, Receipt, Undo2 } from 'lucide-react';
import type { AccountDef } from '@/lib/accounting-engine';
import { ACCT } from '@/lib/account-codes';
import type { DocumentType } from '@/lib/source-documents';

export interface InvoiceRecord {
  id: string;
  type: DocumentType;
  number: string;
  /** Set on a credit/debit note: the document it reverses. */
  againstNumber?: string | null;
  counterparty: string;
  issueDate: string;
  dueDate: string;
  netAmount: number;
  taxRate: number;
  taxAmount: number;
  totalAmount: number;
  accountCode: string;
  status: 'OPEN' | 'PAID';
}

export interface CreateDocPayload {
  type: DocumentType;
  number: string;
  counterparty: string;
  issueDate: string;
  dueDate: string;
  netAmount: number;
  taxRate: number;
  accountCode: string;
  againstNumber?: string;
}

interface InvoicesBillsViewProps {
  invoices: InvoiceRecord[];
  accounts: AccountDef[];
  onCreateDoc: (payload: CreateDocPayload) => Promise<void>;
}

const fmt = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

const isNote = (type: DocumentType) => type === 'CREDIT_NOTE' || type === 'DEBIT_NOTE';

/**
 * Amounts on a note are bracketed, the way a credit reads in a ledger.
 * A credit note showing a bare positive figure beside the invoice it
 * reverses reads as a second sale rather than the undoing of one.
 */
const cell = (doc: InvoiceRecord, n: number) => (isNote(doc.type) ? `(${fmt(n)})` : fmt(n));

const TYPE_LABELS: Record<DocumentType, string> = {
  INVOICE: 'Sales invoice',
  BILL: 'Supplier bill',
  CREDIT_NOTE: 'Credit note',
  DEBIT_NOTE: 'Debit note'
};

function docIcon(type: DocumentType) {
  switch (type) {
    case 'INVOICE':
      return <FileText className="w-3.5 h-3.5 text-brand-700" />;
    case 'CREDIT_NOTE':
      return <Undo2 className="w-3.5 h-3.5 text-brand-700" />;
    case 'BILL':
      return <Receipt className="w-3.5 h-3.5 text-amber-600" />;
    case 'DEBIT_NOTE':
      return <Undo2 className="w-3.5 h-3.5 text-amber-600" />;
  }
}

/** The reversal form, while a note is being struck against one document. */
interface ReversalDraft {
  source: InvoiceRecord;
  noteType: 'CREDIT_NOTE' | 'DEBIT_NOTE';
  number: string;
  netAmount: string;
}

export function InvoicesBillsView({ invoices, accounts, onCreateDoc }: InvoicesBillsViewProps) {
  const [type, setType] = useState<'INVOICE' | 'BILL'>('INVOICE');
  const [number, setNumber] = useState('INV-2025-505');
  const [counterparty, setCounterparty] = useState('');
  const [netAmount, setNetAmount] = useState('5000');
  const [taxRate, setTaxRate] = useState('20');
  const [accountCode, setAccountCode] = useState('4000');
  const [reversal, setReversal] = useState<ReversalDraft | null>(null);
  const [noteError, setNoteError] = useState('');
  const [busy, setBusy] = useState(false);

  const filteredAccounts = accounts.filter(a => (type === 'INVOICE' ? a.category === 'Income' : a.category === 'Expense' || a.code === '1220'));

  /** Net value already handed back against a document by its notes. */
  const reversedValue = (doc: InvoiceRecord) =>
    invoices
      .filter(i => i.againstNumber === doc.number && i.type !== doc.type)
      .reduce((sum, i) => sum + i.netAmount, 0);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!counterparty.trim() || Number(netAmount) <= 0) return;
    setBusy(true);
    try {
      await onCreateDoc({
        type,
        number: number.trim() || `${type}-${Date.now().toString().slice(-4)}`,
        counterparty: counterparty.trim(),
        issueDate: '2025-12-30',
        dueDate: '2026-01-29',
        netAmount: Number(netAmount),
        taxRate: Number(taxRate) || 0,
        accountCode
      });
      setCounterparty('');
      setNumber(type === 'INVOICE' ? `INV-2025-${Math.floor(510 + Math.random() * 400)}` : `BILL-${Math.floor(900 + Math.random() * 99)}`);
    } catch {
      // The shell has already surfaced the reason to the user.
    } finally {
      setBusy(false);
    }
  }

  function startReversal(doc: InvoiceRecord) {
    const noteType = doc.type === 'INVOICE' ? 'CREDIT_NOTE' : 'DEBIT_NOTE';
    setNoteError('');
    setReversal({
      source: doc,
      noteType,
      number: `${noteType === 'CREDIT_NOTE' ? 'CN' : 'DN'}-2025-${Math.floor(100 + Math.random() * 899)}`,
      netAmount: String(doc.netAmount)
    });
  }

  async function submitReversal(e: React.FormEvent) {
    e.preventDefault();
    if (!reversal) return;
    const { source, noteType } = reversal;
    const net = Number(reversal.netAmount);
    const remaining = source.netAmount - reversedValue(source);

    // A note cannot hand back more than the document still stands for.
    // Crediting the full invoice twice would leave revenue overstated in
    // the opposite direction, which is exactly the mistake this control
    // exists to stop.
    if (!(net > 0)) {
      setNoteError('Enter an amount greater than zero.');
      return;
    }
    if (net > remaining) {
      setNoteError(
        `This document still stands for ${fmt(remaining)} — a note cannot exceed it.`
      );
      return;
    }

    setBusy(true);
    try {
      await onCreateDoc({
        type: noteType,
        number: reversal.number.trim() || `${noteType}-${Date.now().toString().slice(-4)}`,
        counterparty: source.counterparty,
        issueDate: '2025-12-30',
        dueDate: '2026-01-29',
        netAmount: net,
        taxRate: source.taxRate,
        accountCode: source.accountCode,
        againstNumber: source.number
      });
      setReversal(null);
      setNoteError('');
    } catch {
      // The shell has already surfaced the reason to the user.
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Invoicing (AR) &amp; Supplier Bills (AP)</h2>
        <p className="text-sm text-slate-600 mt-1">
          Issue sales invoices or record supplier bills — FA Studio automatically posts the double-entry journal to the General Ledger.
          When goods come back or a supplier credits you, strike a credit or debit note against the original document: it reverses the revenue, gives the output tax back and reduces the control account.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">Create New Document (Auto-Posts to GL)</h3>
          <div className="inline-flex rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => { setType('INVOICE'); setAccountCode('4000'); setNumber('INV-2025-505'); }}
              className={`px-3 py-1 rounded-lg text-xs font-semibold ${type === 'INVOICE' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Sales Invoice (AR)
            </button>
            <button
              type="button"
              onClick={() => { setType('BILL'); setAccountCode('5000'); setNumber('BILL-905'); }}
              className={`px-3 py-1 rounded-lg text-xs font-semibold ${type === 'BILL' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Supplier Bill (AP)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Document #</label>
            <input value={number} onChange={e => setNumber(e.target.value)} required className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">{type === 'INVOICE' ? 'Customer Name' : 'Supplier Name'}</label>
            <input value={counterparty} onChange={e => setCounterparty(e.target.value)} placeholder="e.g. Acme Corp" required className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Net Amount ($)</label>
            <input type="number" min="1" value={netAmount} onChange={e => setNetAmount(e.target.value)} required className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs tabular-nums" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Sales Tax (%)</label>
            <input type="number" min="0" max="50" value={taxRate} onChange={e => setTaxRate(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs tabular-nums" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Ledger Account</label>
            <select value={accountCode} onChange={e => setAccountCode(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white">
              {filteredAccounts.map(a => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
          <div className="text-xs text-slate-600 tabular-nums">
            Gross Total: <strong className="text-slate-900">{fmt(Number(netAmount || 0) * (1 + Number(taxRate || 0) / 100))}</strong>
          </div>
          <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-60">
            <Plus className="w-4 h-4" />
            <span>{busy ? 'Posting...' : `Issue ${type === 'INVOICE' ? 'Invoice' : 'Bill'} & Post Journal`}</span>
          </button>
        </div>
      </form>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="py-3 px-4 text-left">Type / Ref</th>
                <th className="py-3 px-4 text-left">Counterparty</th>
                <th className="py-3 px-4 text-left">Due Date</th>
                <th className="py-3 px-4 text-right">Net</th>
                <th className="py-3 px-4 text-right">Tax</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4 text-right">Status</th>
                <th className="py-3 px-4 text-right">Returns</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {invoices.map(doc => {
                const isOriginal = doc.type === 'INVOICE' || doc.type === 'BILL';
                const alreadyReversed = isOriginal ? reversedValue(doc) : 0;
                const remaining = doc.netAmount - alreadyReversed;
                const canReverse = isOriginal && doc.status === 'OPEN' && remaining > 0;
                const draft = reversal?.source.id === doc.id ? reversal : null;

                return (
                  <React.Fragment key={doc.id}>
                    <tr data-testid="invoice-row" className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-bold text-slate-900">
                        <span className="flex items-center gap-2">
                          {docIcon(doc.type)}
                          <span>{doc.number}</span>
                          {doc.againstNumber && (
                            <span className="text-[10px] font-medium text-slate-500">vs {doc.againstNumber}</span>
                          )}
                        </span>
                        <span className="block pl-5 text-[10px] font-medium text-slate-500">
                          {TYPE_LABELS[doc.type]}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-700">{doc.counterparty}</td>
                      <td className="py-3 px-4 text-slate-500">{doc.dueDate}</td>
                      <td className="py-3 px-4 text-right">{cell(doc, doc.netAmount)}</td>
                      <td className="py-3 px-4 text-right text-slate-500">{cell(doc, doc.taxAmount)}</td>
                      <td className="py-3 px-4 text-right font-bold text-slate-900">{cell(doc, doc.totalAmount)}</td>
                      <td className="py-3 px-4 text-right">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${doc.status === 'PAID' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                          {doc.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {alreadyReversed > 0 ? (
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${remaining > 0 ? 'bg-sky-100 text-sky-800' : 'bg-slate-200 text-slate-700'}`}>
                            {remaining > 0 ? `${fmt(alreadyReversed)} credited` : 'Fully credited'}
                          </span>
                        ) : canReverse ? (
                          <button
                            type="button"
                            data-testid="credit-note"
                            onClick={() => startReversal(doc)}
                            className="px-2.5 py-1 rounded-lg border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            {doc.type === 'INVOICE' ? 'Credit note' : 'Debit note'}
                          </button>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    </tr>

                    {draft && (
                      <tr className="bg-slate-50">
                        <td colSpan={8} className="px-4 py-4">
                          <form data-testid="credit-note-form" onSubmit={submitReversal} className="space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <h4 className="text-xs font-bold text-slate-900">
                                Strike a {draft.noteType === 'CREDIT_NOTE' ? 'credit note' : 'debit note'} against {draft.source.number}
                              </h4>
                              <button
                                type="button"
                                onClick={() => { setReversal(null); setNoteError(''); }}
                                className="text-[11px] font-semibold text-slate-500 hover:text-slate-800"
                              >
                                Cancel
                              </button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Note #</label>
                                <input
                                  value={draft.number}
                                  onChange={e => setReversal({ ...draft, number: e.target.value })}
                                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                                  Net credited ({fmt(remaining)} still stands)
                                </label>
                                <input
                                  type="number"
                                  min="1"
                                  max={remaining}
                                  value={draft.netAmount}
                                  onChange={e => { setReversal({ ...draft, netAmount: e.target.value }); setNoteError(''); }}
                                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs tabular-nums bg-white"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Reverses</label>
                                <input
                                  readOnly
                                  value={`${draft.source.number} — ${draft.source.counterparty}`}
                                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-slate-100 text-slate-600"
                                />
                              </div>
                            </div>

                            {noteError && (
                              <p role="alert" className="text-[11px] font-semibold text-rose-600">{noteError}</p>
                            )}

                            <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-200">
                              <p className="text-[11px] text-slate-600">
                                {draft.noteType === 'CREDIT_NOTE' ? (
                                  <>
                                    Runs the original sale backwards: <strong>Dr {draft.source.accountCode}</strong>
                                    {draft.source.taxRate > 0 && (
                                      <> and <strong>Dr {ACCT.SALES_TAX}</strong> output tax</>
                                    )}
                                    , <strong>Cr {ACCT.RECEIVABLES}</strong> receivables.
                                  </>
                                ) : (
                                  <>
                                    Runs the original purchase backwards: <strong>Dr {ACCT.PAYABLES}</strong>{' '}
                                    payables, <strong>Cr {draft.source.accountCode}</strong> expense.
                                  </>
                                )}
                              </p>
                              <button
                                type="submit"
                                data-testid="credit-note-submit"
                                disabled={busy}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-60"
                              >
                                <Undo2 className="w-4 h-4" />
                                <span>{busy ? 'Posting...' : 'Issue & Post Journal'}</span>
                              </button>
                            </div>
                          </form>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
