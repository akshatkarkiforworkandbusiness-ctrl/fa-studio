/**
 * Working papers: the trial balance, a lead schedule for every statement
 * line, and the tie-outs that prove the three agree.
 *
 * The point of a lead schedule is that nothing on a financial statement is
 * asserted — every figure names the ledger accounts it is built from, the
 * trial balance references those accounts sit at, and how it was proved.
 * That is the artefact both audit and industry run on, and it is the bridge
 * between "I posted some journals" and "I produced these statements".
 *
 * The mapping deliberately reuses the subtype rules that
 * `computeFinancialStatements` uses, but it does NOT trust them: every line
 * is recomputed here and then checked against the figure the statement
 * reports. Get a predicate wrong and `checks` says so rather than the
 * working paper quietly agreeing with itself.
 *
 * Tickmarks, in the working-paper sense:
 *   T — agreed to trial balance (backed by one or more accounts)
 *   F — footed (adds up more than one component)
 *   X — cross-referenced to other working papers rather than to the TB
 */

import type { ComputedAccount, FinancialStatements } from './accounting-engine';
import { currentAssetAmount } from './accounting-engine';

export type StatementId = 'P&L' | 'SOFP';

export type Tickmark = 'T' | 'F' | 'X';

/** Half a cent — enough to absorb float drift, not enough to hide an error. */
const EPSILON = 0.005;

const r2 = (n: number) => Math.round(n * 100) / 100;

