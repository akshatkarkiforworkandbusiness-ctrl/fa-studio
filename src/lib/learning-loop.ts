/**
 * Server-only learning-loop analytics: turn a raw exam attempt into a
 * diagnosis by syllabus area, and turn the attempt history into a review
 * queue of everything the student has not yet proved they know.
 *
 * WHY SERVER-ONLY — this module imports `exam-bank`, which holds the marking
 * key. Client components must never import it at runtime or the answers would
 * be bundled into the page source. The browser receives only aggregates
 * (area, correct/total, verdict), computed in `/api/exam/submit` and
 * `/api/exam/review`; none of that reveals an answer the student does not
 * already see in their worked solutions after submission.
 *
 * `import type` from this module is safe — types are erased at compile time
 * and never reach the client bundle.
 *
 * The loop it supports is: sit the paper → diagnose by area → read the note
 * and practise the topic → retake → watch the queue shrink.
 */

import { ACCA_EXAM_SECTION_A } from './exam-bank';
import type { PracticeTopic } from './practice-lab';

export interface SyllabusArea {
  /** Stable id, used as the key in state and in the priority list. */
  id: string;
  label: string;
  /** Where this sits in the ACCA study guide. */
  chapter: string;
  /** `code` of a standard in `curriculum.ts`, for the inline study note. */
  standardCode?: string;
  /** Journal Lab topic to prescribe, where the lab has one for this area. */
  practiceTopic?: PracticeTopic;
  /** Otherwise, the tab where these figures actually live. */
  suggestTab?: 'statements' | 'ledger';
  /** Exact `SectionAQuestion.topic` strings belonging to this area. */
  topics: string[];
}

/**
 * Every one of the 35 Section A topics must appear in exactly one area, or a
 * question would silently drop out of the diagnosis. The invariant is
 * asserted in `learning-loop.test.ts`.
 */
export const SYLLABUS_AREAS: SyllabusArea[] = [
  {
    id: 'foundations',
    label: 'Accounting foundations',
    chapter: 'Ch. 1–6 · Double entry, the equation and the cash book',
    suggestTab: 'ledger',
    topics: [
      'Accounting Equation',
      'Conceptual Framework',
      'Cash Book',
      'Discounts',
      'Dividends',
      'Loan Interest'
    ]
  },
  {
    id: 'accruals',
    label: 'Accruals & cut-off',
    chapter: 'Ch. 5–6 · Matching, accruals, prepayments and deferrals',
    standardCode: 'IAS 10',
    practiceTopic: 'ACCRUALS',
    topics: ['Accruals', 'Prepayments', 'Deferred Income', 'IAS 10 Events']
  },
  {
    id: 'inventory',
    label: 'Inventories',
    chapter: 'Ch. 8 · Cost formulas and net realisable value',
    standardCode: 'IAS 2',
    practiceTopic: 'INVENTORY',
    topics: ['IAS 2 Inventory']
  },
  {
    id: 'non-current-assets',
    label: 'Non-current assets',
    chapter: 'Ch. 9 & 11 · Depreciation, disposals and intangibles',
    standardCode: 'IAS 16',
    practiceTopic: 'NON_CURRENT_ASSETS',
    topics: ['IAS 16 Depreciation', 'IAS 16 Straight-Line', 'IAS 16 Disposals', 'IAS 38 Intangibles']
  },
  {
    id: 'provisions',
    label: 'Provisions & contingencies',
    chapter: 'Ch. 12 · Recognition, measurement and disclosure',
    standardCode: 'IAS 37',
    practiceTopic: 'PROVISIONS',
    topics: ['IAS 37 Provisions', 'IAS 37 Recognition']
  },
  {
    id: 'cash-flow',
    label: 'Cash flow statement',
    chapter: 'Ch. 13 · Operating, investing and financing activities',
    standardCode: 'IAS 7',
    suggestTab: 'statements',
    topics: [
      'IAS 7 Cash Flows',
      'IAS 7 Financing',
      'IAS 7 Indirect Method',
      'IAS 7 Interest Paid',
      'IAS 7 Interest Received',
      'IAS 7 Investing'
    ]
  },
  {
    id: 'ratios',
    label: 'Ratios & performance',
    chapter: 'Ch. 18 · Interpreting what the statements say',
    suggestTab: 'statements',
    topics: [
      'Ratios — Acid Test',
      'Ratios — Gross Margin',
      'Ratios — Liquidity',
      'Ratios — Receivables Days',
      'Ratios — ROCE',
      'Ratios (Ch. 18)'
    ]
  },
  {
    id: 'errors',
    label: 'Errors, suspense & bank rec',
    chapter: 'Ch. 7 · Finding and correcting what went wrong',
    practiceTopic: 'ERRORS',
    topics: [
      'Bank Reconciliation',
      'Bank Rec — Statement Balance',
      'Errors — Cash Book',
      'Errors of Principle',
      'Suspense Accounts',
      'Trial Balance Difference'
    ]
  }
];

