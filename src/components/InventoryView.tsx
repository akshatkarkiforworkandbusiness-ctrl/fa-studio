'use client';

import React, { useMemo, useState } from 'react';
import { Boxes, Plus, Scale, X } from 'lucide-react';
import {
  COSTING_LABELS,
  MOVEMENT_LABELS,
  computeBothMethods,
  inventoryWriteDown
} from '@/lib/inventory-costing';
import type {
  CostingMethod,
  StockCardRow,
  StockMovementRecord,
  StockValuation
} from '@/lib/inventory-costing';

interface InventoryViewProps {
  movements: StockMovementRecord[];
  policy: CostingMethod;
  fiscalYearEnd: string;
  onSetPolicy: (method: CostingMethod) => Promise<void>;
  onRecord: (input: {
    date: string;
    type: 'RECEIPT' | 'ISSUE';
    reference: string;
    quantity: number;
    unitCost?: number;
  }) => Promise<void>;
  onWriteDown: (input: { date: string; reference: string; nrv: number }) => Promise<void>;
}

interface MovementDraft {
  date: string;
  type: 'RECEIPT' | 'ISSUE';
  reference: string;
  quantity: string;
  unitCost: string;
}

const num = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const money = (n: number) =>
  Number.isInteger(n)
    ? `$${n.toLocaleString('en-US')}`
    : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * A rate rather than an amount, so it carries enough decimals to multiply
 * back to the figure beside it: the weighted average of $1,600 over 150
 * units is $10.6667, and printing $10.67 would put 30 × $10.67 = $320.10
 * next to a cost of sales of $320.00.
 */
const rate = (n: number) => {
  if (!Number.isFinite(n) || n === 0) return '—';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
};

const layers = (row: StockCardRow) =>
  row.consumed.length === 0
    ? '—'
    : row.consumed.map(c => `${c.quantity} @ ${rate(c.unitCost)}`).join(' + ');

const inputClass = 'w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white';

/**
 * What a movement costs is not on the movement — it is whatever the formula
 * in force says the units leaving stock were worth. The card shows both
 * answers side by side for exactly that reason: the exam asks for the
 * closing stock under each, and the ledger has to be told which one it is
 * using.
 */
