/**
 * Exam-style practice problems.
 *
 * A problem is a short narrative plus a set of events. Each event states
 * something that has happened in the period and asks the student for the
 * journal entry that records it. The student checks the entry against the
 * model answer, and only then posts it to the live ledger — at which point
 * the financial statements recompute, because they are derived from the
 * ledger on every render and never stored.
 *
 * Two rules shape everything here:
 *
 * 1. **Model answers are computed, never written by hand.** Every expected
 *    entry comes out of the same tested builders in `period-end.ts` that the
 *    rest of the app uses (`buildAccrualJournal`, `computeInventoryWriteDown`,
 *    `buildDisposalJournal`, ...). A hand-typed answer is an answer that can
 *    drift away from the standard it is supposed to teach.
 *
 * 2. **Events adapt to the chart they are generated against.** The three
 *    scenarios do not share one chart: `2120` is *Deferred Subscription
 *    Revenue* in SaaS and does not exist in Retail or Atlas, so the same
 *    code can mean a liability of one kind in one chart and nothing at all
 *    in another. An event is therefore only generated when the accounts it
 *    needs are present **and** carry the meaning the event assumes, which is
 *    why account probes match on name as well as code.
 *
 * Figures are chosen so every intermediate step divides exactly, because a
 * hint that displays a rounded number while the model answer holds an exact
 * one teaches the student to doubt both.
 *
 * Everything is a pure function of `(seed, chart)`, so a given seed always
 * produces the same problem and the tests can assert on real answers.
 */
import {
  buildAccrualJournal,
  buildAllowanceJournal,
  buildDisposalJournal,
  buildPrepaymentReleaseJournal,
  buildPrepaymentSchedule,
  buildWriteDownJournal,
  computeInventoryWriteDown,
  computeProvisionSchedule,
  computeReceivablesAllowance,
  r2
} from './period-end';
import { validateJournalBalance } from './accounting-engine';
import type { AccountDef, ComputedAccount, JournalLineInput } from './accounting-engine';

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

export type PracticeTopic =
  | 'ACCRUALS'
  | 'RECEIVABLES'
  | 'INVENTORY'
  | 'PROVISIONS'
  | 'NON_CURRENT_ASSETS'
  | 'REVENUE'
  | 'ERRORS'
  | 'MIXED';

export type PracticeDifficulty = 'FOUNDATION' | 'APPLIED' | 'EXAM';

/** The live books an event is resolved against. */
export interface PracticeContext {
  accounts: AccountDef[];
  ledger: Record<string, ComputedAccount>;
}

/**
 * A source document as it would land in a working queue.
 *
 * Deliberately *not* the same as `prompt`. The prompt is written as an
 * instruction to a student who has already been told what topic they are
 * practising; the document is what a bookkeeper actually receives, so it
 * states facts and stops there.
 */
export interface WorkDocument {
  /** e.g. `SER-1503`, `AR-AGE-01`, `JE-CORR-01`. */
  ref: string;
  /** Who it came from: a counterparty, a team, or the books themselves. */
  from: string;
  /** What happened, stated as fact. Never names the treatment. */
  narrative: string;
  /** Supporting lines, as they appear on the document. */
  details: string[];
}

export interface PracticeEvent {
  id: string;
  title: string;
  /**
   * What happened, in the student's terms. A function because some stories
   * quote live balances — the loss allowance is stated against whatever the
   * receivables hold right now, not against a figure frozen at generation.
   */
  prompt: (ctx: PracticeContext) => string;
  /**
   * The same event as it arrives in an inbox: the source document, in facts
   * only. It must never name the treatment or the topic, because the student
   * classifies it *before* being told what it is — that gap between seeing
   * the document and knowing what to do is the whole point of the exercise.
   * `prompt` may name it; `document` may not.
   */
  document: (ctx: PracticeContext) => WorkDocument;
  /**
   * The classification the student has to make, in a bookkeeper's words.
   * The distractors offered beside it are other events' treatments, so a
   * wrong answer is always a real alternative treatment rather than a
   * sentence nobody would ever have written.
   */
  treatment: string;
  standard: string;
  marks: number;
  /**
   * The model answer, resolved when it is needed rather than when the
   * problem is generated: a frozen answer would go stale the moment the
   * student posted anything else.
   */
  expected: (ctx: PracticeContext) => JournalLineInput[];
  /** Progressive disclosure: approach, then accounts, then the working. */
  hints: (ctx: PracticeContext) => [string, string, string];
  /** Shown once the event has been checked. */
  rationale: string;
}

export interface PracticeProblem {
  id: string;
  seed: number;
  topic: PracticeTopic;
  difficulty: PracticeDifficulty;
  title: string;
  company: string;
  fiscalYearEnd: string;
  preamble: string[];
  events: PracticeEvent[];
  totalMarks: number;
}

export interface GenerateOptions {
  accounts: AccountDef[];
  /** Company name, used only to make the narrative read naturally. */
  company?: string;
  topic?: PracticeTopic;
  difficulty?: PracticeDifficulty;
  seed?: number;
  fiscalYearEnd?: string;
}

/* ------------------------------------------------------------------ *
 * Grading
 * ------------------------------------------------------------------ */

export type EventStatus =
  | 'CORRECT'
  | 'PARTIAL'
  | 'INCORRECT'
  | 'UNANSWERED'
  /** The right answer was to post nothing at all. */
  | 'NO_ENTRY_REQUIRED';

export interface EventGrade {
  status: EventStatus;
  /** Model-answer lines matched exactly, on account, side and amount. */
  matched: number;
  expectedCount: number;
  balanced: boolean;
  totalDr: number;
  totalCr: number;
  marksAwarded: number;
  marksAvailable: number;
  feedback: string[];
}

export interface ProblemGrade {
  results: EventGrade[];
  score: number;
  maxScore: number;
  percent: number;
  correctCount: number;
}

/** Hint rung a student has reached; 0 means none requested yet. */
export type HintLevel = 0 | 1 | 2 | 3;

/* ------------------------------------------------------------------ *
 * Deterministic randomness
 * ------------------------------------------------------------------ */

type Rng = () => number;

/** mulberry32 — small, fast, and reproducible from a 32-bit seed. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

/** A round figure in `step` units, so the arithmetic in a hint is exact. */
function money(rng: Rng, min: number, max: number, step: number): number {
  const steps = Math.max(1, Math.floor((max - min) / step));
  return min + Math.floor(rng() * (steps + 1)) * step;
}

function pickOne<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)];
}