const AREA_BY_TOPIC = new Map<string, SyllabusArea>();
for (const area of SYLLABUS_AREAS) {
  for (const topic of area.topics) AREA_BY_TOPIC.set(topic, area);
}

export const areaForTopic = (topic: string): SyllabusArea | undefined =>
  AREA_BY_TOPIC.get(topic);

/**
 * SECURE at 75% rather than 100% because an area can be a single question —
 * demanding a clean sweep would label a student WEAK for missing one item,
 * which is noise, not signal. Below 40% means most of the area was missed.
 */
export type Verdict = 'SECURE' | 'NEEDS_WORK' | 'WEAK';

export interface AreaResult {
  id: string;
  label: string;
  chapter: string;
  standardCode?: string;
  practiceTopic?: PracticeTopic;
  suggestTab?: 'statements' | 'ledger';
  correct: number;
  total: number;
  percent: number;
  verdict: Verdict;
  /** Topic strings answered wrongly in this area. */
  missedTopics: string[];
}

export interface ExamDiagnosis {
  /** All areas, weakest first. */
  areas: AreaResult[];
  /** Ids of every area that is not SECURE, weakest first — the work list. */
  priorities: string[];
  secureCount: number;
  weakCount: number;
  /** Section A questions the student actually attempted, out of 35. */
  answered: number;
}

const verdictFor = (percent: number): Verdict =>
  percent >= 75 ? 'SECURE' : percent >= 40 ? 'NEEDS_WORK' : 'WEAK';

/**
 * Score Section A by syllabus area.
 *
 * An unanswered question counts against the area but not against `answered`,
 * so a student who runs out of time sees their real coverage rather than a
 * diagnosis that quietly ignores the questions they never reached.
 */
export function diagnoseSectionA(
  answers: Record<string, number>,
  paperIds?: readonly string[]
): ExamDiagnosis {
  const buckets = new Map<string, { correct: number; total: number; missed: string[] }>();
  for (const area of SYLLABUS_AREAS) buckets.set(area.id, { correct: 0, total: 0, missed: [] });

  // The paper defines the attempt: questions not handed out are outside
  // this diagnosis entirely, not unanswered failures. Without this, a
  // retake drawn from a larger bank would report unseen questions as
  // topics the student got wrong.
  const paper = paperIds ? new Set(paperIds) : null;

  let answered = 0;
  for (const q of ACCA_EXAM_SECTION_A) {
    if (paper && !paper.has(q.id)) continue;
    const area = AREA_BY_TOPIC.get(q.topic);
    // Unmapped topics are impossible if the coverage test passes; skipping
    // rather than throwing keeps a diagnosis from taking down a submission.
    if (!area) continue;
    const bucket = buckets.get(area.id)!;
    bucket.total += 1;

    const chosen = answers[q.id];
    if (chosen !== undefined) answered += 1;
    if (chosen === q.answer) bucket.correct += 1;
    else bucket.missed.push(q.topic);
  }

  const areas: AreaResult[] = SYLLABUS_AREAS.map(area => {
    const bucket = buckets.get(area.id)!;
    const percent = bucket.total === 0 ? 100 : Math.round((bucket.correct / bucket.total) * 100);
    return {
      id: area.id,
      label: area.label,
      chapter: area.chapter,
      standardCode: area.standardCode,
      practiceTopic: area.practiceTopic,
      suggestTab: area.suggestTab,
      correct: bucket.correct,
      total: bucket.total,
      percent,
      verdict: verdictFor(percent),
      missedTopics: bucket.missed
    };
    // Weakest first, then the larger area — a 0/6 deserves attention before
    // a 0/1.
  }).sort((a, b) => a.percent - b.percent || b.total - a.total);

  return {
    areas,
    priorities: areas.filter(a => a.verdict !== 'SECURE').map(a => a.id),
    secureCount: areas.filter(a => a.verdict === 'SECURE').length,
    weakCount: areas.filter(a => a.verdict === 'WEAK').length,
    answered
  };
}

