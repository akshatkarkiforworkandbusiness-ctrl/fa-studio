'use client';

import React, { Fragment, useState } from 'react';
import {
  Briefcase, CheckCircle2, Circle, Mail, ArrowRight, RotateCcw,
  ChevronDown, Award, Printer, Sparkles, BookOpen
} from 'lucide-react';
import type {
  CompanyInternshipMission,
  MissionStep,
  TopicDef,
  TopicId
} from '@/lib/internship-missions';

interface InternshipMissionViewProps {
  mission: CompanyInternshipMission;
  /** The steps for the selected specialisation, already resolved by the shell. */
  steps: MissionStep[];
  topic: TopicId;
  topics: TopicDef[];
  onSelectTopic: (topic: TopicId) => void;
  companyName: string;
  studentName: string;
  stepStatus: Record<string, boolean>;
  onNavigate: (tab: string) => void;
  onApplyBackOnTrack: (step: MissionStep) => Promise<void>;
  onResetCompany: () => Promise<void>;
}

export function InternshipMissionView({
  mission,
  steps,
  topic,
  topics,
  onSelectTopic,
  companyName,
  studentName,
  stepStatus,
  onNavigate,
  onApplyBackOnTrack,
  onResetCompany
}: InternshipMissionViewProps) {
  // One row open at a time, like a worklist detail drawer.
  const [openStep, setOpenStep] = useState<string | null>(null);
  // The model answer stays hidden until asked for — the row is readable
  // without giving the answer away.
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [showCert, setShowCert] = useState(false);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  const completedCount = steps.filter(s => stepStatus[s.id]).length;
  const totalSteps = steps.length;
  const pct = totalSteps > 0 ? Math.round((completedCount / totalSteps) * 100) : 0;
  const allDone = totalSteps > 0 && completedCount === totalSteps;
  const activeTopic = topics.find(t => t.id === topic) ?? topics[0];

  const memoFields = [
    { label: 'From', value: mission.managerName, sub: mission.managerTitle },
    { label: 'To', value: studentName, sub: 'Intern' },
    { label: 'Date', value: mission.emailDate, sub: '' },
    { label: 'Subject', value: mission.emailSubject, sub: '' }
  ];

  async function handleBackOnTrack(step: MissionStep) {
    setBusyStep(step.id);
    try {
      await onApplyBackOnTrack(step);
    } finally {
      setBusyStep(null);
    }
  }

  async function handleReset() {
    setResetting(true);
    try {
      await onResetCompany();
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-brand-50 text-brand-800 border border-brand-200 mb-2">
            <Briefcase className="w-3.5 h-3.5" /> Virtual Internship · {activeTopic.label}
          </span>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">{mission.roleTitle}</h2>
          <p className="text-sm text-slate-600 mt-1">
            {activeTopic.blurb} Every task maps to <strong>{companyName}</strong> and to the
            ACCA FA (2026–27) syllabus.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowCert(!showCert)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${allDone ? 'bg-emerald-700 text-white border-emerald-700 hover:bg-emerald-800' : 'bg-white text-slate-700 border-slate-200 hover:border-brand-500'}`}
          >
            <Award className="w-4 h-4" />
            <span>{allDone ? 'View Completion Certificate' : 'Preview Certificate'}</span>
          </button>
          <button
            type="button"
            disabled={resetting}
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-600 hover:text-rose-700 hover:border-rose-300 transition-colors disabled:opacity-60"
            title="Reset this company back to initial pre-close balances"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{resetting ? 'Resetting...' : 'Back-on-Track Reset'}</span>
          </button>
        </div>
      </div>

      {/* Specialisation picker — horizontal tabs, not a dropdown */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-widest text-slate-500">
            Internship Specialisation
          </span>
          <span className="text-[11px] font-medium text-brand-700">{activeTopic?.syllabusArea}</span>
        </div>
        <div role="tablist" aria-label="Internship specialisation" className="flex flex-wrap gap-2">
          {topics.map(t => {
            const active = t.id === topic;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTopic(t.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                  active
                    ? 'bg-brand-700 text-white border-brand-700 shadow-xs'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-brand-400 hover:text-brand-800'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Readiness strip */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-slate-900">{activeTopic.label} Readiness</span>
          <span className="font-bold text-brand-700 tabular-nums">
            {completedCount} / {totalSteps} Steps Verified ({pct}%)
          </span>
        </div>
        <div
          className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`${activeTopic.label} progress`}
        >
          <div
            className="h-full bg-brand-600 rounded-full transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="flex flex-wrap gap-1.5 pt-1">
          {mission.competencies.map(comp => (
            <span key={comp} className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">
              {comp}
            </span>
          ))}
        </div>
      </div>

      {/* Manager briefing — memo header fields laid out horizontally */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3 bg-slate-900 text-white flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
            <Mail className="w-4 h-4 text-brand-200" />
          </div>
          <span className="text-xs font-bold truncate">Manager Briefing</span>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200">
          {memoFields.map(field => (
            <div key={field.label} className="bg-slate-50 px-4 py-3 min-w-0">
              <dt className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                {field.label}
              </dt>
              <dd className="text-xs font-semibold text-slate-800 mt-1 break-words">
                {field.value}
                {field.sub ? (
                  <span className="block font-normal text-slate-500">{field.sub}</span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>

        <div className="p-5 text-sm text-slate-700 space-y-2.5 leading-relaxed border-t border-slate-100">
          {mission.briefingParagraphs.map((p, idx) => (
            <p key={idx}>{p}</p>
          ))}
        </div>
      </div>

      {/* Printable Certificate Preview */}
      {showCert && (
        <div className="bg-white rounded-2xl border-2 border-brand-700 p-8 shadow-md space-y-6 print:border-4">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-3">
              <img src="/brand/fa-studio-mark.svg" alt="FA Studio" className="w-10 h-10" />
              <div>
                <div className="text-xs font-bold uppercase tracking-widest text-brand-700">FA Studio Virtual Internship</div>
                <h3 className="text-xl font-extrabold text-slate-900">Certificate of Practical Completion</h3>
              </div>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold print:hidden"
            >
              <Printer className="w-3.5 h-3.5" /> Print / Save PDF
            </button>
          </div>

          <div className="text-center py-4 space-y-2">
            <p className="text-xs uppercase tracking-widest text-slate-500">This certifies that</p>
            <p className="text-2xl font-extrabold text-slate-900">{studentName}</p>
            <p className="text-sm text-slate-600 max-w-xl mx-auto">
              has completed the <strong>{companyName}</strong> {activeTopic.label} Virtual Internship
              ({completedCount}/{totalSteps} verified steps), applying double-entry bookkeeping and
              IFRS standards aligned with the ACCA Financial Accounting (2026–27) syllabus.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-center text-xs pt-4 border-t border-slate-200">
            <div>
              <div className="font-bold text-slate-900">{mission.managerName}</div>
              <div className="text-slate-500">Reviewing Controller</div>
            </div>
            <div>
              <div className="font-bold text-slate-900">{allDone ? 'Verified Complete' : `In Progress (${pct}%)`}</div>
              <div className="text-slate-500">Audit Status</div>
            </div>
            <div>
              <div className="font-bold text-slate-900">FA Studio Cloud</div>
              <div className="text-slate-500">IFRS 18 &amp; ACCA FA Aligned</div>
            </div>
          </div>
        </div>
      )}

      {/* Work list — a table, the way a practice presents tasks */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-widest text-slate-500">
            Work List · {activeTopic.label}
          </span>
          <span className="text-[11px] text-slate-500">
            Select a task for the full brief, model answer and exam link
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left align-top">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-widest text-slate-500">
                <th scope="col" className="px-4 py-2.5 font-bold w-14">Step</th>
                <th scope="col" className="px-3 py-2.5 font-bold">Task</th>
                <th scope="col" className="px-3 py-2.5 font-bold w-52">Syllabus</th>
                <th scope="col" className="px-3 py-2.5 font-bold w-32">Standard</th>
                <th scope="col" className="px-3 py-2.5 font-bold w-24">Status</th>
                <th scope="col" className="px-4 py-2.5 font-bold w-64 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {steps.map(step => {
                const done = !!stepStatus[step.id];
                const isOpen = openStep === step.id;
                const isRevealed = !!revealed[step.id];

                return (
                  <Fragment key={step.id}>
                    <tr className={done ? 'bg-emerald-50/30' : 'bg-white'}>
                      <td className="px-4 py-3 align-top tabular-nums text-xs font-bold text-slate-400">
                        {step.order}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => setOpenStep(isOpen ? null : step.id)}
                          aria-expanded={isOpen}
                          aria-controls={`task-detail-${step.id}`}
                          className="group flex items-start gap-2 text-left"
                        >
                          <span className="mt-px shrink-0">
                            {done ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                            ) : (
                              <Circle className="w-4 h-4 text-slate-300" aria-hidden="true" />
                            )}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-bold text-slate-900 group-hover:text-brand-700">
                              {step.title}
                            </span>
                            <span className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                              {isOpen ? 'Hide brief' : 'Show brief'}
                              <ChevronDown
                                className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                                aria-hidden="true"
                              />
                            </span>
                          </span>
                        </button>
                      </td>
                      <td className="px-3 py-3 align-top text-[11px] text-slate-600">
                        {step.accaChapter}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <span className="inline-block text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                          {step.ifrsRef}
                        </span>
                      </td>
                      <td className="px-3 py-3 align-top">
                        {done ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                            Done
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                            Open
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex items-center justify-end gap-2">
                          {!done && step.backOnTrackJournal && (
                            <button
                              type="button"
                              disabled={busyStep === step.id}
                              onClick={() => handleBackOnTrack(step)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 hover:bg-amber-100 text-[11px] font-semibold disabled:opacity-60"
                              title="Posts the verified model journal for this step"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>{busyStep === step.id ? 'Applying...' : 'Back-on-Track'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onNavigate(step.targetTab)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold shadow-xs ${
                              done
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                                : 'bg-brand-700 text-white hover:bg-brand-800'
                            }`}
                          >
                            <span>{step.actionLabel}</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>

                    {isOpen && (
                      <tr id={`task-detail-${step.id}`}>
                        <td colSpan={6} className="p-0">
                          <div className="grid grid-cols-1 lg:grid-cols-3 gap-px bg-slate-200 border-t border-slate-200">
                            <div className="bg-slate-50 px-5 py-4">
                              <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2">
                                Your Task
                              </div>
                              <p className="text-xs leading-relaxed text-slate-700">
                                {step.workplaceTask}
                              </p>
                              {!done && step.backOnTrackJournal && (
                                <button
                                  type="button"
                                  disabled={busyStep === step.id}
                                  onClick={() => handleBackOnTrack(step)}
                                  className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-100 border border-amber-200 text-amber-900 hover:bg-amber-200 text-[11px] font-bold disabled:opacity-60"
                                >
                                  <Sparkles className="w-3.5 h-3.5" />
                                  <span>{busyStep === step.id ? 'Applying...' : 'Apply Back-on-Track'}</span>
                                </button>
                              )}
                            </div>

                            <div className="bg-white px-5 py-4">
                              <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2">
                                Controller&apos;s Model Answer
                              </div>
                              {isRevealed ? (
                                <p className="text-xs leading-relaxed text-slate-700">
                                  {step.modelAnswer}
                                </p>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setRevealed(p => ({ ...p, [step.id]: true }))}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                                >
                                  <BookOpen className="w-3.5 h-3.5 text-brand-700" />
                                  Show model answer
                                </button>
                              )}
                            </div>

                            <div className="bg-amber-50/70 px-5 py-4">
                              <div className="text-[10px] font-bold uppercase tracking-widest text-amber-700 mb-2">
                                Exam Connection
                              </div>
                              <p className="text-xs leading-relaxed text-amber-950">
                                {step.examConnection}
                              </p>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {totalSteps === 0 && (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            No tasks are defined for this specialisation yet.
          </div>
        )}
      </div>
    </div>
  );
}