function shuffled<T>(rng: Rng, items: readonly T[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function shiftMonth(month: string, offset: number): string {
  const [y, m] = month.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return month;
  const total = y * 12 + (m - 1) + offset;
  const year = Math.floor(total / 12);
  const mon = ((total % 12) + 12) % 12;
  return `${year}-${String(mon + 1).padStart(2, '0')}`;
}

/**
 * Money as it should be written down.
 *
 * A whole dollar prints as `$1,200`; anything else keeps its cents rather
 * than rounding away the figure a student is meant to reproduce.
 */
function usd(n: number): string {
  const v = r2(n);
  return Number.isInteger(v)
    ? `$${v.toLocaleString('en-US')}`
    : `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/* ------------------------------------------------------------------ *
 * Chart probes
 *
 * Code alone is not enough to identify an account: `2120` is deferred
 * revenue in one scenario and missing from the other two, so a probe keyed
 * on the code alone would read it as an accruals account exactly where it
 * is not one. An event may only be generated when the account both exists
 * and means what the event assumes.
 * ------------------------------------------------------------------ */

interface GenCtx {
  accounts: AccountDef[];
  fiscalYearEnd: string;
  difficulty: PracticeDifficulty;
}

const byCode = (accounts: AccountDef[], code: string) => accounts.find(a => a.code === code);

function findNamed(accounts: AccountDef[], pattern: RegExp, category?: AccountDef['category']) {
  return accounts.find(a => (!category || a.category === category) && pattern.test(a.name));
}

/**
 * An expense the generic accrual and prepayment stories can use.
 *
 * Depreciation and impairment are excluded because they are the subject of
 * their own events; tax and finance costs because charging an accrual to
 * them would teach the wrong classification.
 */
function pickExpense(accounts: AccountDef[], rng: Rng): AccountDef | undefined {
  const excluded = new Set(['5400', '5600', '5700', '5800']);
  const opex = accounts.filter(
    a => a.category === 'Expense' && a.subtype === 'OPEX' && !excluded.has(a.code)
  );
  const pool = opex.length
    ? opex
    : accounts.filter(a => a.category === 'Expense' && !excluded.has(a.code));
  return pool.length ? pickOne(rng, pool) : undefined;
}

function nameOf(accounts: AccountDef[], code: string): string {
  return accounts.find(a => a.code === code)?.name ?? code;
}

function describe(accounts: AccountDef[], line: JournalLineInput): string {
  const side = line.debit > 0 ? 'Dr' : 'Cr';
  const amount = line.debit > 0 ? line.debit : line.credit;
  return `${side} ${nameOf(accounts, line.accountCode)} (${line.accountCode}) ${usd(amount)}`;
}

const clean = (lines: JournalLineInput[]): JournalLineInput[] =>
  lines.filter(l => (l.debit || 0) > 0 || (l.credit || 0) > 0);

const sideOf = (line: JournalLineInput): 'Dr' | 'Cr' | null =>
  (line.debit || 0) > 0 ? 'Dr' : (line.credit || 0) > 0 ? 'Cr' : null;

const amountOf = (line: JournalLineInput): number =>
  (line.debit || 0) > 0 ? line.debit : line.credit || 0;

/* ------------------------------------------------------------------ *
 * Event generators
 *
 * Each returns null when the active chart cannot support it, so the
 * problem generator skips it rather than emitting an entry that posts to
 * an account the company does not have.
 * ------------------------------------------------------------------ */

type EventGen = (rng: Rng, ctx: GenCtx) => PracticeEvent | null;

/** IAS 1 cut-off: an expense incurred but not yet invoiced. */
const accrualEvent: EventGen = (rng, ctx) => {
  const accrual = findNamed(ctx.accounts, /accru/i, 'Liability');
  const expense = pickExpense(ctx.accounts, rng);
  if (!accrual || !expense) return null;

  const amount = money(rng, 600, 9000, 100);
  const day = randInt(rng, 1, 27);
  const month = pickOne(rng, MONTHS);
  const debit = { accountCode: expense.code, debit: amount, credit: 0 };
  const credit = { accountCode: accrual.code, debit: 0, credit: amount };

  return {
    id: 'accrual',
    title: 'Accrue an expense incurred but not invoiced',
    prompt: () =>
      `A ${expense.name.toLowerCase()} invoice for ${usd(amount)} covering work done up to ` +
      `${day} ${month} has still not been received at the year end. Nothing has been posted ` +
      `for it. Record the accrual.`,
    treatment: 'Accrue the cost in this year',
    document: () => ({
      ref: `SER-${String(day).padStart(2, '0')}${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}`,
      from: expense.name,
      narrative:
        `Work was carried out up to ${day} ${month}. The supplier has not sent an invoice and ` +
        `nothing has been posted for it in the books.`,
      details: [
        `Covering period: up to ${day} ${month}`,
        `Amount per the supplier's timesheet: ${usd(amount)}`
      ]
    }),
    standard: 'IAS 1 (accrual basis)',
    marks: 2,
    expected: () =>
      buildAccrualJournal({
        expenseAccount: expense.code,
        accrualAccount: accrual.code,
        amount,
        date: ctx.fiscalYearEnd,
        reference: 'PRAC-ACCR',
        description: 'Accrued expense'
      }).lines,
    hints: c => [
      `The work has been done, so the cost belongs in this year even though no invoice has ` +
        `arrived. Ask which side increases an expense, and which side records an obligation ` +
        `still owed at the year end.`,
      `Debit ${nameOf(c.accounts, expense.code)} (${expense.code}); credit ` +
        `${nameOf(c.accounts, accrual.code)} (${accrual.code}).`,
      `${describe(c.accounts, debit)}; ${describe(c.accounts, credit)}.`
    ],
    rationale:
      `Accrual accounting charges the cost in the period the goods or services were consumed, ` +
      `not the period the invoice arrives (IAS 1 accrual basis). The credit sits in ` +
      `${nameOf(ctx.accounts, accrual.code)} because the amount is still owed at the year end.`
  };
};