/* ------------------------------------------------------------------ *
 * Review queue — derived from attempt history, so no schema is needed.
 * ------------------------------------------------------------------ */

/** The two columns read off `ExamAttempt`. */
export interface AttemptRecord {
  answersJson: string;
  createdAt: Date | string;
}

export interface ReviewItem {
  questionId: string;
  topic: string;
  areaId: string;
  areaLabel: string;
  /** Attempts in which this question was answered wrongly. */
  timesMissed: number;
  lastMissedAt: string;
}

export interface ReviewQueue {
  /** Due for re-test, most-missed first. */
  items: ReviewItem[];
  byArea: Array<{ id: string; label: string; count: number }>;
  total: number;
  /** Questions whose most recent answer was right — out of the queue. */
  mastered: number;
  attemptsConsidered: number;
}

const EMPTY_QUEUE: ReviewQueue = {
  items: [],
  byArea: [],
  total: 0,
  mastered: 0,
  attemptsConsidered: 0
};

/**
 * Which questions are due?
 *
 * The most recent attempt at a question is the only one that counts: wrong →
 * back in the queue, right → out until it is missed again. That single rule
 * gives a mastery model with no new table — `ExamAttempt.answersJson` already
 * records every answer — and it means the queue shrinks visibly as the
 * student proves themselves, which is the feedback the loop runs on.
 *
 * Blank answers are skipped rather than treated as wrong: never reaching a
 * question is not evidence about the question.
 */
export function buildReviewQueue(attempts: AttemptRecord[]): ReviewQueue {
  if (attempts.length === 0) return EMPTY_QUEUE;

  const parsed: Array<{ answers: Record<string, number>; at: number }> = [];
  for (const attempt of attempts) {
    try {
      const body = JSON.parse(attempt.answersJson) as { answersA?: Record<string, number> };
      if (!body.answersA || typeof body.answersA !== 'object') continue;
      const at = new Date(attempt.createdAt).getTime();
      parsed.push({ answers: body.answersA, at: Number.isFinite(at) ? at : 0 });
    } catch {
      // One corrupt record must not take the whole queue down.
    }
  }
  if (parsed.length === 0) return EMPTY_QUEUE;

  // Oldest first, so "latest" really is the latest.
  parsed.sort((a, b) => a.at - b.at);

  const latest = new Map<string, number>();
  const timesMissed = new Map<string, number>();
  const lastMissedAt = new Map<string, number>();

  for (const attempt of parsed) {
    for (const q of ACCA_EXAM_SECTION_A) {
      const chosen = attempt.answers[q.id];
      if (chosen === undefined) continue;
      latest.set(q.id, chosen);
      if (chosen === q.answer) continue;
      timesMissed.set(q.id, (timesMissed.get(q.id) ?? 0) + 1);
      lastMissedAt.set(q.id, attempt.at);
    }
  }

  const items: ReviewItem[] = [];
  let mastered = 0;

  for (const q of ACCA_EXAM_SECTION_A) {
    const chosen = latest.get(q.id);
    if (chosen === undefined) continue;
    if (chosen === q.answer) {
      mastered += 1;
      continue;
    }
    const area = AREA_BY_TOPIC.get(q.topic);
    if (!area) continue;
    items.push({
      questionId: q.id,
      topic: q.topic,
      areaId: area.id,
      areaLabel: area.label,
      timesMissed: timesMissed.get(q.id) ?? 1,
      lastMissedAt: new Date(lastMissedAt.get(q.id) ?? Date.now()).toISOString()
    });
  }

  items.sort((a, b) => b.timesMissed - a.timesMissed || a.topic.localeCompare(b.topic));

  const byArea = new Map<string, { id: string; label: string; count: number }>();
  for (const item of items) {
    const existing = byArea.get(item.areaId);
    if (existing) existing.count += 1;
    else byArea.set(item.areaId, { id: item.areaId, label: item.areaLabel, count: 1 });
  }

  return {
    items,
    byArea: [...byArea.values()].sort((a, b) => b.count - a.count),
    total: items.length,
    mastered,
    attemptsConsidered: parsed.length
  };
}

