'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, CheckCircle2, Award, Loader2, Timer, History, BookOpen, ArrowRight } from 'lucide-react';
import { IFRS_STANDARDS, JURISDICTION_NOTES } from '@/lib/curriculum';
// Type-only: erased at compile time, so the server-only module that holds the
// marking key never enters the client bundle.
import type { ExamDiagnosis } from '@/lib/learning-loop';
import type { PracticeTopic } from '@/lib/practice-lab';
import {
  MASTERY_VARIANTS_REQUIRED,
  STATUS_LABEL,
  type MasteryRecord,
  type MasteryStatus
} from '@/lib/mastery';

interface SectionAQuestion {
  id: string;
  topic: string;
  q: string;
  options: string[];
}

interface SectionBTask {
  id: string;
  task: 'CONSOLIDATION' | 'ACCOUNTS';
  label: string;
  marks: number;
}

interface SectionBGroup {
  id: 'CONSOLIDATION' | 'ACCOUNTS';
  title: string;
  scenario: string;
}

interface ExamPaper {
  sectionA: SectionAQuestion[];
  sectionB: SectionBTask[];
  sectionBGroups: SectionBGroup[];
  maxScore: number;
  passMark: number;
}

/** What `/api/exam/session` and `/api/exam/start` hand back (F-12). */
interface ExamSessionState {
  attemptId: string | null;
  startAt: string;
  expiresAt: string;
  /** Server-measured. The countdown is re-anchored on this, not on the tab. */
  remainingSeconds: number;
  paper: ExamPaper;
  savedAnswers: {
    answersA?: Record<string, number>;
    answersB?: Record<string, number | string>;
  };
}

interface ExamSessionResponse {
  signedIn: boolean;
  session: ExamSessionState | null;
  expiredAttempt: { id: string; totalScore: number; maxScore: number } | null;
}

interface ExamSolution {
  sectionA: Array<{ id: string; answer: number; explanation: string }>;
  sectionB: Array<{ id: string; expected: number; working: string }>;
}

export interface ExamResult {
  sectionAScore: number;
  sectionBScore: number;
  totalScore: number;
  maxScore: number;
  passed: boolean;
  solutions?: ExamSolution;
  /** Per-area breakdown of Section A, returned by the submit endpoint. */
  diagnosis?: ExamDiagnosis;
}

/** The re-test queue, as served by `/api/exam/review`. */
interface ReviewQueuePayload {
  signedIn: boolean;
  queue: {
    items: Array<{
      questionId: string;
      topic: string;
      areaId: string;
      areaLabel: string;
      timesMissed: number;
      lastMissedAt: string;
    }>;
    byArea: Array<{ id: string; label: string; count: number }>;
    total: number;
    mastered: number;
    attemptsConsidered: number;
  };
}

interface StudyExamViewProps {
  mode: 'study' | 'exam';
  /** Evidence-backed progress per standard — never a boolean a click set. */
  topicProgress: Record<string, MasteryRecord>;
  /** "Mark Studied": records Read, and can only ever record Read. */
  onMarkRead: (code: string) => Promise<void>;
  onSubmitExam: (
    answersA: Record<string, number>,
    answersB: Record<string, string>,
    paperIds: string[]
  ) => Promise<ExamResult>;
  /** Practise half of the loop: open the Journal Lab on a specific topic. */
  onPracticeTopic?: (topic: PracticeTopic) => void;
  /** Used where the lab has no matching topic — open the tab that shows it. */
  onGoToTab?: (tab: string) => void;
}

/**
 * The official paper is a two-hour CBE, so the clock is two hours. It is
 * armed by an explicit start rather than on load: a student who opens the
 * tab, makes coffee and comes back should not have burned ten minutes of a
 * timed attempt before reading the first question.
 */
const EXAM_DURATION_SECONDS = 2 * 60 * 60;

/** Four states, four colours — the badge must be readable at a glance. */
const MASTERY_BADGE: Record<MasteryStatus, string> = {
  NOT_STARTED: 'bg-slate-100 text-slate-600',
  READ: 'bg-sky-100 text-sky-800',
  PRACTISED: 'bg-amber-100 text-amber-800',
  MASTERED: 'bg-emerald-100 text-emerald-800'
};

