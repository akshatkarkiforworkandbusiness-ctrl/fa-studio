'use client';

import React, { useEffect, useState } from 'react';
import { Plus, Package, Truck, ClipboardCheck, X } from 'lucide-react';
import type { AccountDef } from '@/lib/accounting-engine';
import {
  buildThreeWayMatch,
  MATCH_LABELS,
  purchaseOrderValue,
  receiptValue,
  STATUS_LABELS
} from '@/lib/purchase-cycle';
import type { BilledLine, MatchVerdict, PurchaseOrder } from '@/lib/purchase-cycle';

interface PurchaseCycleViewProps {
  purchaseOrders: PurchaseOrder[];
  accounts: AccountDef[];
  onCreateOrder: (input: {
    number: string;
    supplier: string;
    issueDate: string;
    lines: Array<{ description: string; quantity: number; unitPrice: number }>;
  }) => Promise<void>;
  onRecordReceipt: (orderId: string, input: {
    grnNumber: string;
    grnDate: string;
    quantities: number[];
  }) => Promise<void>;
  onPostBill: (orderId: string, input: {
    invoiceNumber: string;
    issueDate: string;
    dueDate: string;
    billed: BilledLine[];
    taxRate: number;
    accountCode: string;
  }) => Promise<void>;
}

interface DraftLine {
  description: string;
  quantity: string;
  unitPrice: string;
}

interface ReceiveDraft {
  orderId: string;
  grnNumber: string;
  quantities: string[];
}

interface BillingDraft {
  orderId: string;
  invoiceNumber: string;
  taxRate: string;
  accountCode: string;
  rows: Array<{ description: string; quantity: string; unitPrice: string }>;
}

const num = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const money = (n: number) =>
  Number.isInteger(n)
    ? `$${n.toLocaleString('en-US')}`
    : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

const VERDICT_STYLES: Record<MatchVerdict, string> = {
  MATCHED: 'bg-emerald-100 text-emerald-800',
  RECEIPT_SHORT: 'bg-sky-100 text-sky-800',
  NOTHING_RECEIVED: 'bg-slate-200 text-slate-700',
  QUANTITY_VARIANCE: 'bg-rose-100 text-rose-800',
  PRICE_VARIANCE: 'bg-rose-100 text-rose-800',
  OVER_BILLED: 'bg-rose-100 text-rose-800'
};

const STATUS_STYLES: Record<PurchaseOrder['status'], string> = {
  ORDERED: 'bg-slate-100 text-slate-700',
  RECEIVED: 'bg-amber-100 text-amber-800',
  POSTED: 'bg-emerald-100 text-emerald-800'
};

