'use client';

import React, { useState } from 'react';
import { Play, HardDrive, Banknote, Scale, CheckCircle2, X } from 'lucide-react';
import { calculateAnnualDepreciation } from '@/lib/accounting-engine';

export interface FixedAssetRecord {
  id: string;
  assetTag: string;
  name: string;
  assetClass: string;
  costAccount: string;
  accumAccount: string;
  purchaseDate: string;
  cost: number;
  residualValue: number;
  usefulLifeYrs: number;
  method: 'STRAIGHT_LINE' | 'REDUCING_BALANCE';
  ratePercent: number;
  accumulatedDep: number;
  lastDepYear?: number | null;
  disposalDate?: string | null;
  disposalProceeds?: number | null;
}

interface FixedAssetsViewProps {
  assets: FixedAssetRecord[];
  onRunDepreciation: (assetId: string) => Promise<void>;
  onDispose: (input: { assetId: string; date: string; proceeds: number }) => Promise<void>;
  onRevalue: (input: { assetId: string; date: string; fairValue: number }) => Promise<void>;
}

const fmt = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const YEAR_END = '2025-12-31';

type Form = { kind: 'dispose' | 'revalue'; assetId: string } | null;

export function FixedAssetsView({ assets, onRunDepreciation, onDispose, onRevalue }: FixedAssetsViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(null);
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function run(id: string, action: () => Promise<void>) {
    setBusyId(id);
    setError(null);
    try {
      await action();
      setForm(null);
      setAmount('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The request failed.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Fixed Asset Register (IAS 16 &amp; IAS 38)</h2>
        <p className="text-sm text-slate-600 mt-1">
          Inspect carrying amounts (NBV), post annual depreciation, dispose of an asset at a gain or loss,
          and revalue through other comprehensive income — each posts straight into the General Ledger.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {assets.map(a => {
          const nbv = Math.max(0, a.cost - a.accumulatedDep);
          const nextCharge = calculateAnnualDepreciation(a);
          const depDone = a.lastDepYear === 2025;
          const disposed = !!a.disposalDate;
          const openForm = form?.assetId === a.id ? form : null;

          return (
            <div key={a.id} className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-700">
                    <HardDrive className="w-4 h-4" /> {a.assetTag}
                  </span>
                  {disposed ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600">
                      <CheckCircle2 className="w-3 h-3" /> Disposed {a.disposalDate}
                    </span>
                  ) : (
                    <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">
                      {a.method === 'STRAIGHT_LINE' ? `Straight-Line (${a.usefulLifeYrs} yrs)` : `Reducing Balance (${a.ratePercent}%)`}
                    </span>
                  )}
                </div>
                <h3 className="text-base font-bold text-slate-900">{a.name}</h3>

                {disposed ? (
                  <div className="grid grid-cols-2 gap-2 pt-2 text-xs tabular-nums">
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[10px] uppercase font-semibold text-slate-500">Proceeds</div>
                      <div className="font-bold text-slate-900 mt-0.5">{fmt(a.disposalProceeds ?? 0)}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[10px] uppercase font-semibold text-slate-500">Net Book Value</div>
                      <div className="font-bold text-slate-500 mt-0.5">{fmt(0)}</div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2 pt-2 text-xs tabular-nums">
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[10px] uppercase font-semibold text-slate-500">Cost</div>
                      <div className="font-bold text-slate-900 mt-0.5">{fmt(a.cost)}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[10px] uppercase font-semibold text-slate-500">Accum. Dep</div>
                      <div className="font-bold text-rose-700 mt-0.5">{fmt(a.accumulatedDep)}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-brand-50/70 border border-brand-200">
                      <div className="text-[10px] uppercase font-semibold text-brand-700">Net Book Value</div>
                      <div className="font-bold text-brand-900 mt-0.5">{fmt(nbv)}</div>
                    </div>
                  </div>
                )}
              </div>

              {!disposed && (
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-xs text-slate-600 tabular-nums">
                      2025 Charge: <strong className="text-slate-900">{fmt(nextCharge)}</strong>
                    </div>
                    <button
                      type="button"
                      disabled={depDone || nextCharge <= 0 || busyId === a.id}
                      onClick={() => run(a.id, () => onRunDepreciation(a.id))}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>{depDone ? '2025 Posted' : busyId === a.id ? 'Posting...' : 'Run 2025 Depreciation'}</span>
                    </button>
                  </div>

                  {!openForm && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => { setForm({ kind: 'dispose', assetId: a.id }); setAmount(''); setError(null); }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Banknote className="w-3.5 h-3.5" /> Dispose
                      </button>
                      <button
                        type="button"
                        onClick={() => { setForm({ kind: 'revalue', assetId: a.id }); setAmount(String(Math.round(nbv))); setError(null); }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Scale className="w-3.5 h-3.5" /> Revalue
                      </button>
                    </div>
                  )}

                  {openForm && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="text-[11px] font-bold uppercase text-slate-600">
                          {openForm.kind === 'dispose' ? 'Dispose — IAS 16.68' : 'Revalue to Fair Value — IAS 16.41'}
                        </div>
                        <button
                          type="button"
                          aria-label="Cancel"
                          onClick={() => setForm(null)}
                          className="text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <label className="block text-[11px] font-semibold text-slate-600">
                        {openForm.kind === 'dispose' ? 'Sale proceeds' : 'Fair value at 31 Dec 2025'}
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={amount}
                          onChange={e => setAmount(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs tabular-nums focus:border-brand-500 focus:outline-none"
                        />
                      </label>
                      <p className="text-[11px] leading-snug text-slate-500">
                        {openForm.kind === 'dispose'
                          ? `Carrying amount ${fmt(nbv)}. The difference between proceeds and NBV is recognised as a gain or loss.`
                          : `Carrying amount ${fmt(nbv)}. An increase goes to revaluation surplus (OCI); a decrease is charged to profit or loss.`}
                      </p>
                      <button
                        type="button"
                        disabled={busyId === a.id || amount === ''}
                        onClick={() => {
                          const value = Number(amount);
                          if (!Number.isFinite(value) || value < 0) return;
                          run(a.id, () =>
                            openForm.kind === 'dispose'
                              ? onDispose({ assetId: a.id, date: YEAR_END, proceeds: value })
                              : onRevalue({ assetId: a.id, date: YEAR_END, fairValue: value })
                          );
                        }}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50"
                      >
                        {busyId === a.id ? 'Posting...' : openForm.kind === 'dispose' ? 'Post disposal' : 'Post revaluation'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