/** IAS 1 cut-off in the other direction: a payment covering future periods. */
const prepaymentEvent: EventGen = (rng, ctx) => {
  const prepay = findNamed(ctx.accounts, /prepay|prepaid/i, 'Asset');
  const expense = pickExpense(ctx.accounts, rng);
  if (!prepay || !expense) return null;

  // A multiple of 360 divides exactly by 6, 9 and 12, so every monthly
  // release in the schedule is a whole dollar.
  const total = money(rng, 3600, 24000, 360);
  const months = pickOne(rng, [6, 9, 12]);
  const elapsed = randInt(rng, 1, months - 1);

  const [fy, fm] = ctx.fiscalYearEnd.split('-').map(Number);
  if (!Number.isFinite(fy) || !Number.isFinite(fm)) return null;

  // The cover starts so that exactly `elapsed` months fall in this year.
  const startMonth = shiftMonth(`${fy}-${String(fm).padStart(2, '0')}`, -(elapsed - 1));
  const schedule = buildPrepaymentSchedule({ amount: total, startMonth, months });
  const released = r2(schedule.slice(0, elapsed).reduce((s, r) => s + r.amount, 0));
  const remaining = r2(total - released);
  if (released <= 0 || remaining <= 0) return null;

  const startYear = Number(startMonth.split('-')[0]);
  const startMon = MONTHS[Number(startMonth.split('-')[1]) - 1];
  const debit = { accountCode: expense.code, debit: released, credit: 0 };
  const credit = { accountCode: prepay.code, debit: 0, credit: released };

  return {
    id: 'prepayment',
    title: 'Release the expired portion of a prepayment',
    prompt: () =>
      `On 1 ${startMon} ${startYear} the business paid ${usd(total)} for ${months} months of ` +
      `${expense.name.toLowerCase()} and debited the whole sum to ${prepay.name}. Exactly ` +
      `${elapsed} of those months fall in the year ended ${ctx.fiscalYearEnd}. Release the ` +
      `portion that has been used up.`,
    treatment: 'Release the part already used',
    document: () => ({
      ref: `PAY-${startYear}${startMonth.split('-')[1]}`,
      from: expense.name,
      narrative:
        `On 1 ${startMon} ${startYear} the business paid ${usd(total)} up front for ${months} ` +
        `months of ${expense.name.toLowerCase()}, a period that runs past the year end. The whole ` +
        `sum went into a single balance-sheet account when it was posted.`,
      details: [
        `Paid 1 ${startMon} ${startYear} for ${months} months`,
        `${elapsed} of those months fall in the year ended ${ctx.fiscalYearEnd}`,
        `Total paid: ${usd(total)}`
      ]
    }),
    standard: 'IAS 1 (accrual basis)',
    marks: 3,
    expected: () =>
      buildPrepaymentReleaseJournal({
        release: { period: startMonth, amount: released },
        assetAccount: prepay.code,
        expenseAccount: expense.code,
        date: ctx.fiscalYearEnd,
        reference: 'PRAC-PREPAY'
      }).lines,
    hints: c => [
      `Only the months actually used belong in this year's expense. The rest is still an asset ` +
        `on the balance sheet at the year end.`,
      `Debit ${nameOf(c.accounts, expense.code)} (${expense.code}) for the expired part; ` +
        `credit ${nameOf(c.accounts, prepay.code)} (${prepay.code}) to remove it.`,
      `${usd(total)} x ${elapsed}/${months} = ${usd(released)} expired, ${usd(remaining)} still ` +
        `prepaid. ${describe(c.accounts, debit)}; ${describe(c.accounts, credit)}.`
    ],
    rationale:
      `Prepayments are assets: they are released to expense as the benefit is consumed ` +
      `(IAS 1 accrual basis). ${usd(total)} x ${elapsed}/${months} = ${usd(released)} charged ` +
      `to ${expense.name}, leaving ${usd(remaining)} as a current asset.`
  };
};

/** IFRS 9 expected credit losses on trade receivables. */
const allowanceEvent: EventGen = (rng, ctx) => {
  const receivables = byCode(ctx.accounts, '1210');
  const allowance = byCode(ctx.accounts, '1290');
  const expense = byCode(ctx.accounts, '5800');
  if (!receivables || !allowance || !expense) return null;

  const useAging = ctx.difficulty !== 'FOUNDATION' && rng() < 0.5;
  const percent = pickOne(rng, [2, 3, 4, 5]);
  const midRate = pickOne(rng, [5, 10]);
  const badRate = pickOne(rng, [25, 50, 100]);

  /**
   * The ageing is stated as proportions of whatever the receivables hold,
   * so the analysis always ties back to the ledger it is drawn from.
   */
  const age = (balance: number) => {
    const notYetDue = r2(balance * 0.7);
    const late1 = r2(balance * 0.2);
    const late2 = r2(balance - notYetDue - late1);
    return [
      { label: 'Not yet due', amount: notYetDue, ratePercent: 0 },
      { label: '1-30 days past due', amount: late1, ratePercent: midRate },
      { label: 'Over 60 days past due', amount: late2, ratePercent: badRate }
    ];
  };

  const targetFor = (c: PracticeContext) => {
    const balance = c.ledger[receivables.code]?.balance ?? 0;
    return useAging
      ? computeReceivablesAllowance({ method: 'AGING', receivableBalance: balance, buckets: age(balance) })
      : computeReceivablesAllowance({ method: 'PERCENT', receivableBalance: balance, percent });
  };

  return {
    id: 'allowance',
    title: 'Bring the loss allowance to its required balance',
    prompt: c => {
      const balance = c.ledger[receivables.code]?.balance ?? 0;
      const current = c.ledger[allowance.code]?.balance ?? 0;
      if (useAging) {
        return (
          `The trade receivables of ${usd(balance)} are analysed for expected credit losses as ` +
          `follows: 70% not yet due, no loss; 20% between 1 and 30 days past due, ` +
          `${midRate}% loss; the balance over 60 days past due, ${badRate}% loss. ` +
          `The ${allowance.name} account currently stands at ${usd(current)}. Bring it to the ` +
          `required figure and record the adjustment.`
        );
      }
      return (
        `The business estimates its expected credit losses on trade receivables at ${percent}% ` +
        `of the receivables balance, which currently stands at ${usd(balance)}. The ` +
        `${allowance.name} account currently stands at ${usd(current)}. Bring it to the ` +
        `required figure and record the adjustment.`
      );
    },
    treatment: 'Adjust the estimate to the required balance',
    document: c => {
      const balance = c.ledger[receivables.code]?.balance ?? 0;
      const current = c.ledger[allowance.code]?.balance ?? 0;
      return {
        ref: useAging ? 'AR-AGE-01' : 'AR-EST-01',
        from: 'Credit control',
        narrative: useAging
          ? `Trade receivables of ${usd(balance)} at the year end are analysed by age. The ` +
            `books already carry ${usd(current)} against receivables in a contra account.`
          : `Trade receivables of ${usd(balance)} stand at the year end. Management's estimate ` +
            `of amounts that will not be collected is ${percent}% of the balance. The books ` +
            `already carry ${usd(current)} against receivables in a contra account.`,
        details: useAging
          ? [
              'Not yet due: 70% — no loss expected',
              `1-30 days past due: 20% at ${midRate}%`,
              `Over 60 days past due: the balance at ${badRate}%`,
              `Contra balance carried: ${usd(current)}`
            ]
          : [
              `Receivables balance: ${usd(balance)}`,
              `Estimated uncollectable: ${percent}%`,
              `Contra balance carried: ${usd(current)}`
            ]
      };
    },
    standard: 'IFRS 9 (expected credit losses)',
    marks: 3,
    expected: c => {
      const current = c.ledger[allowance.code]?.balance ?? 0;
      const draft = buildAllowanceJournal({
        targetAllowance: targetFor(c).allowance,
        currentBalance: current,
        expenseAccount: expense.code,
        date: ctx.fiscalYearEnd,
        reference: 'PRAC-ECL',
        description: 'Expected credit loss allowance'
      });
      return draft ? draft.lines : [];
    },
    hints: c => {
      const current = c.ledger[allowance.code]?.balance ?? 0;
      const target = targetFor(c).allowance;
      const movement = r2(target - current);
      return [
        `This is a balance-sheet estimate, not a cash movement: work out where the allowance ` +
          `should stand, then post only the movement needed to get there.`,
        `Debit ${nameOf(c.accounts, expense.code)} (${expense.code}); credit ` +
          `${nameOf(c.accounts, allowance.code)} (${allowance.code}).`,
        movement >= 0
          ? `Required allowance ${usd(target)} less the ${usd(current)} already carried leaves ` +
            `${usd(movement)} to raise. ` +
            `${describe(c.accounts, { accountCode: expense.code, debit: movement, credit: 0 })}; ` +
            `${describe(c.accounts, { accountCode: allowance.code, debit: 0, credit: movement })}.`
          : `Required allowance ${usd(target)} is ${usd(-movement)} below the ${usd(current)} ` +
            `already carried, so the excess is released back. ` +
            `${describe(c.accounts, { accountCode: allowance.code, debit: -movement, credit: 0 })}; ` +
            `${describe(c.accounts, { accountCode: expense.code, debit: 0, credit: -movement })}.`
      ];
    },
    rationale:
      `IFRS 9 measures the allowance as the expected credit loss on the receivable portfolio, ` +
      `so only the movement from the balance already carried is posted. A charge increases ` +
      `${expense.name}; a release reduces it.`
  };
};