/* ------------------------------------------------------------------ *
 * Work Inbox mistakes (F-15)
 * ------------------------------------------------------------------ */

/** A persisted Work Inbox attempt, shaped the way the queue reads it. */
export interface WorkAttemptRecord {
  /** Two companies served the same seed carry the same item id — the
   * company is what keeps their histories (and their queue entries)
   * apart. */
  companyId: string;
  itemId: string;
  /** The practice topic behind the document — the way in to a syllabus area. */
  topic: string;
  classificationCorrect: boolean;
  /** Whether the journal passed at Check time. */
  passed: boolean;
  /** Whether this attempt's journal was posted to the ledger. */
  posted: boolean;
  createdAt: Date;
}

export interface WorkQueueSlice {
  /** Documents still to finish: attempted, never posted, not yet clean. */
  due: ReviewItem[];
  /** Documents whose work is done — clean latest attempt, or posted. */
  proven: number;
}

/** RECEIVABLES → "Receivables": the chip for a topic no syllabus panel claims. */
const chipLabel = (topic: string) =>
  topic
    .toLowerCase()
    .split('_')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

/**
 * Work Inbox errors join the same re-test queue the paper feeds (F-15).
 *
 * The rule mirrors the exam's exactly: the most recent attempt decides,
 * so a document leaves the queue once its newest try is clean — or once
 * it has been posted, because a wrong classification cannot be re-picked
 * after the reveal and posting is how that mistake is closed out. The
 * area comes from the syllabus panel that owns the practice topic; a
 * topic no panel claims still reaches the queue under its own chip
 * rather than being dropped, because the mistake still happened.
 */
export function summarizeWorkAttempts(rows: WorkAttemptRecord[]): WorkQueueSlice {
  const byItem = new Map<string, WorkAttemptRecord[]>();
  for (const row of rows) {
    // Company first: the same slot in two companies is two documents.
    const key = `${row.companyId}:${row.itemId}`;
    const list = byItem.get(key);
    if (list) list.push(row);
    else byItem.set(key, [row]);
  }

  const due: ReviewItem[] = [];
  let proven = 0;

  for (const [key, list] of byItem) {
    // Rows arrive oldest first, so the last one is the latest attempt.
    const latest = list[list.length - 1];
    if (list.some(r => r.posted) || (latest.classificationCorrect && latest.passed)) {
      proven += 1;
      continue;
    }
    const area = SYLLABUS_AREAS.find(a => a.practiceTopic === latest.topic);
    const timesMissed = list.filter(r => !(r.classificationCorrect && r.passed)).length;
    due.push({
      // The key already names the company and the queue slot, so it
      // doubles as the queue's item id without a second prefix.
      questionId: key,
      topic: area?.topics[0] ?? chipLabel(latest.topic),
      areaId: area?.id ?? `work-${latest.topic.toLowerCase()}`,
      areaLabel: area?.label ?? chipLabel(latest.topic),
      timesMissed,
      lastMissedAt: latest.createdAt.toISOString()
    });
  }

  due.sort((a, b) => b.timesMissed - a.timesMissed || a.topic.localeCompare(b.topic));
  return { due, proven };
}

/**
 * Merge work documents into the queue the exam tab renders: same list,
 * same chips, same totals — one picture of what is outstanding across
 * the paper and the inbox. `attemptsConsidered` keeps counting papers
 * sat only; a work document is not an attempt at the paper.
 */
export function withWorkMistakes(queue: ReviewQueue, rows: WorkAttemptRecord[]): ReviewQueue {
  const { due, proven } = summarizeWorkAttempts(rows);
  if (!due.length && proven === 0) return queue;

  const items = [...queue.items, ...due].sort(
    (a, b) => b.timesMissed - a.timesMissed || a.topic.localeCompare(b.topic)
  );

  const byArea = new Map<string, { id: string; label: string; count: number }>();
  for (const item of items) {
    const existing = byArea.get(item.areaId);
    if (existing) existing.count += 1;
    else byArea.set(item.areaId, { id: item.areaId, label: item.areaLabel, count: 1 });
  }

  return {
    ...queue,
    items,
    byArea: [...byArea.values()].sort((a, b) => b.count - a.count),
    total: queue.total + due.length,
    mastered: queue.mastered + proven
  };
}