const slug = (code: string) => code.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

/** Two hours, shown the way a CBE clock shows it. */
const formatClock = (totalSeconds: number) => {
  const safe = Math.max(0, totalSeconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
};

export function StudyExamView({ mode, topicProgress, onMarkRead, onSubmitExam, onPracticeTopic, onGoToTab }: StudyExamViewProps) {
  const [answersA, setAnswersA] = useState<Record<string, number>>({});
  const [answersB, setAnswersB] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ExamResult | null>(null);
  const [examSec, setExamSec] = useState<'A' | 'B'>('A');
  const [paper, setPaper] = useState<ExamPaper | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [started, setStarted] = useState(false);
  const [timeLeft, setTimeLeft] = useState(EXAM_DURATION_SECONDS);
  const [expired, setExpired] = useState(false);
  /** Whether the server knows this student — decides if answers are saved. */
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  /** The attempt row the server opened; null for a guest's ephemeral paper. */
  const [attemptId, setAttemptId] = useState<string | null>(null);
  /** Shown when an attempt timed out while the tab was closed. */
  const [notice, setNotice] = useState<string | null>(null);
  /** Debounce handle for autosaving answers to the open attempt. */
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What is due for re-test, loaded once so the queue is visible before starting. */
  const [review, setReview] = useState<ReviewQueuePayload | null>(null);
  /**
   * True until the session check answers. Pre-begin, `paper` is null by
   * design (the bank is never fetched before the attempt opens), so the
   * loading state cannot be derived from `paper` any more.
   */
  const [checkingSession, setCheckingSession] = useState(true);
  const gradeRef = useRef<(() => void) | null>(null);
  // Same indirection as `gradeRef`: the queue fetch is kicked off from an
  // effect and from Retake, and neither should re-run when the other's
  // closure changes.
  const reviewRef = useRef<(() => void) | null>(null);
  // One automatic submission per attempt. Without this, a submit that fails
  // would leave `result` null, `submitting` false and `expired` true, and the
  // effect below would fire again on the next render — grading in a loop.
  const autoSubmittedRef = useRef(false);

  async function grade() {
    setSubmitting(true);
    try {
      // The paper ids say which questions this attempt actually sat — a
      // guest needs them to be graded (no row stores them), and a signed
      // in attempt grades against the server's copy regardless.
      const res = await onSubmitExam(answersA, answersB, (paper?.sectionA ?? []).map(q => q.id));
      setResult(res);
    } finally {
      setSubmitting(false);
    }
  }

  gradeRef.current = grade;

  /**
   * Begin — or Retake: the server draws a paper, opens the clock and
   * remembers both. A live attempt is resumed by the server rather than
   * restarted, so double-pressing Begin cannot burn two papers.
   */
  async function beginExam() {
    setLoadError(null);
    try {
      const res = await fetch('/api/exam/start', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ExamSessionResponse;
      if (!data.session) throw new Error('The server handed out no paper.');
      setSignedIn(data.signedIn);
      setPaper(data.session.paper);
      setAttemptId(data.session.attemptId);
      setTimeLeft(data.session.remainingSeconds);
      if (data.expiredAttempt) {
        setNotice(
          `Your previous attempt ran out of time and was marked as it stood: ${data.expiredAttempt.totalScore}/${data.expiredAttempt.maxScore}.`
        );
      }
      setStarted(true);
    } catch {
      setLoadError('Could not start the exam. Check the server is running, then reload.');
    }
  }

  /**
   * Autosave, debounced: answers reach the server while the attempt is
   * live so a reload can restore them. The response carries the server's
   * remaining time, which re-anchors the local countdown — drift can only
   * ever return to the truth, never travel away from it. A 409 means the
   * deadline passed mid-sentence; the local clock then hands in whatever
   * the server already holds.
   */
  function queueSave(nextA: Record<string, number>, nextB: Record<string, string>) {
    if (!signedIn || !attemptId) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch('/api/exam/answer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answersA: nextA, answersB: nextB })
        });
        if (res.ok) {
          const data = (await res.json()) as { remainingSeconds?: number };
          if (typeof data.remainingSeconds === 'number') setTimeLeft(data.remainingSeconds);
        }
      } catch {
        /* offline: the tab keeps the answers and the next change retries */
      }
    }, 600);
  }

  // The queue needs the marking key to know what was wrong, so it comes from
  // the server. A guest gets `signedIn: false` and is told to sign in rather
  // than shown an empty queue that reads as "nothing to review".
  async function loadReview() {
    try {
      const res = await fetch('/api/exam/review', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as ReviewQueuePayload;
      if (typeof data?.queue?.total === 'number') setReview(data);
    } catch {
      // A missing queue must never block the paper itself.
    }
  }

  reviewRef.current = loadReview;

  // Ticking clock. Paused once the paper has been graded, because a result
  // already on screen means the attempt is over and the countdown would only
  // be counting down to a resubmit the student cannot make.
  useEffect(() => {
    if (!started || expired || result) return;
    const timer = setInterval(() => setTimeLeft(t => Math.max(0, t - 1)), 1000);
    return () => clearInterval(timer);
  }, [started, expired, result]);

  // Expiry is derived from the clock rather than fired from inside it: a
  // state update inside a setState updater can run twice under StrictMode,
  // and submitting an exam twice is not idempotent.
  useEffect(() => {
    if (started && timeLeft <= 0 && !expired) setExpired(true);
  }, [started, timeLeft, expired]);

  // Time is up: hand in whatever has been answered. The guard on `result`
  // keeps this to a single submission, and the ref stops a failed submission
  // from retrying itself forever.
  useEffect(() => {
    if (!expired || result || submitting || autoSubmittedRef.current) return;
    autoSubmittedRef.current = true;
    gradeRef.current?.();
  }, [expired, result, submitting]);

  // On arrival: ask the server whether an attempt is already open (F-12).
  // If one is, it is resumed exactly as it was left — same paper, same
  // answers, the same remaining time off the server's clock. The full bank
  // is deliberately never fetched: a retake must not be able to read the
  // whole question pool before sitting it.
  useEffect(() => {
    if (mode !== 'exam') return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/exam/session', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as ExamSessionResponse;
        if (cancelled) return;
        setSignedIn(data.signedIn);
        if (data.expiredAttempt) {
          setNotice(
            `Your previous attempt ran out of time and was marked as it stood: ${data.expiredAttempt.totalScore}/${data.expiredAttempt.maxScore}.`
          );
        }
        if (data.session) {
          setPaper(data.session.paper);
          setAnswersA(data.session.savedAnswers.answersA ?? {});
          setAnswersB(
            Object.fromEntries(
              Object.entries(data.session.savedAnswers.answersB ?? {}).map(([id, v]) => [id, String(v)])
            )
          );
          setTimeLeft(data.session.remainingSeconds);
          setAttemptId(data.session.attemptId);
          setStarted(true);
        }
      } catch {
        if (!cancelled) setLoadError('Could not load the exam paper. Check the server is running, then reload.');
      } finally {
        if (!cancelled) setCheckingSession(false);
      }
    })();
    return () => {
      cancelled = true;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [mode]);

  // Loaded once per tab so the queue is visible before the paper starts, and
  // refreshed by Retake so the numbers on screen are never from a stale attempt.
  useEffect(() => {
    if (mode !== 'exam') return;
    reviewRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  if (mode === 'study') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">IFRS Standards &amp; ACCA FA (2026–27) Study Hub</h2>
            <p className="text-sm text-slate-600 mt-1">Track your syllabus mastery and jump straight to official IFRS Foundation and ACCA Global documentation.</p>
          </div>
          <div className="flex gap-2">
            <a href="https://www.accaglobal.com/content/dam/acca/global/PDF-students/fia/studyguides/fa_ffa_s26_j27_syllabus_and_study_guide.pdf" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:border-brand-500">
              ACCA FA 2026–27 Syllabus <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <a href="https://www.accaglobal.com/gb/en/student/practical-experience-per.html" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:border-brand-500">
              ACCA PER (36 Mos) <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {IFRS_STANDARDS.map(s => {
            // Evidence, not a flag: what the Journal Lab has seen this
            // student actually do against this standard.
            const record: MasteryRecord = topicProgress[s.code] ?? { status: 'NOT_STARTED', solvedVariants: [] };
            const status = record.status;
            const simulate = s.practiceTopics?.[0];
            return (
              <div key={s.code} className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between space-y-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="px-2.5 py-0.5 rounded-md text-xs font-bold bg-brand-700 text-white">{s.code}</span>
                    <div className="flex items-center gap-2">
                      <span
                        data-testid={`mastery-${slug(s.code)}`}
                        className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${MASTERY_BADGE[status]}`}
                      >
                        {STATUS_LABEL[status]}
                      </span>
                      {status === 'NOT_STARTED' && (
                        <button
                          type="button"
                          data-testid={`mastery-mark-${slug(s.code)}`}
                          onClick={() => onMarkRead(s.code)}
                          className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full border bg-slate-50 text-slate-600 border-slate-200 hover:border-brand-500"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Mark Studied
                        </button>
                      )}
                    </div>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">{s.title}</h3>
                  <p className="text-xs text-slate-600 leading-relaxed">{s.summary}</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                    <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200/80 text-emerald-950"><strong>Practice:</strong> {s.practicalTip}</div>
                    <div className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200/80 text-amber-950"><strong>Exam Tip:</strong> {s.examTip}</div>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed" data-testid={`mastery-evidence-${slug(s.code)}`}>
                    {simulate
                      ? status === 'MASTERED'
                        ? `Mastered on evidence: ${record.solvedVariants.length} different Journal Lab problems solved and posted.`
                        : `Mastered only by doing: solve ${MASTERY_VARIANTS_REQUIRED} different Journal Lab problems for this standard and post them correctly (${record.solvedVariants.length}/${MASTERY_VARIANTS_REQUIRED}).`
                      : 'No Journal Lab simulation exists for this standard, so the badge stops at Read — the exam assesses it, and the product will not claim practice it never saw.'}
                  </p>
                </div>
                <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-3 text-xs">
                  <a href={s.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-700 hover:underline inline-flex items-center gap-1">
                    IFRS Official Page <ExternalLink className="w-3 h-3" />
                  </a>
                  {s.extraUrl && (
                    <a href={s.extraUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-sky-700 hover:underline inline-flex items-center gap-1">
                      {s.extraLabel} <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {simulate && onPracticeTopic && (
                    <button
                      type="button"
                      data-testid={`mastery-lab-${slug(s.code)}`}
                      onClick={() => onPracticeTopic(simulate)}
                      className="font-semibold text-emerald-700 hover:underline inline-flex items-center gap-1"
                    >
                      Journal Lab <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">How IFRS lands in a real jurisdiction</h3>
            <p className="text-xs text-slate-600 mt-1">
              Context, not examinable material — the FA exam examines IFRS as issued by the IASB.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {JURISDICTION_NOTES.map(n => (
              <div key={n.code} className="bg-white rounded-2xl border border-dashed border-slate-300 p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <span className="px-2.5 py-0.5 rounded-md text-xs font-bold bg-slate-700 text-white">{n.code}</span>
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Context</span>
                </div>
                <div className="space-y-2">
                  <h4 className="text-sm font-bold text-slate-900">{n.title}</h4>
                  <p className="text-xs text-slate-600 leading-relaxed">{n.summary}</p>
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                    {n.facts.map(f => (
                      <div key={f.label} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-800">
                        <dt className="font-semibold text-slate-500">{f.label}</dt>
                        <dd className="mt-0.5">{f.value}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200/80 text-[11px] text-amber-950">
                    <strong>Caveat:</strong> {n.caveat}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-3 text-xs">
                  <a href={n.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-700 hover:underline inline-flex items-center gap-1">
                    Source <ExternalLink className="w-3 h-3" />
                  </a>
                  {n.extraUrl && (
                    <a href={n.extraUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-sky-700 hover:underline inline-flex items-center gap-1">
                      {n.extraLabel} <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const solutionA = new Map((result?.solutions?.sectionA ?? []).map(s => [s.id, s]));
  const solutionB = new Map((result?.solutions?.sectionB ?? []).map(s => [s.id, s]));
  const diagnosis = result?.diagnosis;

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">ACCA FA CBE Exam Simulator</h2>
          <p className="text-sm text-slate-600 mt-1">Section A: 35 two-mark objective questions (70 marks). Section B: two 15-mark multi-task questions — consolidations and accounts preparation (30 marks). Two hours, pass mark 50%.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1">
            <button type="button" onClick={() => setExamSec('A')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${examSec === 'A' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}>Section A (70m)</button>
            <button type="button" onClick={() => setExamSec('B')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${examSec === 'B' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}>Section B MTQ (30m)</button>
          </div>
          {started && !result && (
            <span
              role="timer"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold tabular-nums ${
                timeLeft <= 300
                  ? 'border-rose-300 bg-rose-50 text-rose-700'
                  : 'border-slate-200 bg-white text-slate-800'
              }`}
            >
              <Timer className="w-4 h-4" aria-hidden="true" />
              {formatClock(timeLeft)}
            </span>
          )}
          <button
            type="button"
            onClick={grade}
            disabled={!paper || !started || submitting}
            className="px-4 py-2 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-xs font-semibold shadow-xs disabled:opacity-60"
          >
            {submitting ? 'Grading…' : 'Submit & Grade'}
          </button>
        </div>
      </div>

      {loadError && (
        <div role="alert" className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-sm text-rose-800">
          {loadError}
        </div>
      )}

      {checkingSession && !loadError && (
        <div className="flex items-center gap-2 p-4 rounded-2xl bg-slate-50 border border-slate-200 text-sm text-slate-600" aria-live="polite">
          <Loader2 className="w-4 h-4 animate-spin" /> Checking for an attempt in progress…
        </div>
      )}

      {!started && !result && review && (
        <div
          className={`rounded-2xl border p-5 shadow-xs space-y-3 ${
            review.signedIn && review.queue.total > 0
              ? 'border-amber-200 bg-amber-50/70'
              : 'border-slate-200 bg-white'
          }`}
        >
          <div className="flex items-start gap-3">
            <span
              className={`mt-0.5 inline-flex items-center justify-center w-8 h-8 rounded-lg shrink-0 ${
                review.signedIn && review.queue.total > 0 ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'
              }`}
            >
              <History className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">
                {!review.signedIn
                  ? 'Sign in to keep a review queue'
                  : review.queue.total > 0
                    ? `${review.queue.total} item${review.queue.total === 1 ? '' : 's'} due for re-test`
                    : 'Nothing due for re-test'}
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed mt-1 max-w-2xl">
                {!review.signedIn
                  ? 'Your attempt history lives on your account. Without one the paper still grades, but nothing carries over — no diagnosis, no queue, nothing to re-test.'
                  : review.queue.total > 0
                    ? 'Every question or work document whose most recent attempt was wrong. Get it right once and it leaves the queue — sitting the full paper again is the re-test.'
                    : review.queue.attemptsConsidered === 0
                      ? 'Nothing attempted yet. The queue fills in after your first paper and drains as you prove yourself.'
                      : `All ${review.queue.mastered} item${review.queue.mastered === 1 ? '' : 's'} you have attempted are currently proven. The full paper is the re-test.`}
              </p>
            </div>
          </div>

          {review.signedIn && review.queue.total > 0 && (
            <ul className="flex flex-wrap gap-2">
              {review.queue.byArea.map(a => (
                <li
                  key={a.id}
                  className="rounded-full border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 tabular-nums"
                >
                  {a.label} · {a.count}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!started && !result && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex items-center justify-center w-8 h-8 rounded-lg bg-brand-50 text-brand-700 shrink-0">
              <Timer className="w-4 h-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Timed attempt — two hours</h3>
              <p className="text-xs text-slate-600 leading-relaxed mt-1 max-w-2xl">
                The clock starts when you press begin, and at zero the paper submits itself with
                whatever has been answered. Nothing is graded until then, so taking a break between
                questions costs time but not marks. The attempt lives on the server: reload or come
                back later and it picks up with the same paper, the same answers and the same
                remaining time.
              </p>
            </div>
          </div>

          <dl className="grid gap-3 sm:grid-cols-3">
            {[
              ['Section A', '35 objective questions', '70 marks'],
              ['Section B', 'Two multi-task questions', '30 marks'],
              ['Pass mark', 'Benchmark for ACCA FA', '50%']
            ].map(([label, detail, value]) => (
              <div key={label} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
                <dt className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</dt>
                <dd className="mt-0.5 text-xs font-semibold text-slate-800 tabular-nums">{value}</dd>
                <dd className="text-[11px] text-slate-500">{detail}</dd>
              </div>
            ))}
          </dl>

          <button
            type="button"
            onClick={() => void beginExam()}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-brand-700 hover:bg-brand-800 text-white text-sm font-semibold shadow-xs"
          >
            Begin — the clock starts now
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="p-4 rounded-2xl bg-sky-50 border border-sky-200 text-sm text-sky-900 flex flex-wrap items-center justify-between gap-3"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-white border border-sky-200 hover:border-sky-400"
          >
            Dismiss
          </button>
        </div>
      )}

      {expired && !result && (
        <div role="alert" className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-sm text-rose-800">
          Time is up. Your answers are being submitted automatically and the questions are locked.
        </div>
      )}

      {result && (
        <div role="status" className={`p-5 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${result.passed ? 'bg-emerald-50 border-emerald-300 text-emerald-950' : 'bg-rose-50 border-rose-300 text-rose-950'}`}>
          <div className="flex items-center gap-3">
            <Award className="w-6 h-6" />
            <div>
              <h3 className="text-sm font-bold">{result.passed ? 'PASS — ACCA FA Benchmark Achieved!' : 'Below 50% Pass Mark'}</h3>
              <p className="text-xs">Total: {result.totalScore}/{result.maxScore} ({Math.round((result.totalScore / result.maxScore) * 100)}%) · Sec A: {result.sectionAScore}/70 · Sec B: {result.sectionBScore}/30</p>
            </div>
          </div>
          <button type="button" onClick={() => { setResult(null); setAnswersA({}); setAnswersB({}); setExpired(false); setNotice(null); autoSubmittedRef.current = false; reviewRef.current?.(); void beginExam(); }} className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800">Retake</button>
        </div>
      )}

      {diagnosis && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">Diagnosis by syllabus area</h3>
              <p className="text-xs text-slate-600 leading-relaxed mt-1 max-w-2xl">
                Section A scored by area instead of one lump. Work the priorities in order — read
                the note, generate a question on the topic, then retake. An area drops off the
                list once it reaches 75%.
              </p>
            </div>
            <div className="text-right shrink-0 space-y-1.5">
              <div>
                <div className="text-lg font-extrabold tabular-nums text-slate-900">
                  {diagnosis.secureCount}/{diagnosis.areas.length}
                </div>
                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">areas secure</div>
              </div>
              {paper && diagnosis.answered < paper.sectionA.length && (
                <div className="text-[11px] text-slate-600">
                  <span className="font-bold text-slate-800 tabular-nums">{diagnosis.answered}</span>
                  {' / '}{paper.sectionA.length} attempted — anything not reached scores as a miss
                </div>
              )}
            </div>
          </div>

          <ul className="space-y-2.5">
            {diagnosis.areas.map(area => {
              const { practiceTopic, suggestTab } = area;
              const note = area.standardCode
                ? IFRS_STANDARDS.find(s => s.code === area.standardCode)
                : undefined;
              const tone =
                area.verdict === 'SECURE'
                  ? { badge: 'bg-emerald-100 text-emerald-800', bar: 'bg-emerald-500', word: 'Secure' }
                  : area.verdict === 'NEEDS_WORK'
                    ? { badge: 'bg-amber-100 text-amber-800', bar: 'bg-amber-500', word: 'Needs work' }
                    : { badge: 'bg-rose-100 text-rose-800', bar: 'bg-rose-500', word: 'Weak' };
              const tabWord = suggestTab === 'ledger' ? 'the journal & ledger' : 'the statements';

              return (
                <li key={area.id} className="rounded-xl border border-slate-200 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-slate-900">{area.label}</span>
                      <span className="ml-2 text-[11px] text-slate-500">{area.chapter}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${tone.badge}`}>
                        {tone.word}
                      </span>
                      <span className="text-xs font-bold tabular-nums text-slate-800">
                        {area.correct}/{area.total}
                      </span>
                    </div>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden" aria-hidden="true">
                    <div
                      className={`h-full rounded-full ${tone.bar}`}
                      style={{ width: `${area.percent}%` }}
                    />
                  </div>

                  {area.missedTopics.length > 0 && (
                    <p className="text-[11px] text-slate-600">
                      <span className="font-semibold text-slate-700">Missed:</span>{' '}
                      {area.missedTopics.join(' · ')}
                    </p>
                  )}

                  {area.verdict !== 'SECURE' && (note || practiceTopic || suggestTab) && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {note && (
                        <a
                          href={note.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:border-brand-500 hover:text-brand-700"
                        >
                          <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                          {note.code} — read the note
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                      {practiceTopic && onPracticeTopic && (
                        <button
                          type="button"
                          onClick={() => onPracticeTopic(practiceTopic)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-700 hover:bg-brand-800 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-xs"
                        >
                          Generate a question on this
                          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                      {!practiceTopic && suggestTab && onGoToTab && (
                        <button
                          type="button"
                          onClick={() => onGoToTab(suggestTab)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:border-brand-500 hover:text-brand-700"
                        >
                          Open {tabWord}
                          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {paper && started && examSec === 'A' && (
        <div className="space-y-4">
          {paper.sectionA.map((q, idx) => {
            const solution = solutionA.get(q.id);
            return (
            <div key={q.id} className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
              <div className="text-xs font-bold text-brand-700">Q{idx + 1} · {q.topic} (2 Marks)</div>
              <p className="text-sm font-medium text-slate-900">{q.q}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {q.options.map((opt, oIdx) => {
                  const chosen = answersA[q.id] === oIdx;
                  let cls = chosen ? 'border-brand-700 bg-brand-50 text-brand-900 font-semibold' : 'border-slate-200 hover:border-brand-500';
                  if (result && solution) {
                    if (oIdx === solution.answer) cls = 'border-emerald-600 bg-emerald-50 text-emerald-900 font-semibold';
                    else if (chosen) cls = 'border-rose-500 bg-rose-50 text-rose-900';
                  }
                  return (
                    <button key={oIdx} type="button" onClick={() => { if (result || expired) return; const next = { ...answersA, [q.id]: oIdx }; setAnswersA(next); queueSave(next, answersB); }} className={`text-left px-3.5 py-2.5 rounded-xl border text-xs ${cls}`}>
                      <strong className="mr-1.5">{String.fromCharCode(65 + oIdx)}.</strong>{opt}
                    </button>
                  );
                })}
              </div>
              {result && solution && (
                <div className="p-2.5 rounded-xl bg-slate-50 text-xs text-slate-700"><strong>Working:</strong> {solution.explanation}</div>
              )}
            </div>
            );
          })}
        </div>
      )}

      {paper && started && examSec === 'B' && (
        <div className="space-y-6">
          {paper.sectionBGroups.map(group => {
            const parts = paper.sectionB.filter(t => t.task === group.id);
            return (
            <div key={group.id} className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
              <h3 className="text-base font-bold text-slate-900">{group.title}</h3>
              <p className="text-xs text-slate-600 bg-slate-50 p-4 rounded-xl border border-slate-200 leading-relaxed">
                {group.scenario}
              </p>
              <div className="space-y-3">
                {parts.map(t => {
                  const solution = solutionB.get(t.id);
                  return (
                    <div key={t.id} className="p-4 rounded-xl border border-slate-200 space-y-2">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <label htmlFor={`mtq-${t.id}`} className="text-xs font-semibold text-slate-900">{t.label}</label>
                        <input
                          id={`mtq-${t.id}`}
                          type="number"
                          value={answersB[t.id] || ''}
                          onChange={e => { const next = { ...answersB, [t.id]: e.target.value }; setAnswersB(next); queueSave(answersA, next); }}
                          disabled={!!result || expired}
                          placeholder="Amount ($)"
                          className="w-36 px-3 py-1.5 rounded-xl border border-slate-300 text-xs text-right tabular-nums disabled:bg-slate-100 disabled:text-slate-500"
                        />
                      </div>
                      {result && solution && (
                        <div className="text-xs text-slate-700"><strong>Expected ${solution.expected.toLocaleString()}:</strong> {solution.working}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