/** IAS 2 — write inventory down to net realisable value, item by item. */
const inventoryEvent: EventGen = (rng, ctx) => {
  const inventory = byCode(ctx.accounts, '1220');
  const expense = byCode(ctx.accounts, '5800');
  if (!inventory || !expense) return null;

  const names = ['Blue widget', 'Green widget', 'Brass fitting', 'Steel casing', 'Cotton roll', 'Ceramic tile'];
  const items: Array<{ code: string; name: string; cost: number; nrv: number }> = [];
  const count = randInt(rng, 3, 4);
  for (let i = 0; i < count; i++) {
    const cost = money(rng, 1500, 14000, 100);
    // The first two lines are always impaired so the item-by-item rule
    // cannot be satisfied by comparing totals instead.
    const impaired = i < 2 || rng() < 0.4;
    const nrv = impaired ? r2(cost * (0.6 + rng() * 0.3)) : r2(cost * (1.05 + rng() * 0.25));
    items.push({
      code: `SKU-${100 + i}`,
      name: names[(i + Math.floor(rng() * names.length)) % names.length],
      cost,
      nrv: r2(Math.max(0, nrv))
    });
  }

  const result = computeInventoryWriteDown(items);
  const draft = buildWriteDownJournal(result, {
    inventoryAccount: inventory.code,
    expenseAccount: expense.code,
    date: ctx.fiscalYearEnd,
    reference: 'PRAC-NRV',
    description: 'Inventory write-down to NRV'
  });
  if (!draft || !result.isImpaired) return null;

  const rows = items.map(i => `- ${i.name} (${i.code}): cost ${usd(i.cost)}, NRV ${usd(i.nrv)}`).join('\n');

  return {
    id: 'nrv',
    title: 'Write inventory down to net realisable value',
    prompt: () => `At the year end the inventory held in stock is:\n\n${rows}\n\nRecord the write-down required by IAS 2.`,
    treatment: 'Bring stock down to what it realises',
    document: () => ({
      ref: 'STK-COUNT-01',
      from: 'Warehouse',
      narrative:
        `The year end stock count lists every line at what it cost and at what it can be sold ` +
        `for once the cost of finishing and selling it has come off.`,
      details: items.map(
        i =>
          `${i.name} (${i.code}) — cost ${usd(i.cost)}, ` +
          `selling price less costs to sell ${usd(i.nrv)}`
      )
    }),
    standard: 'IAS 2.28-34',
    marks: 4,
    expected: () => draft.lines,
    hints: c => [
      `Write each line down on its own. A shortfall on one item may not be offset by an item ` +
        `carrying an unrealised gain, so compare cost with NRV line by line and add up only the ` +
        `shortfalls.`,
      `Debit ${nameOf(c.accounts, expense.code)} (${expense.code}); credit ` +
        `${nameOf(c.accounts, inventory.code)} (${inventory.code}).`,
      `Shortfalls: ` +
        result.lines.filter(l => l.shortfall > 0).map(l => `${l.name} ${usd(l.shortfall)}`).join(', ') +
        `. Total ${usd(result.writeDown)}. ` +
        `${describe(c.accounts, { accountCode: expense.code, debit: result.writeDown, credit: 0 })}; ` +
        `${describe(c.accounts, { accountCode: inventory.code, debit: 0, credit: result.writeDown })}.`
    ],
    rationale:
      `IAS 2.29 requires the write-down to be assessed for each item of inventory, because a ` +
      `loss on one item may not be offset by a gain on another. The total charge is ` +
      `${usd(result.writeDown)}, taken to ${expense.name} with the carrying amount of ` +
      `${inventory.name} reduced to match.`
  };
};

/** IAS 37 — recognise a provision at the present value of the outflow. */
const provisionEvent: EventGen = (rng, ctx) => {
  const provision = byCode(ctx.accounts, '2200');
  const expense = byCode(ctx.accounts, '5000');
  if (!provision || !expense) return null;

  const expectedOutflow = money(rng, 20000, 90000, 5000);
  const rate = pickOne(rng, [5, 6, 8, 10]);
  const years = pickOne(rng, [2, 3, 4]);
  const schedule = computeProvisionSchedule({
    estimatedAmount: expectedOutflow,
    discountRatePercent: rate,
    years
  });

  return {
    id: 'provision',
    title: 'Recognise a provision at present value',
    prompt: () =>
      `At the year end the business must recognise a provision for warranty claims it expects ` +
      `to settle in ${years} years' time. The estimated cash settlement is ` +
      `${usd(expectedOutflow)}, discounted at ${rate}% a year. Record the provision on ` +
      `initial recognition.`,
    treatment: 'Measure the obligation at its discounted cost',
    document: () => ({
      ref: 'WARRANTY-01',
      from: 'After-sales',
      narrative:
        `At the year end the business expects to settle warranty claims of ` +
        `${usd(expectedOutflow)} in ${years} years' time. Company policy discounts obligations ` +
        `settled that far out at ${rate}% a year.`,
      details: [
        `Estimated cash settlement: ${usd(expectedOutflow)}`,
        `Expected to be settled in ${years} years`,
        `Discount rate applied by policy: ${rate}% a year`
      ]
    }),
    standard: 'IAS 37.14 and IAS 37.45',
    marks: 4,
    expected: () => [
      { accountCode: expense.code, debit: schedule.presentValue, credit: 0 },
      { accountCode: provision.code, debit: 0, credit: schedule.presentValue }
    ],
    hints: c => [
      `A provision is recognised at the present value of the expenditure expected to be ` +
        `required to settle it, not at the undiscounted cash figure. Discounting reduces the ` +
        `amount recognised today.`,
      `Debit ${nameOf(c.accounts, expense.code)} (${expense.code}); credit ` +
        `${nameOf(c.accounts, provision.code)} (${provision.code}).`,
      `${usd(expectedOutflow)} / (1 + ${rate}%)^${years} = ${usd(schedule.presentValue)}. ` +
        `${describe(c.accounts, { accountCode: expense.code, debit: schedule.presentValue, credit: 0 })}; ` +
        `${describe(c.accounts, { accountCode: provision.code, debit: 0, credit: schedule.presentValue })}.`
    ],
    rationale:
      `IAS 37.45 measures a provision at the present value of the expenditure expected to be ` +
      `required to settle it, so ${usd(expectedOutflow)} due in ${years} years is recognised at ` +
      `${usd(schedule.presentValue)}. The ${usd(schedule.totalInterest)} of discount unwinds ` +
      `over the life of the provision as a finance cost (IAS 37.59).`
  };
};

