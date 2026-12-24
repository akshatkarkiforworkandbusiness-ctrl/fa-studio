'use client';

import React, { useMemo, useState } from 'react';
import { Link2, Landmark, Receipt, Bug, Plus, Trash2, Check, X } from 'lucide-react';
import type { AccountDef, ComputedAccount, JournalEntryRecord } from '@/lib/accounting-engine';
import type { DocumentType } from '@/lib/source-documents';
import {
  BANK_REC_KINDS,
  ERROR_TYPES,
  bankRecItem,
  buildBankReconciliation,
  buildErrorLab,
  buildOneSidedJournal,
  buildSuspenseClearingJournal,
  buildSuspenseParkingJournal,
  computeControlAccountTieOut,
  computeSalesTaxReturn,
  documentSubLedger,
  injectError,
  outputTaxFromDocuments,
  suspenseBalance,
  trialBalanceDifference,
  unpostedDocuments,
  type BankRecKind,
  type ErrorType
} from '@/lib/controls';

interface ControlsViewProps {
  accounts: AccountDef[];
  ledger: Record<string, ComputedAccount>;
  invoices: Array<{
    number: string;
    type: DocumentType;
    counterparty: string;
    totalAmount: number;
    taxAmount: number;
    status: string;
  }>;
  journals: JournalEntryRecord[];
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

function Verdict({ agrees, ok, bad }: { agrees: boolean; ok: string; bad: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold ${
        agrees ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'
      }`}
    >
      {agrees ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <X className="w-3.5 h-3.5" aria-hidden="true" />}
      {agrees ? ok : bad}
    </span>
  );
}

function Row({
  label,
  value,
  strong,
  muted
}: {
  label: string;
  value: string;
  strong?: boolean;
  muted?: boolean;
}) {
  return (
    <div className={`flex items-center justify-between px-3 py-2 ${strong ? 'bg-brand-50' : ''}`}>
      <dt className={`text-[11px] ${strong ? 'font-bold text-brand-900' : muted ? 'text-slate-500' : 'text-slate-600'}`}>
        {label}
      </dt>
      <dd className={`tabular-nums ${strong ? 'text-sm font-bold text-brand-900' : muted ? 'text-slate-500' : 'text-xs font-semibold'}`}>
        {value}
      </dd>
    </div>
  );
}

const input =
  'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs tabular-nums focus:border-brand-500 focus:outline-none';

export function ControlsView({ accounts, ledger, invoices, journals }: ControlsViewProps) {
  // ---- 1. control account tie-out ----
  const controlAccounts = useMemo(
    () => accounts.filter(a => a.code === '1210' || a.code === '2100'),
    [accounts]
  );
  const [controlCode, setControlCode] = useState(controlAccounts[0]?.code ?? '1210');
  const control = controlAccounts.find(a => a.code === controlCode) ?? controlAccounts[0];

  const tieOut = useMemo(() => {
    if (!control) return null;
    const kind = control.code === '2100' ? 'BILL' : 'INVOICE';
    const openingBalance =
      control.normalSide === 'Dr' ? control.openingDr - control.openingCr : control.openingCr - control.openingDr;
    return computeControlAccountTieOut({
      controlAccountCode: control.code,
      controlAccountName: control.name,
      openingBalance,
      ledgerBalance: ledger[control.code]?.balance ?? 0,
      items: documentSubLedger(invoices, kind)
    });
  }, [control, ledger, invoices]);

  // ---- 2. bank reconciliation ----
  const bankAccount =
    accounts.find(a => a.code === '1200') ??
    accounts.find(a => a.category === 'Asset' && /bank|cash/i.test(a.name));
  const cashBookBalance = bankAccount ? (ledger[bankAccount.code]?.balance ?? 0) : 0;

  const [statementBalance, setStatementBalance] = useState('');
  const [items, setItems] = useState(() => [
    bankRecItem('LODGE', 'r1', 'Cash paid in on 31 Dec, not yet credited', 800),
    bankRecItem('UNPRESENTED', 'r2', 'Cheque 1042 issued, not yet presented', 300)
  ]);
  const [newKind, setNewKind] = useState<BankRecKind>('BANK_CHARGE');
  const [newDescription, setNewDescription] = useState('Monthly account fee');
  const [newAmount, setNewAmount] = useState('50');

  const statement = statementBalance === '' ? cashBookBalance - 500 : Number(statementBalance) || 0;
  const rec = useMemo(
    () => buildBankReconciliation({ cashBookBalance, statementBalance: statement, items }),
    [cashBookBalance, statement, items]
  );

  // ---- 3. sales tax return ----
  const salesTaxAccount = accounts.find(a => a.code === '2110');
  const openingTax =
    salesTaxAccount && salesTaxAccount.normalSide === 'Cr'
      ? salesTaxAccount.openingCr - salesTaxAccount.openingDr
      : 0;
  const { outputTax, inputTaxCapitalised } = useMemo(() => outputTaxFromDocuments(invoices), [invoices]);
  const [remitted, setRemitted] = useState('0');

  const salesTaxReturn = useMemo(
    () =>
      computeSalesTaxReturn({
        openingBalance: openingTax,
        outputTax,
        inputTaxCapitalised,
        amountsRemitted: Number(remitted) || 0,
        controlAccountBalance: salesTaxAccount ? (ledger[salesTaxAccount.code]?.balance ?? 0) : 0
      }),
    [openingTax, outputTax, inputTaxCapitalised, remitted, salesTaxAccount, ledger]
  );

  const unposted = useMemo(() => unpostedDocuments(invoices, journals), [invoices, journals]);

  // ---- 4. error lab and suspense ----
  const lab = useMemo(buildErrorLab, []);
  const [selectedError, setSelectedError] = useState<ErrorType>('COMMISSION');
  const injection = useMemo(() => injectError(selectedError, lab), [selectedError, lab]);

  const oneSided = useMemo(
    () =>
      buildOneSidedJournal({
        reference: 'ONE-SIDED',
        date: '2025-12-31',
        description: 'Utilities payment debited to 5300 with no credit to the bank',
        accountCode: '5300',
        amount: 1240
      }),
    []
  );
  const suspenseDemo = useMemo(() => {
    const difference = trialBalanceDifference([...lab.correct, oneSided]);
    const parking = buildSuspenseParkingJournal({
      reference: 'SUSP-PARK',
      date: '2025-12-31',
      difference,
      suspenseAccountCode: '1900'
    });
    const clearing = buildSuspenseClearingJournal({
      reference: 'SUSP-CLEAR',
      date: '2025-12-31',
      suspenseBalance: suspenseBalance(lab.accounts, [...lab.correct, oneSided, ...(parking ? [parking] : [])]),
      suspenseAccountCode: '1900',
      offsetAccountCode: '1200'
    });
    return { difference, parking, clearing };
  }, [lab, oneSided]);

  const [suspenseStep, setSuspenseStep] = useState(0);
  const labJournals = useMemo(() => {
    const list = [...lab.correct];
    if (suspenseStep >= 1) list.push(oneSided);
    if (suspenseStep >= 2 && suspenseDemo.parking) list.push(suspenseDemo.parking);
    if (suspenseStep >= 3 && suspenseDemo.clearing) list.push(suspenseDemo.clearing);
    return list;
  }, [lab, oneSided, suspenseDemo, suspenseStep]);

  const labDifference = trialBalanceDifference(labJournals);
  const labSuspense = suspenseBalance(lab.accounts, labJournals);

  function addItem() {
    const amount = Math.abs(Number(newAmount) || 0);
    if (amount <= 0) return;
    setItems(prev => [
      ...prev,
      bankRecItem(newKind, `r${prev.length + 1}-${Date.now()}`, newDescription || BANK_REC_KINDS[newKind].label, amount)
    ]);
  }

  return (
    <div className="space-y-4">
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-lg bg-brand-50 text-brand-700 shrink-0">
            <Link2 className="w-4 h-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-base font-bold text-slate-900">Controls</h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
              Four checks a trial balance cannot make. Each one compares two independent answers to
              the same question — the listing against the control account, the cash book against the
              bank, the return against the tax payable account — and reports the difference rather
              than absorbing it.
            </p>
          </div>
        </div>
      </header>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Subsidiary ledger to control account" standard="Receivables and payables" icon={Link2}>
          {controlAccounts.length > 1 && (
            <Field label="Control account">
              <select
                className={input}
                value={control?.code}
                onChange={e => setControlCode(e.target.value)}
                aria-label="Control account"
              >
                {controlAccounts.map(a => (
                  <option key={a.code} value={a.code}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {tieOut && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                      <th className="py-2 pr-3 font-semibold">
                        {tieOut.controlAccountCode === '2100' ? 'Supplier' : 'Customer'}
                      </th>
                      <th className="py-2 pr-3 font-semibold text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-2 pr-3 text-slate-500">Opening balances b/f</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-slate-500">
                        {exact(tieOut.openingBalance)}
                      </td>
                    </tr>
                    {tieOut.items.length === 0 && (
                      <tr>
                        <td colSpan={2} className="py-3 text-center text-slate-400">
                          No open documents.
                        </td>
                      </tr>
                    )}
                    {tieOut.items.map(item => (
                      <tr key={item.label}>
                        <td className="py-2 pr-3 text-slate-700">{item.label}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{exact(item.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-300">
                      <td className="py-2 pr-3 font-bold">Total per listing</td>
                      <td className="py-2 pr-3 text-right tabular-nums font-bold">
                        {exact(tieOut.listingTotal)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-3 text-slate-600">
                        Balance of {tieOut.controlAccountCode} per the ledger
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums font-semibold">
                        {exact(tieOut.ledgerBalance)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <dl className="rounded-xl border border-slate-200 divide-y divide-slate-100">
                <Row
                  label="Difference"
                  value={fmt(tieOut.difference)}
                  strong={tieOut.agrees}
                  muted={!tieOut.agrees}
                />
              </dl>

              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {tieOut.agrees
                    ? 'Every balance on the listing is accounted for in the control account.'
                    : 'The control account holds an amount no document explains — a posting made straight to the control account, or a document never entered in the subsidiary ledger.'}
                </p>
                <Verdict agrees={tieOut.agrees} ok="Ties out" bad={`Out by ${fmt(tieOut.difference)}`} />
              </div>
            </>
          )}
        </Card>

        <Card title="Bank reconciliation statement" standard="Cash book to bank statement" icon={Landmark}>
          <dl className="rounded-xl border border-slate-200 divide-y divide-slate-100">
            <Row
              label={`Balance per ${bankAccount ? bankAccount.name : 'cash book'}`}
              value={fmt(rec.cashBookBalance)}
            />
            <Row label="Balance per bank statement" value={fmt(rec.statementBalance)} />
          </dl>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Statement balance">
              <input
                className={input}
                inputMode="decimal"
                value={statementBalance}
                placeholder={exact(cashBookBalance - 500)}
                onChange={e => setStatementBalance(e.target.value)}
              />
            </Field>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-semibold">Reconciling item</th>
                  <th className="py-2 pr-3 font-semibold">Side</th>
                  <th className="py-2 pr-3 font-semibold text-right">Amount</th>
                  <th className="py-2 pr-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map(item => (
                  <tr key={item.id}>
                    <td className="py-2 pr-3">
                      <span className="text-slate-800">{item.description}</span>
                      <span className="block text-[11px] text-slate-500">
                        {BANK_REC_KINDS[item.kind].explanation}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-[11px] text-slate-500">
                      {BANK_REC_KINDS[item.kind].side === 'STATEMENT' ? 'Bank statement' : 'Cash book'}
                    </td>
                    <td
                      className={`py-2 pr-3 text-right tabular-nums ${
                        item.amount < 0 ? 'text-red-600' : 'text-slate-700'
                      }`}
                    >
                      {fmt(item.amount)}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      <button
                        type="button"
                        onClick={() => setItems(prev => prev.filter(i => i.id !== item.id))}
                        className="rounded-lg border border-slate-200 p-1 text-slate-400 hover:text-red-600 hover:border-red-200"
                        aria-label={`Remove ${item.description}`}
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <select
              className={input}
              value={newKind}
              onChange={e => setNewKind(e.target.value as BankRecKind)}
              aria-label="Type of reconciling item"
            >
              {(Object.keys(BANK_REC_KINDS) as BankRecKind[]).map(kind => (
                <option key={kind} value={kind}>
                  {BANK_REC_KINDS[kind].label}
                </option>
              ))}
            </select>
            <input
              className={input}
              inputMode="decimal"
              value={newAmount}
              onChange={e => setNewAmount(e.target.value)}
              aria-label="Amount"
            />
            <input
              className={`${input} col-span-2`}
              value={newDescription}
              onChange={e => setNewDescription(e.target.value)}
              aria-label="Description"
            />
            <button
              type="button"
              onClick={addItem}
              className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add reconciling item
            </button>
          </div>

          <dl className="rounded-xl border border-slate-200 divide-y divide-slate-100">
            <Row label="Adjusted bank statement balance" value={fmt(rec.adjustedStatement)} />
            <Row label="Adjusted cash book balance" value={fmt(rec.adjustedCashBook)} />
            <Row label="Difference" value={fmt(rec.difference)} strong={rec.agrees} muted={!rec.agrees} />
          </dl>

          <div className="flex items-center justify-between gap-3">
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Timing differences move the bank side, because the books are right and the bank is
              behind. Unrecorded charges and credits move the cash book, because here the bank is
              right and the books are behind.
            </p>
            <Verdict agrees={rec.agrees} ok="Agrees" bad="Does not agree" />
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Sales tax return" standard="Output tax reconciled to Sales Tax Payable" icon={Receipt}>
          <dl className="rounded-xl border border-slate-200 divide-y divide-slate-100">
            <Row label="Output tax on sales invoices" value={fmt(salesTaxReturn.outputTax)} />
            <Row
              label="Input tax on supplier bills (capitalised, not recoverable)"
              value={fmt(salesTaxReturn.inputTaxCapitalised)}
              muted
            />
            <Row label="Tax due to the authority" value={fmt(salesTaxReturn.taxDue)} strong />
            <Row label="Balance b/f in Sales Tax Payable" value={fmt(salesTaxReturn.openingBalance)} />
            <Row label="Remitted to the authority" value={fmt(-salesTaxReturn.amountsRemitted)} muted />
            <Row label="Control account ought to hold" value={fmt(salesTaxReturn.expectedControlBalance)} />
            <Row label="Control account actually holds" value={fmt(salesTaxReturn.controlAccountBalance)} />
            <Row
              label="Difference"
              value={fmt(salesTaxReturn.difference)}
              strong={salesTaxReturn.agrees}
              muted={!salesTaxReturn.agrees}
            />
          </dl>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Remitted to the authority this period">
              <input
                className={input}
                inputMode="decimal"
                value={remitted}
                onChange={e => setRemitted(e.target.value)}
              />
            </Field>
          </div>

          {unposted.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-900">
              <p className="font-bold">
                {unposted.length} document{unposted.length > 1 ? 's' : ''} with tax but no journal in
                the ledger:
              </p>
              <ul className="mt-1 list-disc pl-4">
                {unposted.slice(0, 5).map(d => (
                  <li key={d.number}>
                    {d.number} — {d.counterparty}, tax {fmt(d.taxAmount)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <p className="text-[11px] text-slate-500 leading-relaxed">{salesTaxReturn.basis}</p>
            <Verdict
              agrees={salesTaxReturn.agrees}
              ok="Return ties out"
              bad="Return disagrees"
            />
          </div>
        </Card>

        <Card title="Error lab" standard="Omission · Commission · Principle · Compensating · Original entry" icon={Bug}>
          <div className="flex flex-wrap gap-1.5">
            {ERROR_TYPES.map(detail => (
              <button
                key={detail.id}
                type="button"
                onClick={() => setSelectedError(detail.id)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                  selectedError === detail.id
                    ? 'border-brand-500 bg-brand-50 text-brand-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                }`}
              >
                {detail.name}
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
            <p className="text-xs font-semibold text-slate-800">{injection.detail.name}</p>
            <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">{injection.detail.definition}</p>
            <p className="mt-1.5 text-[11px] text-slate-500 leading-relaxed">
              <span className="font-semibold text-slate-600">How to spot it:</span>{' '}
              {injection.detail.howToSpot}
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 p-3">
              <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                Trial balance with the error
              </p>
              <p className="mt-1 text-xs font-semibold text-slate-800 tabular-nums">
                Difference: {fmt(injection.suspenseAmount)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {injection.trialBalanceAgrees
                  ? 'Debits still equal credits — the trial balance cannot see this error.'
                  : 'Debits and credits no longer agree.'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 p-3">
              <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                Accounts the error distorts
              </p>
              {injection.suspectAccounts.length === 0 ? (
                <p className="mt-1 text-[11px] text-slate-500">None — nothing was recorded.</p>
              ) : (
                <ul className="mt-1 space-y-0.5">
                  {injection.suspectAccounts.map(s => (
                    <li key={s.accountCode} className="text-[11px] text-slate-700">
                      <span className="font-semibold">
                        {s.accountCode} {s.name}
                      </span>{' '}
                      — {s.effect}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
            <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Suspense account (1900)
            </p>
            <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
              None of the five errors above unbalances the trial balance — which is exactly why a
              balanced trial balance proves less than it looks. Suspense exists for the case that
              does: one side of an entry posted and the other missing.
            </p>

            <dl className="mt-2 rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white">
              <Row label="Trial balance difference" value={fmt(labDifference)} />
              <Row label="Balance in suspense" value={fmt(labSuspense)} strong />
            </dl>

            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={suspenseStep >= 1}
                onClick={() => setSuspenseStep(1)}
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-white disabled:opacity-40"
              >
                1. Post one side only
              </button>
              <button
                type="button"
                disabled={suspenseStep !== 1}
                onClick={() => setSuspenseStep(2)}
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-white disabled:opacity-40"
              >
                2. Park the difference
              </button>
              <button
                type="button"
                disabled={suspenseStep !== 2}
                onClick={() => setSuspenseStep(3)}
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-white disabled:opacity-40"
              >
                3. Trace it to the bank and clear
              </button>
              <button
                type="button"
                disabled={suspenseStep === 0}
                onClick={() => setSuspenseStep(0)}
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-500 hover:bg-white disabled:opacity-40"
              >
                Reset
              </button>
            </div>

            <p className="mt-2 text-[11px] text-slate-500">
              {suspenseStep === 0 &&
                'The lab is showing the four correct journals. Debits and credits agree.'}
              {suspenseStep === 1 &&
                'The payment was debited to utilities with no credit to the bank. Debits exceed credits by $1,240 and nothing has been recorded for it yet.'}
              {suspenseStep === 2 &&
                'The $1,240 has been parked in suspense, so the books agree again — but suspense now carries a credit balance that nobody has explained.'}
              {suspenseStep === 3 &&
                'The missing credit belonged to the bank account. Suspense is back to nil and the payment is properly recorded.'}
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