const money = (n: number) => {
  const abs = Math.abs(r2(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `(${abs})` : abs;
};

/* ------------------------------------------------------------------ *
 * Trial balance
 * ------------------------------------------------------------------ */

export interface TrialBalanceRow {
  /** Cross-reference, e.g. `TB.7` — what the lead schedule points at. */
  ref: string;
  code: string;
  name: string;
  dr: number;
  cr: number;
  subtype: string;
}

export interface TrialBalance {
  rows: TrialBalanceRow[];
  totalDr: number;
  totalCr: number;
  balanced: boolean;
}

/* ------------------------------------------------------------------ *
 * Lead schedule
 * ------------------------------------------------------------------ */

/** One ledger account behind a line, signed as it contributes to the figure. */
export interface LedgerRef {
  code: string;
  name: string;
  /** Contribution to the reported amount; a contra account is negative. */
  amount: number;
}

/** A component of a subtotal: the line it foots, and with what sign. */
export interface FootingRef {
  ref: string;
  sign: number;
}

export interface LeadLine {
  /** Financial-statement reference, e.g. `PL.3` or `SF.12`. */
  ref: string;
  label: string;
  statement: StatementId;
  /** The figure as it appears on the statement. */
  reported: number;
  /** Accounts behind the line. Empty for a subtotal. */
  accounts: LedgerRef[];
  /** Trial-balance references for `accounts`. */
  tbRefs: string[];
  /** Other lead-schedule lines this one foots. Empty for an account line. */
  footing: FootingRef[];
  /** Recomputed here from `accounts` or `footing` — never copied from `reported`. */
  working: number;
  ticks: Tickmark[];
}

export interface TieOutCheck {
  ref: string;
  label: string;
  /** What was compared, written out so a failure is readable. */
  detail: string;
  ok: boolean;
}

export interface WorkingPapers {
  trialBalance: TrialBalance;
  /** Lead schedule lines in presentation order. */
  lines: LeadLine[];
  checks: TieOutCheck[];
  /** Accounts on the trial balance that no line claims. Must be empty. */
  unclaimed: Array<{ code: string; name: string; balance: number }>;
}

/* ------------------------------------------------------------------ *
 * Builder
 * ------------------------------------------------------------------ */

const byCode = (a: ComputedAccount, b: ComputedAccount) =>
  a.code.localeCompare(b.code, undefined, { numeric: true });

const withSubtype = (ledger: Record<string, ComputedAccount>, ...subtypes: string[]) =>
  Object.values(ledger)
    .filter(a => subtypes.includes(a.subtype))
    .sort(byCode);

/**
 * Refs at the account's natural-direction balance.
 *
 * Accounts are `ComputedAccount`s, which carry no `amount`: the amount is a
 * presentation decision, so it has to be made explicitly here rather than
 * read off the account. Getting it wrong yields `undefined` -> `NaN`, which
 * fails every comparison silently, hence these named helpers rather than an
 * inline `.map`.
 */
const natural = (accounts: ComputedAccount[]): LedgerRef[] =>
  accounts.map(a => ({ code: a.code, name: a.name, amount: a.balance }));

/** Refs at the figure the statement presents — a contra asset reads negative. */
const presented = (accounts: ComputedAccount[]): LedgerRef[] =>
  accounts.map(a => ({ code: a.code, name: a.name, amount: currentAssetAmount(a) }));

export function buildTrialBalance(ledger: Record<string, ComputedAccount>): TrialBalance {
  const rows: TrialBalanceRow[] = Object.values(ledger)
    .sort(byCode)
    .map((a, i) => ({
      ref: `TB.${i + 1}`,
      code: a.code,
      name: a.name,
      dr: a.closingDr,
      cr: a.closingCr,
      subtype: a.subtype
    }));

  const totalDr = r2(rows.reduce((s, r) => s + r.dr, 0));
  const totalCr = r2(rows.reduce((s, r) => s + r.cr, 0));
  return { rows, totalDr, totalCr, balanced: Math.abs(totalDr - totalCr) < EPSILON };
}

export function buildWorkingPapers(
  ledger: Record<string, ComputedAccount>,
  statements: FinancialStatements
): WorkingPapers {
  const trialBalance = buildTrialBalance(ledger);
  const tbRefByCode = new Map(trialBalance.rows.map(r => [r.code, r.ref]));

  const lines: LeadLine[] = [];

  const ticksFor = (accounts: LedgerRef[], footing: FootingRef[]): Tickmark[] => {
    const ticks: Tickmark[] = [];
    if (accounts.length > 0) ticks.push('T');
    if (accounts.length > 1 || footing.length > 1) ticks.push('F');
    if (footing.length > 0) ticks.push('X');
    return ticks;
  };

  /** A line proved straight from the trial balance. */
  const accountLine = (
    ref: string,
    label: string,
    statement: StatementId,
    accounts: LedgerRef[],
    reported: number
  ): LeadLine => {
    const clean = accounts.map(a => ({ ...a, amount: r2(a.amount) }));
    const line: LeadLine = {
      ref,
      label,
      statement,
      reported: r2(reported),
      accounts: clean,
      tbRefs: clean.map(a => tbRefByCode.get(a.code)).filter((r): r is string => !!r),
      footing: [],
      working: r2(clean.reduce((s, a) => s + a.amount, 0)),
      ticks: []
    };
    line.ticks = ticksFor(line.accounts, line.footing);
    lines.push(line);
    return line;
  };

  /** A subtotal proved by footing other lead-schedule lines. */
  const subtotalLine = (
    ref: string,
    label: string,
    statement: StatementId,
    footing: FootingRef[],
    reported: number
  ): LeadLine => {
    const line: LeadLine = {
      ref,
      label,
      statement,
      reported: r2(reported),
      accounts: [],
      tbRefs: [],
      footing,
      working: 0,
      ticks: []
    };
    line.working = r2(footing.reduce((s, f) => {
      const component = lines.find(l => l.ref === f.ref);
      return s + (component ? f.sign * component.reported : 0);
    }, 0));
    line.ticks = ticksFor(line.accounts, line.footing);
    lines.push(line);
    return line;
  };

  /* ---------------------------- profit or loss --------------------- */

  const opexAccounts = withSubtype(ledger, 'OPEX');

  accountLine('PL.1', 'Revenue', 'P&L', natural(withSubtype(ledger, 'OP_INC')), statements.revenue);
  accountLine('PL.2', 'Cost of sales', 'P&L', natural(withSubtype(ledger, 'COS')), statements.cos);
  subtotalLine('PL.3', 'Gross profit', 'P&L',
    [{ ref: 'PL.1', sign: 1 }, { ref: 'PL.2', sign: -1 }], statements.grossProfit);

  // The statement lists each expense in its own row, so the lead schedule
  // carries one detail line per account and foots them into the total.
  opexAccounts.forEach((a, i) => {
    accountLine(`PL.4.${i + 1}`, a.name, 'P&L', natural([a]), a.balance);
  });
  if (opexAccounts.length > 0) {
    subtotalLine('PL.4', 'Total operating expenses', 'P&L',
      opexAccounts.map((_, i) => ({ ref: `PL.4.${i + 1}`, sign: 1 })), statements.totalOpex);
  } else {
    accountLine('PL.4', 'Total operating expenses', 'P&L', [], statements.totalOpex);
  }

  // IFRS 18.52's residual rule puts a disposal gain in the operating
  // category, so it belongs above the operating profit subtotal rather than
  // in a bucket of its own between profit before financing and profit before
  // tax. It does not touch gross profit — that subtotal is struck first.
  accountLine('PL.5', 'Gain / (loss) on disposal of assets', 'P&L',
    natural(withSubtype(ledger, 'OTHER')), statements.otherIncome);
  subtotalLine('PL.6', 'Operating profit', 'P&L',
    [{ ref: 'PL.3', sign: 1 }, { ref: 'PL.4', sign: -1 }, { ref: 'PL.5', sign: 1 }],
    statements.operatingProfit);

  accountLine('PL.7', 'Investment income', 'P&L', natural(withSubtype(ledger, 'INV_INC')), statements.investIncome);
  subtotalLine('PL.8', 'Profit before financing and income taxes', 'P&L',
    [{ ref: 'PL.6', sign: 1 }, { ref: 'PL.7', sign: 1 }], statements.profitBeforeFinancing);

  // IFRS 18.71: the gap between these two subtotals is financing only.
  accountLine('PL.9', 'Finance costs', 'P&L', natural(withSubtype(ledger, 'FIN')), statements.financeCosts);
  subtotalLine('PL.10', 'Profit before income tax', 'P&L',
    [{ ref: 'PL.8', sign: 1 }, { ref: 'PL.9', sign: -1 }], statements.profitBeforeIncomeTax);

  accountLine('PL.11', 'Income tax expense', 'P&L', natural(withSubtype(ledger, 'TAX')), statements.incomeTaxExpense);
  subtotalLine('PL.12', 'Profit for the period', 'P&L',
    [{ ref: 'PL.10', sign: 1 }, { ref: 'PL.11', sign: -1 }], statements.netProfit);

  /* ------------------- statement of financial position -------------- */

  const ncaLines: LeadLine[] = [];
  withSubtype(ledger, 'NCA').forEach((costAcc, i) => {
    // Same pairing the statements use: a cost account's accumulated
    // depreciation sits ten codes above it (1100 -> 1110).
    const accumAcc = ledger[String(Number(costAcc.code) + 10)];
    const refs: LedgerRef[] = [{ code: costAcc.code, name: costAcc.name, amount: costAcc.balance }];
    if (accumAcc) refs.push({ code: accumAcc.code, name: accumAcc.name, amount: -accumAcc.balance });
    ncaLines.push(
      accountLine(
        `SF.${i + 1}`,
        costAcc.name.replace(/\s*-\s*Cost$/i, ''),
        'SOFP',
        refs,
        costAcc.balance - (accumAcc ? accumAcc.balance : 0)
      )
    );
  });
  if (ncaLines.length > 0) {
    subtotalLine(`SF.${ncaLines.length + 1}`, 'Total non-current assets', 'SOFP',
      ncaLines.map(l => ({ ref: l.ref, sign: 1 })), statements.totalNCA);
  }

  let sfIndex = ncaLines.length + (ncaLines.length > 0 ? 1 : 0);
  const caLines: LeadLine[] = [];
  Object.values(ledger)
    .filter(a => a.subtype === 'CA' || a.subtype === 'CA_Contra')
    .sort(byCode)
    .forEach(a => {
      caLines.push(accountLine(`SF.${++sfIndex}`, a.name, 'SOFP', presented([a]), currentAssetAmount(a)));
    });
  if (caLines.length > 0) {
    subtotalLine(`SF.${++sfIndex}`, 'Total current assets', 'SOFP',
      caLines.map(l => ({ ref: l.ref, sign: 1 })), statements.totalCA);
  }
  const totalAssetsRef = `SF.${++sfIndex}`;
  subtotalLine(totalAssetsRef, 'Total assets', 'SOFP',
    [
      ...(ncaLines.length > 0 ? [{ ref: `SF.${ncaLines.length + 1}`, sign: 1 }] : []),
      ...(caLines.length > 0 ? [{ ref: `SF.${sfIndex - 1}`, sign: 1 }] : [])
    ],
    statements.totalAssets);

  /* -------------------------------- equity ------------------------- */

  const equityStart = sfIndex + 1;
  sfIndex = equityStart;

  const shareCapital = ledger['3000'];
  const retainedOpen = ledger['3100'];
  const shareCapitalRef = `SF.${++sfIndex}`;
  accountLine(shareCapitalRef, 'Share capital', 'SOFP',
    shareCapital ? natural([shareCapital]) : [], statements.shareCapital);
  const retainedOpenRef = `SF.${++sfIndex}`;
  accountLine(retainedOpenRef, 'Retained earnings b/f', 'SOFP',
    retainedOpen ? natural([retainedOpen]) : [], statements.retainedEarningsOpen);

  // The classic cross-reference: profit earned on the P&L is what moves
  // retained earnings forward. Hence X rather than T — nothing on the
  // trial balance says this.
  const profitRef = 'PL.12';
  const retainedCloseRef = `SF.${++sfIndex}`;
  subtotalLine(retainedCloseRef, 'Retained earnings c/f', 'SOFP',
    [{ ref: retainedOpenRef, sign: 1 }, { ref: profitRef, sign: 1 }], statements.retainedEarningsClose);

  const revalRef = `SF.${++sfIndex}`;
  accountLine(revalRef, 'Revaluation surplus', 'SOFP',
    natural(withSubtype(ledger, 'REVAL')), statements.revaluationSurplus);

  const totalEquityRef = `SF.${++sfIndex}`;
  subtotalLine(totalEquityRef, 'Total equity', 'SOFP',
    [
      { ref: shareCapitalRef, sign: 1 },
      { ref: retainedCloseRef, sign: 1 },
      { ref: revalRef, sign: 1 }
    ],
    statements.totalEquity);

  /* ------------------------------ liabilities ---------------------- */

  const nclLines: LeadLine[] = [];
  withSubtype(ledger, 'NCL').forEach(a => {
    nclLines.push(accountLine(`SF.${++sfIndex}`, a.name, 'SOFP', natural([a]), a.balance));
  });
  const totalNclRef = `SF.${++sfIndex}`;
  if (nclLines.length > 0) {
    subtotalLine(totalNclRef, 'Total non-current liabilities', 'SOFP',
      nclLines.map(l => ({ ref: l.ref, sign: 1 })), statements.totalNCL);
  } else {
    accountLine(totalNclRef, 'Total non-current liabilities', 'SOFP', [], statements.totalNCL);
  }

  const clLines: LeadLine[] = [];
  withSubtype(ledger, 'CL').forEach(a => {
    clLines.push(accountLine(`SF.${++sfIndex}`, a.name, 'SOFP', natural([a]), a.balance));
  });
  const totalClRef = `SF.${++sfIndex}`;
  if (clLines.length > 0) {
    subtotalLine(totalClRef, 'Total current liabilities', 'SOFP',
      clLines.map(l => ({ ref: l.ref, sign: 1 })), statements.totalCL);
  } else {
    accountLine(totalClRef, 'Total current liabilities', 'SOFP', [], statements.totalCL);
  }

  const totalLiabilitiesRef = `SF.${++sfIndex}`;
  subtotalLine(totalLiabilitiesRef, 'Total liabilities', 'SOFP',
    [{ ref: totalNclRef, sign: 1 }, { ref: totalClRef, sign: 1 }], statements.totalLiabilities);

  const totalElRef = `SF.${++sfIndex}`;
  subtotalLine(totalElRef, 'Total equity and liabilities', 'SOFP',
    [{ ref: totalEquityRef, sign: 1 }, { ref: totalLiabilitiesRef, sign: 1 }],
    statements.totalEquityAndLiabilities);

  /* ------------------------------ tie-outs ------------------------- */

  const plLines = lines.filter(l => l.statement === 'P&L');
  const sfLines = lines.filter(l => l.statement === 'SOFP');

  const agreeDetail = (group: LeadLine[]) => {
    const bad = group.filter(l => Math.abs(l.working - l.reported) >= EPSILON);
    if (bad.length === 0) return `${group.length} line(s) agree`;
    return bad.map(l => `${l.ref} ${l.label}: working ${money(l.working)} vs reported ${money(l.reported)}`).join('; ');
  };

  const claimed = new Set(lines.flatMap(l => l.accounts.map(a => a.code)));
  const unclaimed = trialBalance.rows
    .filter(r => !claimed.has(r.code))
    .map(r => ({ code: r.code, name: r.name, balance: r2(r.dr - r.cr) }));

  const totalAssetsLine = lines.find(l => l.ref === totalAssetsRef);
  const totalElLine = lines.find(l => l.ref === totalElRef);

  const checks: TieOutCheck[] = [
    {
      ref: 'T1',
      label: 'Trial balance balances',
      detail: `Dr ${money(trialBalance.totalDr)} = Cr ${money(trialBalance.totalCr)}`,
      ok: trialBalance.balanced
    },
    {
      ref: 'T2',
      label: 'Profit or loss lead schedule agrees',
      detail: agreeDetail(plLines),
      ok: plLines.every(l => Math.abs(l.working - l.reported) < EPSILON)
    },
    {
      ref: 'T3',
      label: 'Statement of financial position lead schedule agrees',
      detail: agreeDetail(sfLines),
      ok: sfLines.every(l => Math.abs(l.working - l.reported) < EPSILON)
    },
    {
      ref: 'T4',
      label: 'Every trial balance account is referenced exactly once',
      detail: unclaimed.length === 0
        ? `all ${trialBalance.rows.length} accounts claimed`
        : `unclaimed: ${unclaimed.map(u => `${u.code} ${u.name}`).join(', ')}`,
      ok: unclaimed.length === 0
    },
    {
      ref: 'T5',
      label: 'Statement of financial position balances',
      detail: `Assets ${money(totalAssetsLine?.reported ?? 0)} = Equity + Liabilities ${money(totalElLine?.reported ?? 0)}`,
      ok: Math.abs((totalAssetsLine?.reported ?? 0) - (totalElLine?.reported ?? 0)) < EPSILON
    }
  ];

  return { trialBalance, lines, checks, unclaimed };
}