/** IAS 16.68 — derecognise a disposed asset and take the difference to P/L. */
const disposalEvent: EventGen = (rng, ctx) => {
  const cost = byCode(ctx.accounts, '1100');
  const accum = byCode(ctx.accounts, '1110');
  const cash = byCode(ctx.accounts, '1200');
  const gainLoss = byCode(ctx.accounts, '4900');
  if (!cost || !accum || !cash || !gainLoss) return null;

  const costAmount = money(rng, 12000, 90000, 1000);
  const depPercent = pickOne(rng, [20, 30, 40, 50, 60]);
  const accumulated = r2((costAmount * depPercent) / 100);
  const nbv = r2(costAmount - accumulated);
  // A proceeds figure struck as a clean fraction of NBV keeps the gain or
  // loss exact, so the hint and the model answer cannot disagree.
  const proceeds = r2(nbv * pickOne(rng, [0.6, 0.75, 1, 1.25, 1.5]));
  const assetName = cost.name.replace(/\s*-\s*Cost$/i, '').trim();

  const result = buildDisposalJournal({
    cost: costAmount,
    accumulatedDep: accumulated,
    proceeds,
    costAccount: cost.code,
    accumAccount: accum.code,
    gainLossAccount: gainLoss.code,
    cashAccount: cash.code
  });
  const isGain = result.gainOrLoss > 0;

  return {
    id: 'disposal',
    title: 'Record the disposal of a non-current asset',
    prompt: () =>
      `A ${assetName.toLowerCase()} with a cost of ${usd(costAmount)} and accumulated ` +
      `depreciation of ${usd(accumulated)} at the year end is sold for ${usd(proceeds)} cash. ` +
      `Record the disposal.`,
    treatment: 'Take the asset out and balance the difference',
    document: () => ({
      ref: 'FA-SALE-01',
      from: 'Asset register',
      narrative:
        `The ${assetName.toLowerCase()} was sold and the cash received has been banked. The ` +
        `register still carries it at cost, with the write-offs taken against it so far still ` +
        `standing alongside.`,
      details: [
        `Cost: ${usd(costAmount)}`,
        `Write-offs brought forward: ${usd(accumulated)}`,
        `Cash received: ${usd(proceeds)}`
      ]
    }),
    standard: 'IAS 16.68',
    marks: 5,
    expected: () => result.lines,
    hints: c => [
      `Three things happen at once: the asset leaves the books, its accumulated depreciation ` +
        `leaves with it, and the cash comes in. Whatever does not clear itself is the gain or ` +
        `loss, taken to profit or loss — never left sitting in the asset account.`,
      `Debit ${nameOf(c.accounts, cash.code)} (${cash.code}) for the proceeds and debit ` +
        `${nameOf(c.accounts, accum.code)} (${accum.code}) for the depreciation; credit ` +
        `${nameOf(c.accounts, cost.code)} (${cost.code}) for cost. The balance is the ` +
        `${isGain ? 'gain' : 'loss'} in ${nameOf(c.accounts, gainLoss.code)} (${gainLoss.code}).`,
      `Net book value ${usd(costAmount)} - ${usd(accumulated)} = ${usd(nbv)}; proceeds ` +
        `${usd(proceeds)} gives a ${isGain ? 'gain' : 'loss'} of ${usd(Math.abs(result.gainOrLoss))}. ` +
        result.lines.map(l => describe(c.accounts, l)).join('; ') + '.'
    ],
    rationale:
      `IAS 16.68 requires the difference between the proceeds and the carrying amount to be ` +
      `recognised in profit or loss. Net book value was ${usd(nbv)} and proceeds were ` +
      `${usd(proceeds)}, so the ${isGain ? 'gain' : 'loss'} of ` +
      `${usd(Math.abs(result.gainOrLoss))} goes to ${gainLoss.name}. The cost and accumulated ` +
      `depreciation are removed in full.`
  };
};

