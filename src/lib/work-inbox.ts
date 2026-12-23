/**
 * The work inbox — work that arrives, rather than work you pick.
 *
 * Every other practice surface in the app is chosen: you open the Exam
 * Journal Lab and pick *Accruals & prepayments* from a dropdown, so the
 * standard you need is on screen before you have read a word of the
 * question. That is revision. A financial accountant does not get to pick:
 * a document lands, and the first thing they have to work out is *what
 * this is* — which is a different, and much more testable, skill.
 *
 * So an inbox item is built in two halves that are deliberately kept apart:
 *
 * 1. **The document.** `PracticeEvent.document` states facts and stops. It
 *    never names the treatment, never names the topic, and never repeats
 *    the event title. What actually happened is described; what to do about
 *    it is not.
 *
 * 2. **The classification.** The student picks the treatment from a short
 *    list before anything is revealed. The wrong answers are not random —
 *    `NEAR_MISSES` pairs each treatment with the two a student who misread
 *    the document could genuinely have reached for, and a test asserts
 *    every one of them is some *other* event's real treatment, so a renamed
 *    treatment cannot leave a dead string behind.
 *
 * The topic, the title, the hints and the rationale stay hidden until the
 * item has been attempted. Only then does the app say what this was, which
 * syllabus area it belongs to, and why the answer is the answer.
 *
 * Grading and model answers are untouched: a work item wraps a
 * `PracticeEvent`, so the entry is still marked against the tested builders
 * in `period-end.ts` and still posts to the same live ledger. The only new
 * thing here is what is withheld, and for how long.
 */
import {
  PRACTICE_TOPICS,
  availableTopics,
  generatePracticeProblem,
  mulberry32
} from './practice-lab';
import type { PracticeEvent, PracticeTopic } from './practice-lab';
import type { AccountDef } from './accounting-engine';

export interface WorkItem {
  /** Stable for a given seed, so React keys and per-item state hold. */
  id: string;
  /** What the student must decide. Exactly one of these is right. */
  choices: string[];
  /** The right classification, revealed only once the item has been tried. */
  answer: string;
  /** Syllabus area behind it, revealed with the answer. */
  topic: PracticeTopic;
  topicLabel: string;
  /** The event underneath: supplies the document, the marking and the rationale. */
  event: PracticeEvent;
}

/**
 * Wrong answers that sit convincingly beside each treatment.
 *
 * Random distractors from the whole set would be trivially wrong — nobody
 * confuses a stock write-down with a suspense correction — so each
 * treatment is paired with confusions that are actually taught together:
 * accrual against prepayment, reducing balance against straight line,
 * an ECL allowance against an inventory write-down, an IAS 37 obligation
 * against an IAS 1 charge.
 *
 * Every value here must be some other event's `treatment`. The test checks
 * that, which means renaming a treatment breaks the build rather than
 * quietly leaving an unreachable option in the interface.
 */
const NEAR_MISSES: Record<string, string[]> = {
  accrual: ['Release the part already used', 'Move the debit across to the right account'],
  prepayment: ['Accrue the cost in this year', 'Take up what has been delivered'],
  allowance: ['Bring stock down to what it realises', 'Measure the obligation at its discounted cost'],
  nrv: ['Adjust the estimate to the required balance', 'Measure the obligation at its discounted cost'],
  provision: ['Accrue the cost in this year', 'Adjust the estimate to the required balance'],
  disposal: ['Apply the rate to the amount still to be written off', 'Accrue the cost in this year'],
  'depreciation-reducing': [
    'Spread cost over the life, part year included',
    'Take the asset out and balance the difference'
  ],
  'depreciation-straight-line': [
    'Apply the rate to the amount still to be written off',
    'Take the asset out and balance the difference'
  ],
  revenue: ['Release the part already used', 'Adjust the estimate to the required balance'],
  suspense: ['Accrue the cost in this year', 'Adjust the estimate to the required balance']
};

function shuffle<T>(rng: () => number, list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface WorkInboxOptions {
  accounts: AccountDef[];
  /** Defaults to a fixed seed so a given queue can be asserted on. */
  seed?: number;
  fiscalYearEnd?: string;
  company?: string;
  /** How many documents are in the queue. */
  count?: number;
}

/**
 * Build a queue of documents to classify and journalise.
 *
 * Pure in `(seed, chart)` — no ledger is read, because nothing here is
 * marked at build time. The document and the model answer are both resolved
 * against the live books when they are needed, exactly as `prompt` and
 * `expected` are in the practice lab, so a queue never quotes a balance the
 * ledger has since moved away from.
 *
 * Returns an empty array only for an empty chart.
 */
export function buildWorkInbox(options: WorkInboxOptions): WorkItem[] {
  const { accounts } = options;
  if (!accounts.length) return [];

  const seed = options.seed ?? 20250630;
  const fiscalYearEnd = options.fiscalYearEnd ?? '2025-12-31';
  const company = options.company ?? 'the business';
  const count = options.count ?? 5;

  // MIXED is a revision mode, not a syllabus area, and the whole point of
  // the reveal is to name the area afterwards.
  const topics = availableTopics(accounts).filter(t => t !== 'MIXED');
  if (!topics.length) return [];

  const rng = mulberry32(seed);
  const served = new Set<string>();
  const items: WorkItem[] = [];

  for (let i = 0; i < count; i++) {
    const topic = topics[i % topics.length];
    const problem = generatePracticeProblem({
      accounts,
      company,
      topic,
      fiscalYearEnd,
      seed: seed + i * 977
    });
    if (!problem || !problem.events.length) continue;

    // A topic can carry more than one event — non-current assets carry both
    // depreciation and disposal — so take the first one not yet served
    // rather than the same one every time the topic comes round. When every
    // event in the topic has been used, fall back to a fresh seed of the
    // same event: different figures, same treatment.
    const event =
      problem.events.find(e => !served.has(e.id)) ?? problem.events[i % problem.events.length];
    served.add(event.id);

    const answer = event.treatment;
    const near = (NEAR_MISSES[event.id] ?? []).filter(m => m !== answer);
    const choices = shuffle(rng, [answer, ...near]).slice(0, 1 + Math.min(3, near.length));

    items.push({
      id: `inbox-${seed.toString(36)}-${i}`,
      choices,
      answer,
      topic,
      topicLabel: PRACTICE_TOPICS.find(t => t.id === topic)?.label ?? topic,
      event
    });
  }

  return items;
}