export function PurchaseCycleView({
  purchaseOrders,
  accounts,
  onCreateOrder,
  onRecordReceipt,
  onPostBill
}: PurchaseCycleViewProps) {
  const [creating, setCreating] = useState(false);
  const [poNumber, setPoNumber] = useState('PO-1001');
  const [supplier, setSupplier] = useState('');
  const [draftLines, setDraftLines] = useState<DraftLine[]>([
    { description: '', quantity: '10', unitPrice: '50' }
  ]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [receiving, setReceiving] = useState<ReceiveDraft | null>(null);
  const [billing, setBilling] = useState<BillingDraft | null>(null);
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // A freshly raised order opens itself, so the three steps are waiting
  // rather than behind another click.
  useEffect(() => {
    if (!pendingSelect) return;
    const found = purchaseOrders.find(o => o.number === pendingSelect);
    if (!found) return;
    setSelectedId(found.id);
    setPendingSelect(null);
    setCreating(false);
  }, [purchaseOrders, pendingSelect]);

  const selected = purchaseOrders.find(o => o.id === selectedId) ?? null;
  const billingActive = Boolean(selected && billing && billing.orderId === selected.id);
  const receivingActive = Boolean(selected && receiving && receiving.orderId === selected.id);

  const billedLines: BilledLine[] =
    selected && billingActive && billing
      ? billing.rows.map(row => ({
          description: row.description,
          quantity: num(row.quantity),
          unitPrice: num(row.unitPrice)
        }))
      : [];

  const match =
    selected && billingActive ? buildThreeWayMatch(selected, billedLines) : null;

  const purchaseAccounts = accounts.filter(a => a.category === 'Expense' || a.code === '1220');

  function startReceiving(order: PurchaseOrder) {
    setError('');
    setReceiving({
      orderId: order.id,
      grnNumber: `GRN-${4400 + purchaseOrders.length + 1}`,
      // Key what is expected to arrive, then correct it to what actually
      // turned up — which is how a delivery note is filled in at the door.
      quantities: order.lines.map(l => String(l.quantity))
    });
  }

  function startBilling(order: PurchaseOrder) {
    setError('');
    setBilling({
      orderId: order.id,
      invoiceNumber: `BILL-PO-${order.number.replace(/^PO-/, '')}`,
      taxRate: '0',
      accountCode: purchaseAccounts.find(a => a.code === '5000')?.code ?? purchaseAccounts[0]?.code ?? '',
      // The invoice is expected to agree with the delivery, so it starts
      // there. Change a figure to what the supplier has actually billed and
      // the match will say so before anything reaches the ledger.
      rows: order.lines.map(l => ({
        description: l.description,
        quantity: String(l.quantityReceived),
        unitPrice: String(l.unitPrice)
      }))
    });
  }

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    const lines = draftLines
      .filter(l => l.description.trim() && num(l.quantity) > 0)
      .map(l => ({ description: l.description.trim(), quantity: num(l.quantity), unitPrice: num(l.unitPrice) }));
    if (!supplier.trim() || lines.length === 0) return;
    setBusy(true);
    setError('');
    try {
      // Resolved once: the fallback is a timestamp, so computing it twice
      // could hand `pendingSelect` a number the register never receives and
      // leave the new order sitting there unopened.
      const number = poNumber.trim() || `PO-${Date.now().toString().slice(-4)}`;
      await onCreateOrder({
        number,
        supplier: supplier.trim(),
        issueDate: '2025-12-01',
        lines
      });
      setPendingSelect(number);
      setSupplier('');
      setDraftLines([{ description: '', quantity: '10', unitPrice: '50' }]);
      setPoNumber(`PO-${1001 + purchaseOrders.length + 1}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The order could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function submitReceipt(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !receiving) return;
    setBusy(true);
    setError('');
    try {
      await onRecordReceipt(selected.id, {
        grnNumber: receiving.grnNumber.trim() || 'GRN-UNNUMBERED',
        grnDate: '2025-12-08',
        quantities: receiving.quantities.map(num)
      });
      setReceiving(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The receipt could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  async function submitBill() {
    if (!selected || !billing || !match?.postable) return;
    setBusy(true);
    setError('');
    try {
      await onPostBill(selected.id, {
        invoiceNumber: billing.invoiceNumber.trim(),
        issueDate: '2025-12-15',
        dueDate: '2026-01-14',
        billed: billedLines,
        taxRate: num(billing.taxRate),
        accountCode: billing.accountCode
      });
      setBilling(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The bill could not be posted.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Purchase Cycle — Procure to Pay</h2>
        <p className="text-sm text-slate-600 mt-1">
          Raise the order, record what arrived, then key the supplier's invoice. Three documents have to agree
          before money leaves: the <strong>purchase order</strong> says what was agreed, the{' '}
          <strong>goods received note</strong> says what turned up, and the <strong>invoice</strong> says what
          is being asked for. Post only when all three match — the app blocks anything else and names the
          difference.
        </p>
      </div>

      {/* ---------------------------------------------------------- raise */}
      {!creating ? (
        <button
          type="button"
          data-testid="raise-order"
          onClick={() => { setCreating(true); setError(''); }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs"
        >
          <Plus className="w-4 h-4" />
          Raise a purchase order
        </button>
      ) : (
        <form onSubmit={submitCreate} className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">New purchase order — posts nothing yet</h3>
            <button type="button" onClick={() => setCreating(false)} className="text-slate-400 hover:text-slate-700">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Order #</label>
              <input value={poNumber} onChange={e => setPoNumber(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Supplier</label>
              <input value={supplier} onChange={e => setSupplier(e.target.value)} placeholder="e.g. Northgate Metals" required className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-12 gap-2 text-[11px] font-semibold text-slate-500">
              <span className="col-span-6">Description</span>
              <span className="col-span-2">Qty</span>
              <span className="col-span-3">Unit price ($)</span>
              <span className="col-span-1" />
            </div>
            {draftLines.map((line, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 items-center">
                <input
                  value={line.description}
                  onChange={e => setDraftLines(draftLines.map((l, j) => (j === i ? { ...l, description: e.target.value } : l)))}
                  placeholder="Steel casing"
                  className="col-span-6 px-3 py-2 rounded-xl border border-slate-300 text-xs"
                />
                <input
                  type="number" min="0" step="any"
                  value={line.quantity}
                  onChange={e => setDraftLines(draftLines.map((l, j) => (j === i ? { ...l, quantity: e.target.value } : l)))}
                  className="col-span-2 px-3 py-2 rounded-xl border border-slate-300 text-xs tabular-nums"
                />
                <input
                  type="number" min="0" step="any"
                  value={line.unitPrice}
                  onChange={e => setDraftLines(draftLines.map((l, j) => (j === i ? { ...l, unitPrice: e.target.value } : l)))}
                  className="col-span-3 px-3 py-2 rounded-xl border border-slate-300 text-xs tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => setDraftLines(draftLines.length > 1 ? draftLines.filter((_, j) => j !== i) : draftLines)}
                  className="col-span-1 text-slate-400 hover:text-rose-600 text-xs"
                  aria-label="Remove line"
                >
                  <X className="w-3.5 h-3.5 mx-auto" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setDraftLines([...draftLines, { description: '', quantity: '', unitPrice: '' }])}
              className="text-[11px] font-semibold text-brand-700 hover:text-brand-800"
            >
              + Add line
            </button>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-100">
            <p className="text-[11px] text-slate-500">
              An order is a commitment, not a transaction — no journal is posted until the bill does.
            </p>
            <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-60">
              {busy ? 'Saving...' : 'Raise order'}
            </button>
          </div>
        </form>
      )}

      {/* ------------------------------------------------------- register */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">Order register</h3>
          <span className="text-[11px] text-slate-500 tabular-nums">{purchaseOrders.length} order(s)</span>
        </div>

        {purchaseOrders.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <Package className="w-6 h-6 mx-auto text-slate-300 mb-2" />
            <p className="text-xs text-slate-500">
              No purchase orders yet. Raise one to run the cycle: order → delivery → invoice → three-way match.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4 text-left">Order / Supplier</th>
                  <th className="py-3 px-4 text-right">Ordered</th>
                  <th className="py-3 px-4 text-right">Received</th>
                  <th className="py-3 px-4 text-left">Goods in</th>
                  <th className="py-3 px-4 text-left">Bill</th>
                  <th className="py-3 px-4 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {purchaseOrders.map(order => (
                  <tr
                    key={order.id}
                    data-testid="purchase-row"
                    onClick={() => { setSelectedId(order.id); setReceiving(null); setBilling(null); setError(''); }}
                    className={`cursor-pointer hover:bg-slate-50 ${selectedId === order.id ? 'bg-brand-50' : ''}`}
                  >
                    <td className="py-3 px-4">
                      <span className="font-bold text-slate-900 block">{order.number}</span>
                      <span className="text-slate-500">{order.supplier}</span>
                    </td>
                    <td className="py-3 px-4 text-right">{money(purchaseOrderValue(order))}</td>
                    <td className="py-3 px-4 text-right">{money(receiptValue(order))}</td>
                    <td className="py-3 px-4 text-slate-600">{order.grnNumber ?? '—'}</td>
                    <td className="py-3 px-4 text-slate-600">{order.invoiceNumber ?? '—'}</td>
                    <td className="py-3 px-4 text-right">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${STATUS_STYLES[order.status]}`}>
                        {STATUS_LABELS[order.status]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ---------------------------------------------------------- steps */}
      {selected && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {selected.number} — {selected.supplier}
              </h3>
              <p className="text-[11px] text-slate-500">
                Raised {selected.issueDate}
                {selected.grnDate && ` · received ${selected.grnDate}`}
                {selected.invoiceNumber && ` · billed ${selected.invoiceNumber}`}
              </p>
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${STATUS_STYLES[selected.status]}`}>
              {STATUS_LABELS[selected.status]}
            </span>
          </div>

          <div className="p-5 space-y-6">
            {/* Step 1 — the order */}
            <section>
              <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wide flex items-center gap-1.5 mb-3">
                <Package className="w-3.5 h-3.5 text-slate-400" /> Step 1 — What we agreed to buy
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-[11px] text-slate-500 uppercase border-b border-slate-200">
                    <tr>
                      <th className="py-2 pr-3 text-left">Line</th>
                      <th className="py-2 pr-3 text-right">Qty ordered</th>
                      <th className="py-2 pr-3 text-right">Unit price</th>
                      <th className="py-2 text-right">Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {selected.lines.map((line, i) => (
                      <tr key={i}>
                        <td className="py-2 pr-3 text-slate-700">{line.description}</td>
                        <td className="py-2 pr-3 text-right">{qty(line.quantity)}</td>
                        <td className="py-2 pr-3 text-right">{money(line.unitPrice)}</td>
                        <td className="py-2 text-right font-semibold text-slate-900">
                          {money(line.quantity * line.unitPrice)}
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td className="py-2 pr-3 text-[11px] font-semibold text-slate-500 uppercase">Order total</td>
                      <td colSpan={2} />
                      <td className="py-2 text-right font-bold text-slate-900">{money(purchaseOrderValue(selected))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            {/* Step 2 — the delivery */}
            <section className="pt-4 border-t border-slate-100">
              <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wide flex items-center gap-1.5 mb-3">
                <Truck className="w-3.5 h-3.5 text-slate-400" /> Step 2 — What actually arrived
              </h4>

              {selected.status === 'POSTED' || (selected.grnNumber && !receivingActive) ? (
                <div className="text-xs text-slate-600 space-y-1">
                  <p>
                    Goods received note <strong className="text-slate-900">{selected.grnNumber}</strong> on{' '}
                    {selected.grnDate}.
                  </p>
                  <ul className="tabular-nums">
                    {selected.lines.map((line, i) => (
                      <li key={i} className="flex justify-between max-w-md">
                        <span>{line.description}</span>
                        <span>
                          {qty(line.quantityReceived)} of {qty(line.quantity)} received
                          {line.quantityReceived !== line.quantity && (
                            <span className="text-amber-700 font-semibold"> — short</span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {selected.status !== 'POSTED' && (
                    <button
                      type="button"
                      data-testid="correct-receipt"
                      onClick={() => startReceiving(selected)}
                      className="mt-2 px-3 py-1.5 rounded-lg border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Correct the receipt
                    </button>
                  )}
                </div>
              ) : receivingActive && receiving ? (
                <form onSubmit={submitReceipt} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-xl">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">GRN #</label>
                      <input
                        value={receiving.grnNumber}
                        onChange={e => setReceiving({ ...receiving, grnNumber: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Received date</label>
                      <input readOnly value="2025-12-08" className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-slate-100 text-slate-600" />
                    </div>
                  </div>

                  <div className="space-y-2 max-w-xl">
                    {selected.lines.map((line, i) => (
                      <div key={i} className="grid grid-cols-12 gap-2 items-center">
                        <span className="col-span-6 text-xs text-slate-700">{line.description}</span>
                        <input
                          type="number" min="0" step="any"
                          aria-label={`Received quantity for ${line.description}`}
                          value={receiving.quantities[i] ?? '0'}
                          onChange={e =>
                            setReceiving({
                              ...receiving,
                              quantities: receiving.quantities.map((q, j) => (j === i ? e.target.value : q))
                            })
                          }
                          className="col-span-3 px-3 py-2 rounded-xl border border-slate-300 text-xs tabular-nums bg-white"
                        />
                        <span className="col-span-3 text-[11px] text-slate-500 tabular-nums">
                          of {qty(line.quantity)} ordered
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center gap-3">
                    <button type="submit" data-testid="record-receipt-submit" disabled={busy} className="px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-60">
                      {busy ? 'Recording...' : 'Record goods received'}
                    </button>
                    <button type="button" onClick={() => setReceiving(null)} className="text-[11px] font-semibold text-slate-500 hover:text-slate-800">
                      Cancel
                    </button>
                    <p className="text-[11px] text-slate-500">A short delivery is recorded as it happened — do not force it to match.</p>
                  </div>
                </form>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-testid="record-receipt"
                    onClick={() => startReceiving(selected)}
                    className="px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs"
                  >
                    Record goods received
                  </button>
                  <p className="text-[11px] text-slate-500">
                    Nothing has arrived yet, so there is nothing to bill against.
                  </p>
                </div>
              )}
            </section>

            {/* Step 3 — the invoice and the match */}
            <section className="pt-4 border-t border-slate-100">
              <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wide flex items-center gap-1.5 mb-3">
                <ClipboardCheck className="w-3.5 h-3.5 text-slate-400" /> Step 3 — What we are being billed
              </h4>

              {selected.status === 'POSTED' ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                  Bill <strong>{selected.invoiceNumber}</strong> posted to the general ledger. The three-way
                  match passed before it was allowed through.
                </div>
              ) : selected.status !== 'RECEIVED' ? (
                <p className="text-xs text-slate-500">
                  Record the delivery first — an invoice with nothing received against it cannot be matched.
                </p>
              ) : !billingActive || !billing || !match ? (
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-testid="enter-invoice"
                    onClick={() => startBilling(selected)}
                    className="px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs"
                  >
                    Enter the supplier&apos;s invoice
                  </button>
                  <p className="text-[11px] text-slate-500">
                    Key it exactly as the supplier has billed it — if a line disagrees with the delivery, enter
                    what the invoice says and the match will refuse to post.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Invoice #</label>
                      <input
                        value={billing.invoiceNumber}
                        onChange={e => setBilling({ ...billing, invoiceNumber: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Tax (%)</label>
                      <input
                        type="number" min="0" max="50"
                        value={billing.taxRate}
                        onChange={e => setBilling({ ...billing, taxRate: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs tabular-nums bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Expense account</label>
                      <select
                        value={billing.accountCode}
                        onChange={e => setBilling({ ...billing, accountCode: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                      >
                        {purchaseAccounts.map(a => (
                          <option key={a.code} value={a.code}>{a.code} {a.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="text-[11px] text-slate-500 uppercase border-b border-slate-200">
                        <tr>
                          <th className="py-2 pr-3 text-left">Line</th>
                          <th className="py-2 pr-3 text-right">Ordered</th>
                          <th className="py-2 pr-3 text-right">Received</th>
                          <th className="py-2 pr-3 text-right">Billed qty</th>
                          <th className="py-2 pr-3 text-right">PO price</th>
                          <th className="py-2 pr-3 text-right">Billed price</th>
                          <th className="py-2 text-right">Billed value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 tabular-nums">
                        {selected.lines.map((line, i) => (
                          <tr key={i}>
                            <td className="py-2 pr-3 text-slate-700">{line.description}</td>
                            <td className="py-2 pr-3 text-right text-slate-500">{qty(line.quantity)}</td>
                            <td className="py-2 pr-3 text-right text-slate-500">{qty(line.quantityReceived)}</td>
                            <td className="py-2 pr-3 text-right">
                              <input
                                type="number" min="0" step="any"
                                aria-label={`Billed quantity for ${line.description}`}
                                value={billing.rows[i]?.quantity ?? '0'}
                                onChange={e =>
                                  setBilling({
                                    ...billing,
                                    rows: billing.rows.map((r, j) => (j === i ? { ...r, quantity: e.target.value } : r))
                                  })
                                }
                                className="w-20 px-2 py-1.5 rounded-lg border border-slate-300 text-xs tabular-nums text-right bg-white"
                              />
                            </td>
                            <td className="py-2 pr-3 text-right text-slate-500">{money(line.unitPrice)}</td>
                            <td className="py-2 pr-3 text-right">
                              <input
                                type="number" min="0" step="any"
                                aria-label={`Billed unit price for ${line.description}`}
                                value={billing.rows[i]?.unitPrice ?? '0'}
                                onChange={e =>
                                  setBilling({
                                    ...billing,
                                    rows: billing.rows.map((r, j) => (j === i ? { ...r, unitPrice: e.target.value } : r))
                                  })
                                }
                                className="w-24 px-2 py-1.5 rounded-lg border border-slate-300 text-xs tabular-nums text-right bg-white"
                              />
                            </td>
                            <td className="py-2 text-right font-semibold text-slate-900">
                              {money((num(billing.rows[i]?.quantity ?? '0')) * (num(billing.rows[i]?.unitPrice ?? '0')))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* the verdict */}
                  <div className={`rounded-xl border px-4 py-3 ${match.postable ? 'border-emerald-200 bg-emerald-50' : 'border-rose-200 bg-rose-50'}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        data-testid="match-verdict"
                        data-verdict={match.status}
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${VERDICT_STYLES[match.status]}`}
                      >
                        {MATCH_LABELS[match.status]}
                      </span>
                      <span className="text-[11px] text-slate-600 tabular-nums">
                        Ordered {money(match.orderedTotal)} · Received {money(match.receivedTotal)} · Billed{' '}
                        <strong className="text-slate-900">{money(match.billedTotal)}</strong>
                        {match.difference !== 0 && (
                          <span className={match.difference > 0 ? 'text-rose-700 font-semibold' : 'text-amber-700 font-semibold'}>
                            {' '}({match.difference > 0 ? '+' : ''}{money(match.difference)} vs delivery)
                          </span>
                        )}
                      </span>
                    </div>

                    {match.findings.length > 0 && (
                      <ul data-testid="match-findings" className="mt-2 space-y-1 text-[11px] text-slate-700 list-disc pl-4">
                        {match.findings.map(f => <li key={f}>{f}</li>)}
                      </ul>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        data-testid="post-bill"
                        onClick={submitBill}
                        disabled={!match.postable || busy}
                        className="px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {busy ? 'Posting...' : 'Post the bill & journal'}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setBilling(null); setError(''); }}
                        className="text-[11px] font-semibold text-slate-500 hover:text-slate-800"
                      >
                        Discard
                      </button>
                      {!match.postable && (
                        <p className="text-[11px] font-semibold text-rose-700">
                          Posting is blocked until every line agrees.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </section>

            {error && (
              <p role="alert" className="text-[11px] font-semibold text-rose-600">{error}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