/** IAS 16 — charge depreciation for the period, including a part year. */
const depreciationEvent: EventGen = (rng, ctx) => {
  const cost = byCode(ctx.accounts, '1100');
  const accum = byCode(ctx.accounts, '1110');
  const depExpense = byCode(ctx.accounts, '5400');
  if (!cost || !accum || !depExpense) return null;

  const assetName = cost.name.replace(/\s*-\s*Cost$/i, '').trim();
  const reducing = ctx.difficulty !== 'FOUNDATION' && rng() < 0.5;

  if (reducing) {
    // The opening cost is derived from the accumulated depreciation the
    // chart already carries, so net book value is always positive.
    const rate = pickOne(rng, [20, 25, 30, 40]);
    const openingAccum = accum.openingCr;
    const costAmount = r2(openingAccum + money(rng, 24000, 96000, 1200));
    const nbv = r2(costAmount - openingAccum);
    const charge = r2((nbv * rate) / 100);
    if (charge <= 0 || charge > nbv) return null;

    return {
      id: 'depreciation-reducing',
      title: 'Charge depreciation on the reducing-balance basis',
      prompt: () =>
        `The ${assetName.toLowerCase()} has a cost of ${usd(costAmount)} and brought forward ` +
        `accumulated depreciation of ${usd(openingAccum)}. The business depreciates it at ` +
        `${rate}% a year on the reducing-balance basis. Charge depreciation for the year.`,
      treatment: 'Apply the rate to the amount still to be written off',
      document: () => ({
        ref: 'FA-DEP-01',
        from: 'Asset register',
        narrative:
          `The ${assetName.toLowerCase()} is carried at a cost of ${usd(costAmount)} with ` +
          `${usd(openingAccum)} already written off in earlier years. Policy applies ` +
          `${rate}% a year to whatever is still to be written off. Nothing has been charged ` +
          `for this year yet.`,
        details: [
          `Cost: ${usd(costAmount)}`,
          `Written off in earlier years: ${usd(openingAccum)}`,
          `Policy rate: ${rate}% a year on the balance still to be written off`
        ]
      }),
      standard: 'IAS 16.19(b)',
      marks: 4,
      expected: () => [
        { accountCode: depExpense.code, debit: charge, credit: 0 },
        { accountCode: accum.code, debit: 0, credit: charge }
      ],
      hints: c => [
        `Reducing balance applies the rate to the carrying amount still to be written off, not ` +
          `to cost. Take the rate to the net book value at the start of the year.`,
        `Debit ${nameOf(c.accounts, depExpense.code)} (${depExpense.code}); credit ` +
          `${nameOf(c.accounts, accum.code)} (${accum.code}).`,
        `Net book value ${usd(costAmount)} - ${usd(openingAccum)} = ${usd(nbv)}. ` +
          `${usd(nbv)} x ${rate}% = ${usd(charge)}. ` +
          `${describe(c.accounts, { accountCode: depExpense.code, debit: charge, credit: 0 })}; ` +
          `${describe(c.accounts, { accountCode: accum.code, debit: 0, credit: charge })}.`
      ],
      rationale:
        `IAS 16.19(b) allocates the depreciable amount over the useful life on a pattern that ` +
        `reflects the way the asset's future economic benefits are consumed. On the ` +
        `reducing-balance basis the charge is ${usd(nbv)} x ${rate}% = ${usd(charge)}.`
    };
  }

  // A multiple of 1200 divides exactly by every useful life offered, so the
  // annual charge and the part-year charge are both whole dollars.
  const costAmount = money(rng, 24000, 120000, 1200);
  const life = pickOne(rng, [3, 4, 5, 6, 8]);
  const residual = money(rng, 0, 3600, 1200);
  const months = pickOne(rng, [3, 4, 6, 8, 9]);
  const annual = r2((costAmount - residual) / life);
  const charge = r2(annual * (months / 12));
  if (charge <= 0) return null;

  const [fy, fm] = ctx.fiscalYearEnd.split('-').map(Number);
  if (!Number.isFinite(fy) || !Number.isFinite(fm)) return null;
  const acquired = shiftMonth(`${fy}-${String(fm).padStart(2, '0')}`, -(months - 1));
  const acquiredMon = MONTHS[Number(acquired.split('-')[1]) - 1];
  const acquiredYear = Number(acquired.split('-')[0]);

  return {
    id: 'depreciation-straight-line',
    title: 'Charge a part-year straight-line depreciation',
    prompt: () =>
      `The ${assetName.toLowerCase()} cost ${usd(costAmount)} and was bought new on ` +
      `1 ${acquiredMon} ${acquiredYear}. Its residual value is ${usd(residual)} and its useful ` +
      `life is ${life} years. Charge straight-line depreciation for the year ended ` +
      `${ctx.fiscalYearEnd}.`,
    treatment: 'Spread cost over the life, part year included',
    document: () => ({
      ref: 'FA-DEP-02',
      from: 'Asset register',
      narrative:
        `The ${assetName.toLowerCase()} was bought new on 1 ${acquiredMon} ${acquiredYear} at a ` +
        `cost of ${usd(costAmount)}. Policy spreads cost less a residual value of ` +
        `${usd(residual)} over a useful life of ${life} years. Nothing has been charged for ` +
        `this year yet.`,
      details: [
        `Bought: 1 ${acquiredMon} ${acquiredYear}`,
        `Cost: ${usd(costAmount)}`,
        `Residual value: ${usd(residual)}`,
        `Useful life: ${life} years`
      ]
    }),
    standard: 'IAS 16.19(a)',
    marks: 4,
    expected: () => [
      { accountCode: depExpense.code, debit: charge, credit: 0 },
      { accountCode: accum.code, debit: 0, credit: charge }
    ],
    hints: c => [
      `Straight line spreads the depreciable amount evenly across the useful life, but this ` +
        `asset was held for only part of the year, so charge just the months it was in use.`,
      `Debit ${nameOf(c.accounts, depExpense.code)} (${depExpense.code}); credit ` +
        `${nameOf(c.accounts, accum.code)} (${accum.code}).`,
      `Depreciable amount ${usd(costAmount)} - ${usd(residual)} = ${usd(costAmount - residual)}; ` +
        `annual charge ${usd(annual)}; for ${months}/12 of a year = ${usd(charge)}. ` +
        `${describe(c.accounts, { accountCode: depExpense.code, debit: charge, credit: 0 })}; ` +
        `${describe(c.accounts, { accountCode: accum.code, debit: 0, credit: charge })}.`
    ],
    rationale:
      `IAS 16.19(a) spreads the depreciable amount evenly over the useful life. ` +
      `(${usd(costAmount)} - ${usd(residual)}) / ${life} years = ${usd(annual)} a year, and the ` +
      `asset was held for ${months} of 12 months, so ${usd(charge)} is charged.`
  };
};

/** IFRS 15 — recognise revenue as a performance obligation is satisfied. */
const revenueEvent: EventGen = (rng, ctx) => {
  // Only a chart carrying a deferred or unearned income liability can
  // support this story. Matching on the name keeps *Accruals* (retail) and
  // the absent account (manufacturing) out, and picks up *Deferred
  // Subscription Revenue* (SaaS).
  const deferred = findNamed(ctx.accounts, /deferred|unearned/i, 'Liability');
  const revenue = byCode(ctx.accounts, '4000');
  if (!deferred || !revenue) return null;

  // A multiple of 3000 divides exactly by both 12 and 24 months.
  const total = money(rng, 12000, 60000, 3000);
  const monthsTotal = pickOne(rng, [12, 24]);
  const monthsEarned = randInt(rng, 1, monthsTotal - 1);
  const earned = r2((total * monthsEarned) / monthsTotal);
  const unearned = r2(total - earned);

  return {
    id: 'revenue',
    title: 'Recognise revenue earned from deferred income',
    prompt: () =>
      `A customer paid ${usd(total)} in advance for ${monthsTotal} months of service, and the ` +
      `full amount was credited to ${deferred.name}. At the year end ${monthsEarned} of those ` +
      `months have been provided. Recognise the revenue earned.`,
    treatment: 'Take up what has been delivered',
    document: () => ({
      ref: 'SUB-ADV-01',
      from: 'Subscriptions',
      narrative:
        `A customer paid ${usd(total)} in advance for ${monthsTotal} months of service and the ` +
        `full sum was credited to the subscription liability on the balance sheet. At the year ` +
        `end ${monthsEarned} of those months have been provided.`,
      details: [
        `Received in advance: ${usd(total)}`,
        `Contract term: ${monthsTotal} months`,
        `Months delivered by the year end: ${monthsEarned} of ${monthsTotal}`
      ]
    }),
    standard: 'IFRS 15 (performance obligations satisfied)',
    marks: 3,
    expected: () => [
      { accountCode: deferred.code, debit: earned, credit: 0 },
      { accountCode: revenue.code, debit: 0, credit: earned }
    ],
    hints: c => [
      `The cash arrived before the service was delivered, so it was a liability. As the service ` +
        `is provided the obligation is settled and the amount becomes revenue.`,
      `Debit ${nameOf(c.accounts, deferred.code)} (${deferred.code}); credit ` +
        `${nameOf(c.accounts, revenue.code)} (${revenue.code}).`,
      `${usd(total)} x ${monthsEarned}/${monthsTotal} = ${usd(earned)} earned, leaving ` +
        `${usd(unearned)} still to be delivered. ` +
        `${describe(c.accounts, { accountCode: deferred.code, debit: earned, credit: 0 })}; ` +
        `${describe(c.accounts, { accountCode: revenue.code, debit: 0, credit: earned })}.`
    ],
    rationale:
      `Revenue is recognised as the performance obligation is satisfied, not when the cash ` +
      `arrives. ${monthsEarned} of ${monthsTotal} months have been delivered, so ` +
      `${usd(earned)} moves out of ${deferred.name} into ${revenue.name}, leaving ` +
      `${usd(unearned)} as a liability.`
  };
};