export function InventoryView({
  movements,
  policy,
  fiscalYearEnd,
  onSetPolicy,
  onRecord,
  onWriteDown
}: InventoryViewProps) {
  const [drafting, setDrafting] = useState(false);
  const [draft, setDraft] = useState<MovementDraft>(() => ({
    date: fiscalYearEnd,
    type: 'RECEIPT',
    reference: '',
    quantity: '',
    unitCost: ''
  }));
  const [nrv, setNrv] = useState('');
  const [nrvDate, setNrvDate] = useState(fiscalYearEnd);
  const [nrvReference, setNrvReference] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  /**
   * Both valuations from one history, by the same function the server
   * posts with — so the comparison on screen cannot drift from the figures
   * that reach the ledger.
   */
  const valuations = useMemo(() => computeBothMethods(movements), [movements]);
  const active: StockValuation = valuations[policy];

  /**
   * Locked once anything has been valued on the ledger. Receipts do not
   * depend on the formula — a receipt costs what the supplier charged — so
   * the student can receive everything first and only then decide.
   */
  const locked = movements.some(m => m.type === 'ISSUE' || m.type === 'WRITE_DOWN');

  const writeDownDue = inventoryWriteDown(active.closingValue, num(nrv));
  const empty = movements.length === 0;

  async function choose(method: CostingMethod) {
    if (method === policy || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await onSetPolicy(method);
      setNotice(`Cost formula set to ${COSTING_LABELS[method]}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The cost formula could not be changed.');
    } finally {
      setBusy(false);
    }
  }

  async function submitMovement(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await onRecord({
        date: draft.date,
        type: draft.type,
        reference: draft.reference.trim(),
        quantity: num(draft.quantity),
        unitCost: draft.type === 'RECEIPT' ? num(draft.unitCost) : undefined
      });
      setNotice(
        draft.type === 'RECEIPT'
          ? `${draft.reference.trim()} received into stores.`
          : `${draft.reference.trim()} issued — the cost has left the balance sheet.`
      );
      setDraft({ ...draft, reference: '', quantity: '', unitCost: '' });
      setDrafting(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That movement could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  async function submitWriteDown(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await onWriteDown({
        date: nrvDate,
        reference: nrvReference.trim() || 'NRV test',
        nrv: num(nrv)
      });
      setNotice(`Written down by ${money(writeDownDue)} — the loss is in this period.`);
      setNrv('');
      setNrvReference('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The write-down could not be recorded.');
    } finally {
      setBusy(false);
    }
  }

  const th = 'px-3 py-2 text-[11px] font-semibold text-slate-500 text-right whitespace-nowrap';
  const td = 'px-3 py-2 text-xs text-slate-800 text-right tabular-nums whitespace-nowrap';
  const thL = 'px-3 py-2 text-[11px] font-semibold text-slate-500 text-left whitespace-nowrap';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Inventory — IAS 2 Cost Formulas</h2>
        <p className="text-sm text-slate-600 mt-1">
          The same 120 units leaving stock cost <strong>$1,240</strong> under FIFO and{' '}
          <strong>$1,280</strong> under weighted average. Both answers are correct, the difference is
          the entire subject of IAS 2, and only one of them can reach the ledger. Receive stock, issue
          it, watch the card run, then test what is left against what it can actually be sold for.
        </p>
      </div>

      <div className="bg-slate-50 rounded-2xl border border-slate-200 px-4 py-3 text-[11px] text-slate-600 leading-relaxed">
        <span className="font-bold text-slate-800">IAS 2 · lower of cost and net realisable value</span>{' '}
        Cost is whichever formula the notes to the accounts name. Net realisable value is the estimated
        selling price less the cost to sell. Stock is carried at the lower of the two — written down
        when it falls below cost, never written back up when it recovers.
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900" data-testid="inventory-error">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900" data-testid="inventory-notice">
          {notice}
        </div>
      )}

      {/* ------------------------------------------------------ policy */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Scale className="w-4 h-4 text-slate-400" />
            <h3 className="text-sm font-bold text-slate-900">Cost formula</h3>
            <span className="text-[11px] text-slate-500">{COSTING_LABELS[policy]}</span>
          </div>
          <div className="flex items-center gap-2">
            {(['FIFO', 'AVCO'] as CostingMethod[]).map(method => (
              <button
                key={method}
                type="button"
                data-testid={`policy-${method === 'FIFO' ? 'fifo' : 'avco'}`}
                disabled={locked || busy}
                onClick={() => choose(method)}
                className={
                  policy === method
                    ? 'px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold'
                    : 'px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold disabled:opacity-40'
                }
              >
                {method === 'FIFO' ? 'FIFO' : 'Weighted average'}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[11px] text-slate-500" data-testid="policy-note">
          {locked
            ? 'Locked. Stock has already been valued on the ledger, so the formula is now an accounting policy — changing it would restate every issue already posted (IAS 8).'
            : 'Nothing has been valued on the ledger yet, so you are free to choose. Receipts do not depend on the formula; issues and write-downs do.'}
        </p>
      </div>

      {/* ---------------------------------------------------- record */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Boxes className="w-4 h-4 text-slate-400" />
            <h3 className="text-sm font-bold text-slate-900">Stock card</h3>
            <span className="text-[11px] text-slate-500" data-testid="movement-count">
              {movements.length} movement{movements.length === 1 ? '' : 's'}
            </span>
          </div>
          {!drafting && (
            <button
              type="button"
              data-testid="record-movement"
              onClick={() => setDrafting(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              Record movement
            </button>
          )}
        </div>

        {drafting && (
          <form onSubmit={submitMovement} data-testid="movement-form" className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-900">New movement</h4>
              <button type="button" onClick={() => setDrafting(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Type</label>
                <select
                  data-testid="movement-type"
                  value={draft.type}
                  onChange={e => setDraft({ ...draft, type: e.target.value as MovementDraft['type'] })}
                  className={inputClass}
                >
                  <option value="RECEIPT">Receipt into stores</option>
                  <option value="ISSUE">Issue out of stores</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Date</label>
                <input
                  data-testid="movement-date"
                  type="date"
                  value={draft.date}
                  onChange={e => setDraft({ ...draft, date: e.target.value })}
                  required
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Reference</label>
                <input
                  data-testid="movement-reference"
                  value={draft.reference}
                  onChange={e => setDraft({ ...draft, reference: e.target.value })}
                  placeholder={draft.type === 'RECEIPT' ? 'e.g. GRN-1041' : 'e.g. SO-2207'}
                  required
                  maxLength={40}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Quantity (units)</label>
                <input
                  data-testid="movement-quantity"
                  type="number" min="1" step="1"
                  value={draft.quantity}
                  onChange={e => setDraft({ ...draft, quantity: e.target.value })}
                  required
                  className={`${inputClass} tabular-nums`}
                />
              </div>
              {draft.type === 'RECEIPT' && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Unit cost ($)</label>
                  <input
                    data-testid="movement-unit-cost"
                    type="number" min="0" step="any"
                    value={draft.unitCost}
                    onChange={e => setDraft({ ...draft, unitCost: e.target.value })}
                    placeholder="e.g. 12.50"
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              )}
              <div className="flex items-end">
                <button
                  type="submit"
                  data-testid="movement-submit"
                  disabled={busy}
                  className="w-full px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Posting…' : draft.type === 'RECEIPT' ? 'Receive stock' : 'Issue stock'}
                </button>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              {draft.type === 'RECEIPT'
                ? 'Dr Inventory, Cr Trade Payables — the units join the card and the supplier is owed.'
                : 'Dr Cost of Sales, Cr Inventory — the cost leaves the balance sheet and becomes an expense of this period.'}
            </p>
          </form>
        )}

        {empty ? (
          <div className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-500" data-testid="stock-card-empty">
            No movements yet. A stock card starts with what came in — record a receipt and the layers
            begin to build.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-slate-200">
                  <th className={thL}>Date</th>
                  <th className={thL}>Type</th>
                  <th className={thL}>Reference</th>
                  <th className={th}>Units</th>
                  <th className={th}>Unit cost</th>
                  <th className={th}>Layers used</th>
                  <th className={th}>Value</th>
                  <th className={th}>On hand</th>
                  <th className={th}>Stock value</th>
                </tr>
              </thead>
              <tbody data-testid="stock-card">
                {active.rows.map(row => (
                  <tr key={row.movement.id} data-testid="movement-row" className="border-b border-slate-100">
                    <td className="px-3 py-2 text-xs text-slate-500 whitespace-nowrap">{row.movement.date}</td>
                    <td className="px-3 py-2 text-xs text-left whitespace-nowrap">
                      <span
                        className={
                          row.movement.type === 'RECEIPT'
                            ? 'px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold'
                            : row.movement.type === 'ISSUE'
                              ? 'px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold'
                              : 'px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[11px] font-semibold'
                        }
                      >
                        {MOVEMENT_LABELS[row.movement.type]}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600 text-left whitespace-nowrap">{row.movement.reference}</td>
                    <td className={td}>{row.movement.type === 'WRITE_DOWN' ? '—' : row.movement.quantity}</td>
                    <td className={td}>
                      {row.movement.type === 'RECEIPT' ? rate(row.unitCost) : row.movement.type === 'ISSUE' ? rate(row.unitCost) : '—'}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-slate-500 text-right whitespace-nowrap">{layers(row)}</td>
                    <td className={td}>{money(row.value)}</td>
                    <td className={td}>{row.runningQuantity}</td>
                    <td className={`${td} font-semibold`}>{money(row.runningValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ------------------------------------------------- comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" data-testid="valuation-comparison">
        {(['FIFO', 'AVCO'] as CostingMethod[]).map(method => {
          const v = valuations[method];
          const isPolicy = method === policy;
          return (
            <div
              key={method}
              data-testid={`valuation-${method === 'FIFO' ? 'fifo' : 'avco'}`}
              className={`rounded-2xl border p-5 shadow-xs ${isPolicy ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white'}`}
            >
              <div className="flex items-center justify-between">
                <h3 className={`text-sm font-bold ${isPolicy ? 'text-white' : 'text-slate-900'}`}>
                  {COSTING_LABELS[method]}
                </h3>
                {isPolicy && (
                  <span className="px-2 py-0.5 rounded-full bg-white/15 text-[11px] font-semibold">
                    in use
                  </span>
                )}
              </div>
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between">
                  <dt className={isPolicy ? 'text-slate-300' : 'text-slate-500'}>Cost of sales</dt>
                  <dd className="font-semibold tabular-nums" data-testid={`cos-${method}`}>{money(v.costOfSales)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className={isPolicy ? 'text-slate-300' : 'text-slate-500'}>Closing units</dt>
                  <dd className="font-semibold tabular-nums">{v.closingQuantity}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className={isPolicy ? 'text-slate-300' : 'text-slate-500'}>Closing stock</dt>
                  <dd className="font-semibold tabular-nums" data-testid={`closing-${method}`}>{money(v.closingValue)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className={isPolicy ? 'text-slate-300' : 'text-slate-500'}>Written down to NRV</dt>
                  <dd className="font-semibold tabular-nums">{money(v.writeDownTotal)}</dd>
                </div>
              </dl>
              {isPolicy && (
                <p className="mt-3 text-[11px] text-slate-300 leading-relaxed" data-testid="valuation-insight">
                  {v.costOfSales === valuations[method === 'FIFO' ? 'AVCO' : 'FIFO'].costOfSales
                    ? 'Both formulas agree so far — they part company the moment stock bought at different prices is issued.'
                    : `The other formula puts ${money(Math.abs(v.costOfSales - valuations[method === 'FIFO' ? 'AVCO' : 'FIFO'].costOfSales))} ${
                        v.costOfSales > valuations[method === 'FIFO' ? 'AVCO' : 'FIFO'].costOfSales ? 'more' : 'less'
                      } through cost of sales. Neither is wrong; the notes to the accounts say which one this company uses.`}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {active.postable === false && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-1" data-testid="valuation-findings">
          {active.findings.map(f => (
            <div key={f}>{f}</div>
          ))}
        </div>
      )}

      {/* -------------------------------------------------------- NRV */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-bold text-slate-900">Lower of cost and net realisable value</h3>
          <span className="text-[11px] text-slate-500" data-testid="nrv-closing">
            cost {money(active.closingValue)} · on hand {active.closingQuantity} units
          </span>
        </div>

        {empty ? (
          <p className="text-xs text-slate-500">Record stock movements before testing net realisable value.</p>
        ) : (
          <form onSubmit={submitWriteDown} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Date</label>
              <input
                data-testid="nrv-date"
                type="date"
                value={nrvDate}
                onChange={e => setNrvDate(e.target.value)}
                required
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Reference</label>
              <input
                data-testid="nrv-reference"
                value={nrvReference}
                onChange={e => setNrvReference(e.target.value)}
                placeholder="e.g. NRV test Dec"
                maxLength={40}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Net realisable value ($)</label>
              <input
                data-testid="nrv-input"
                type="number" min="0" step="any"
                value={nrv}
                onChange={e => setNrv(e.target.value)}
                placeholder="e.g. 300"
                className={`${inputClass} tabular-nums`}
              />
            </div>
            <button
              type="submit"
              data-testid="nrv-submit"
              disabled={busy || writeDownDue <= 0}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-xs font-semibold disabled:opacity-40"
            >
              {busy ? 'Posting…' : writeDownDue > 0 ? `Write down ${money(writeDownDue)}` : 'Nothing to write down'}
            </button>
          </form>
        )}

        <p className="text-[11px] text-slate-500" data-testid="nrv-note">
          {nrv === ''
            ? 'Enter what the stock could be sold for. If that is below cost, the difference is charged to Impairment & Write-Down Expense and credited to Inventory. A recovery of an earlier write-down is never recognised.'
            : writeDownDue > 0
              ? `Cost ${money(active.closingValue)} against NRV ${money(num(nrv))} — a write-down of ${money(writeDownDue)} is due.`
              : `NRV of ${money(num(nrv))} is at or above the carrying amount of ${money(active.closingValue)}, so the stock stays at cost.`}
        </p>
      </div>
    </div>
  );
}