/** Correct an amount that was posted to suspense instead of its proper account. */
const suspenseEvent: EventGen = (rng, ctx) => {
  const suspense = byCode(ctx.accounts, '1900');
  const expense = pickExpense(ctx.accounts, rng);
  if (!suspense || !expense) return null;

  const amount = money(rng, 500, 8000, 50);
  const item = pickOne(rng, ['repair invoice', 'delivery charge', 'professional fee', 'utility bill', 'stationery order']);

  return {
    id: 'suspense',
    title: 'Clear a balance parked in suspense',
    prompt: () =>
      `An ${item} for ${usd(amount)} was debited to the ${suspense.name} (${suspense.code}) ` +
      `instead of being debited to its proper account. The credit side of the original posting ` +
      `was correct, and the suspense account holds nothing else. Correct the error.`,
    treatment: 'Move the debit across to the right account',
    document: () => ({
      ref: 'JE-CORR-01',
      from: 'Journal vouchers',
      narrative:
        `A ${item} for ${usd(amount)} appears in the books with its debit side posted to ` +
        `account ${suspense.code}. The credit side of that posting was correct, and account ` +
        `${suspense.code} holds nothing else.`,
      details: [
        `Item: ${item} — ${usd(amount)}`,
        `Debit side posted to account ${suspense.code}`,
        `Credit side of the original posting: correct`,
        `Balance on account ${suspense.code}: ${usd(amount)}`
      ]
    }),
    standard: 'Ch.14 trial balance and errors',
    marks: 3,
    expected: () => [
      { accountCode: expense.code, debit: amount, credit: 0 },
      { accountCode: suspense.code, debit: 0, credit: amount }
    ],
    hints: c => [
      `The debit went to the wrong place, so the correction moves it across. Because the ` +
        `credit side was already right, the correction is a single movement between the two ` +
        `accounts — and the suspense balance must end at nil.`,
      `Debit ${nameOf(c.accounts, expense.code)} (${expense.code}); credit ` +
        `${nameOf(c.accounts, suspense.code)} (${suspense.code}).`,
      `${describe(c.accounts, { accountCode: expense.code, debit: amount, credit: 0 })}; ` +
        `${describe(c.accounts, { accountCode: suspense.code, debit: 0, credit: amount })}.`
    ],
    rationale:
      `A suspense account holds a difference until the error behind it is found. Here the ` +
      `debit was simply posted to the wrong account, so it is moved to ${expense.name}. ` +
      `Crediting ${suspense.name} clears it to nil, and the trial balance stays in agreement.`
  };
};

const ALL_GENERATORS: EventGen[] = [
  accrualEvent,
  prepaymentEvent,
  allowanceEvent,
  inventoryEvent,
  provisionEvent,
  disposalEvent,
  depreciationEvent,
  revenueEvent,
  suspenseEvent
];

const TOPIC_GENERATORS: Record<PracticeTopic, EventGen[]> = {
  ACCRUALS: [accrualEvent, prepaymentEvent],
  RECEIVABLES: [allowanceEvent],
  INVENTORY: [inventoryEvent],
  PROVISIONS: [provisionEvent],
  NON_CURRENT_ASSETS: [depreciationEvent, disposalEvent],
  REVENUE: [revenueEvent],
  ERRORS: [suspenseEvent],
  MIXED: ALL_GENERATORS
};

export const PRACTICE_TOPICS: Array<{ id: PracticeTopic; label: string; blurb: string }> = [
  { id: 'MIXED', label: 'Mixed exam question', blurb: 'Several standards in one narrative, as in the real Section B.' },
  { id: 'ACCRUALS', label: 'Accruals & prepayments', blurb: 'IAS 1 cut-off: charges incurred but not invoiced, and payments covering future periods.' },
  { id: 'RECEIVABLES', label: 'Receivables & ECL', blurb: 'IFRS 9 expected credit losses, by percentage or by ageing.' },
  { id: 'INVENTORY', label: 'Inventory at NRV', blurb: 'IAS 2 write-downs, struck item by item.' },
  { id: 'PROVISIONS', label: 'Provisions', blurb: 'IAS 37 recognition and present-value measurement.' },
  { id: 'NON_CURRENT_ASSETS', label: 'Non-current assets', blurb: 'IAS 16 depreciation, disposals and the gain or loss on disposal.' },
  { id: 'REVENUE', label: 'Revenue recognition', blurb: 'IFRS 15: cash received in advance, earned over time.' },
  { id: 'ERRORS', label: 'Errors & suspense', blurb: 'Trace a difference parked in suspense and clear it.' }
];

/** Topics the active chart can actually generate. */
export function availableTopics(accounts: AccountDef[]): PracticeTopic[] {
  if (!accounts.length) return [];
  const probe: GenCtx = { accounts, fiscalYearEnd: '2025-12-31', difficulty: 'APPLIED' };
  return PRACTICE_TOPICS.map(t => t.id).filter(topic =>
    TOPIC_GENERATORS[topic].some(gen => gen(mulberry32(7), probe) !== null)
  );
}

const MIXED_EVENT_COUNT: Record<PracticeDifficulty, number> = {
  FOUNDATION: 2,
  APPLIED: 3,
  EXAM: 4
};

/**
 * Build a problem for the given chart.
 *
 * Returns null only when the chart supports none of the requested events —
 * which no scenario chart reaches, since depreciation, receivables and
 * suspense are common to all three.
 */
export function generatePracticeProblem(options: GenerateOptions): PracticeProblem | null {
  const accounts = options.accounts;
  if (!accounts.length) return null;

  const topic = options.topic ?? 'MIXED';
  const difficulty = options.difficulty ?? 'APPLIED';
  const seed = options.seed ?? Math.floor(Math.random() * 2 ** 31);
  const fiscalYearEnd = options.fiscalYearEnd ?? '2025-12-31';
  const rng = mulberry32(seed);
  const ctx: GenCtx = { accounts, fiscalYearEnd, difficulty };

  const pool = TOPIC_GENERATORS[topic] ?? ALL_GENERATORS;
  const wanted = topic === 'MIXED' ? MIXED_EVENT_COUNT[difficulty] : pool.length;

  const events: PracticeEvent[] = [];
  for (const gen of shuffled(rng, pool)) {
    if (events.length >= wanted) break;
    const event = gen(rng, ctx);
    if (event && !events.some(e => e.id === event.id)) events.push(event);
  }
  if (!events.length) return null;

  // Lightest question first, so a problem reads in ascending difficulty.
  events.sort((a, b) => a.marks - b.marks);

  const topicDef = PRACTICE_TOPICS.find(t => t.id === topic);
  const company = options.company ?? 'the business';

  return {
    id: `prac-${seed.toString(36)}`,
    seed,
    topic,
    difficulty,
    title: topicDef?.label ?? 'Practice problem',
    company,
    fiscalYearEnd,
    preamble: [
      `You are the accountant for ${company}. The items below are all that has arisen for the ` +
        `year ended ${fiscalYearEnd}.`,
      `Prepare the journal entry each one requires. Check an entry before you post it: once it ` +
        `is on the ledger the statements below change with it.`
    ],
    events,
    totalMarks: events.reduce((s, e) => s + e.marks, 0)
  };
}

/* ------------------------------------------------------------------ *
 * Grading
 * ------------------------------------------------------------------ */

const EPS = 0.01;

/**
 * Compare one answer against the model answer.
 *
 * Lines are matched on account, side and amount together — posting the
 * right amount to the right account on the wrong side is a wrong answer,
 * not a near miss. Marks also require the entry to balance: an unbalanced
 * journal is wrong whatever else it gets right, so it scores nothing.
 */
export function gradeEvent(
  event: PracticeEvent,
  ctx: PracticeContext,
  studentLines: JournalLineInput[]
): EventGrade {
  const expected = clean(event.expected(ctx));
  const answer = clean(studentLines);
  const marksAvailable = event.marks;
  const feedback: string[] = [];

  const balance = validateJournalBalance(answer);
  const totalDr = r2(balance.totalDr);
  const totalCr = r2(balance.totalCr);

  if (expected.length === 0) {
    if (answer.length === 0) {
      return {
        status: 'NO_ENTRY_REQUIRED',
        matched: 0,
        expectedCount: 0,
        balanced: true,
        totalDr: 0,
        totalCr: 0,
        marksAwarded: marksAvailable,
        marksAvailable,
        feedback: ['Correct — the balance is already where it should be, so no journal is needed.']
      };
    }
    return {
      status: 'INCORRECT',
      matched: 0,
      expectedCount: 0,
      balanced: balance.valid,
      totalDr,
      totalCr,
      marksAwarded: 0,
      marksAvailable,
      feedback: [
        `No entry is required here: the balance is already correct. Posting one would move it ` +
          `away from where it belongs.`,
        ...(!balance.valid ? [`Your entry does not balance: debits ${usd(totalDr)}, credits ${usd(totalCr)}.`] : [])
      ]
    };
  }

  if (answer.length === 0) {
    return {
      status: 'UNANSWERED',
      matched: 0,
      expectedCount: expected.length,
      balanced: true,
      totalDr: 0,
      totalCr: 0,
      marksAwarded: 0,
      marksAvailable,
      feedback: ['Nothing entered yet.']
    };
  }

  const used = new Set<number>();
  let matched = 0;

  for (const exp of expected) {
    const expSide = sideOf(exp)!;
    const expAmount = amountOf(exp);
    const label = nameOf(ctx.accounts, exp.accountCode);

    const exact = answer.findIndex(
      (s, i) =>
        !used.has(i) &&
        s.accountCode === exp.accountCode &&
        sideOf(s) === expSide &&
        Math.abs(amountOf(s) - expAmount) <= EPS
    );
    if (exact >= 0) {
      used.add(exact);
      matched += 1;
      continue;
    }

    const sameAccount = answer.findIndex((s, i) => !used.has(i) && s.accountCode === exp.accountCode);
    if (sameAccount >= 0) {
      used.add(sameAccount);
      const theirs = answer[sameAccount];
      const theirSide = sideOf(theirs)!;
      const theirAmount = amountOf(theirs);
      feedback.push(
        theirSide === expSide
          ? `${label} (${exp.accountCode}): you posted ${usd(theirAmount)}, expected ${usd(expAmount)}.`
          : `${label} (${exp.accountCode}) should be ${expSide === 'Dr' ? 'debited' : 'credited'}, ` +
            `but you ${theirSide === 'Dr' ? 'debited' : 'credited'} it.`
      );
      continue;
    }

    feedback.push(`Missing: ${describe(ctx.accounts, exp)}.`);
  }

  answer.forEach((line, i) => {
    if (used.has(i)) return;
    feedback.push(
      `${nameOf(ctx.accounts, line.accountCode)} (${line.accountCode}) of ` +
        `${usd(amountOf(line))} does not belong in this entry.`
    );
  });

  if (!balance.valid) {
    feedback.unshift(`Your entry does not balance: debits ${usd(totalDr)}, credits ${usd(totalCr)}.`);
  }

  const fullyCorrect = matched === expected.length && answer.length === expected.length && balance.valid;

  // A line the model answer does not contain is a wrong line, so it dilutes
  // the score rather than being ignored: matched lines out of the larger of
  // what was asked for and what was written. An entry that leaves a line
  // out cannot score full marks either, for the same reason.
  const denominator = Math.max(expected.length, answer.length);
  const ratio = denominator > 0 ? matched / denominator : 0;
  const marksAwarded = fullyCorrect ? marksAvailable : balance.valid ? r2(marksAvailable * ratio) : 0;

  return {
    status: fullyCorrect ? 'CORRECT' : matched > 0 ? 'PARTIAL' : 'INCORRECT',
    matched,
    expectedCount: expected.length,
    balanced: balance.valid,
    totalDr,
    totalCr,
    marksAwarded,
    marksAvailable,
    feedback
  };
}

/**
 * Aggregate a problem's marks.
 *
 * `settled` freezes the grade of events that have already been posted. A
 * posting moves the ledger, and for a balance-sheet estimate that movement
 * empties the model answer — the allowance is now correct, so the required
 * journal is nil. Re-grading the student's answer against that ledger would
 * mark a correct, already-posted entry as wrong and drop their score. The
 * grade earned at the moment of posting is the grade that counts.
 */
export function gradeProblem(
  problem: PracticeProblem,
  ctx: PracticeContext,
  answers: Record<string, JournalLineInput[]>,
  settled: Record<string, EventGrade> = {}
): ProblemGrade {
  const results = problem.events.map(
    e => settled[e.id] ?? gradeEvent(e, ctx, answers[e.id] ?? [])
  );
  const score = r2(results.reduce((s, r) => s + r.marksAwarded, 0));
  const maxScore = r2(results.reduce((s, r) => s + r.marksAvailable, 0));
  return {
    results,
    score,
    maxScore,
    percent: maxScore > 0 ? r2((score / maxScore) * 100) : 0,
    correctCount: results.filter(r => r.status === 'CORRECT' || r.status === 'NO_ENTRY_REQUIRED').length
  };
}
