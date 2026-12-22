/**
 * IAS 38 Intangible Assets — the recognition gate for internally generated
 * intangibles, and the amortisation of what gets through it.
 *
 * The gate is the heart of the standard. IAS 38.54 classifies internally
 * generated work by phase, research and development, and IAS 38.55 expenses
 * research as it is incurred: until the development phase begins, the entity
 * cannot yet show that an intangible asset exists which will generate
 * probable future economic benefits. Development may be capitalised — but
 * only once all six criteria in IAS 38.57 are met, and only from the date
 * they are met (IAS 38.56).
 *
 * The criteria are a conjunction, not a score. Five out of six is expensing,
 * not a near miss: IAS 38.57 says "all of the following".
 */

export const DEVELOPMENT_CRITERIA = [
  {
    id: 'technicalFeasibility',
    ref: 'IAS 38.57(a)',
    question: 'Is it technically feasible to complete the intangible asset so it will be available for use or sale?',
    hint: 'A working prototype or an architectural design that has been proven, not merely sketched.'
  },
  {
    id: 'intentionToComplete',
    ref: 'IAS 38.57(b)',
    question: 'Is there an intention to complete the asset and use or sell it?',
    hint: 'A funded plan with named owners, not a research exercise the entity may quietly abandon.'
  },
  {
    id: 'abilityToUseOrSell',
    ref: 'IAS 38.57(c)',
    question: 'Does the entity have the ability to use or sell the asset?',
    hint: 'The rights to the output: licences, patents filed, or a market that will take it.'
  },
  {
    id: 'futureBenefits',
    ref: 'IAS 38.57(d)',
    question: 'Can the entity show how the asset will generate future economic benefits?',
    hint: 'Evidence such as revenue projections, cost savings or a market study — not a hunch.'
  },
  {
    id: 'resourcesAvailable',
    ref: 'IAS 38.57(e)',
    question: 'Are adequate technical, financial and other resources available to complete the development and use or sell the asset?',
    hint: 'The budget and the team to finish it, evidenced rather than assumed.'
  },
  {
    id: 'reliableMeasurement',
    ref: 'IAS 38.57(f)',
    question: 'Can the expenditure attributable to the asset during development be measured reliably?',
    hint: 'Timesheets and cost capture that separate this project from BAU engineering.'
  }
] as const;

export type DevelopmentCriterionId = (typeof DEVELOPMENT_CRITERIA)[number]['id'];
export type DevelopmentAnswers = Record<DevelopmentCriterionId, boolean>;

export interface DevelopmentGateResult {
  criteria: typeof DEVELOPMENT_CRITERIA;
  metCount: number;
  total: number;
  /** True only when every criterion is met. There is no partial pass. */
  allMet: boolean;
  /** Exactly what blocks capitalisation, in the standard's own order. */
  unmet: Array<{ id: DevelopmentCriterionId; ref: string; question: string }>;
  decision: 'CAPITALISE' | 'EXPENSE';
  basis: string;
}

const GATE_PASSED_BASIS =
  'IAS 38.57 — every criterion is met, so development expenditure may be capitalised from this date.';
const GATE_FAILED_BASIS =
  'IAS 38.54 and 38.57 — development expenditure may be capitalised only while all six criteria are met. Research expenditure is expensed as incurred.';

/**
 * Apply the six-criteria gate. All six must be met; anything less expenses
 * the whole of the development spend for the period.
 */
export function evaluateDevelopmentGate(answers: DevelopmentAnswers): DevelopmentGateResult {
  const unmet: DevelopmentGateResult['unmet'] = [];
  let metCount = 0;

  for (const criterion of DEVELOPMENT_CRITERIA) {
    if (answers[criterion.id]) {
      metCount += 1;
    } else {
      unmet.push({
        id: criterion.id,
        ref: criterion.ref,
        question: criterion.question
      });
    }
  }

  const total = DEVELOPMENT_CRITERIA.length;
  const allMet = metCount === total;

  return {
    criteria: DEVELOPMENT_CRITERIA,
    metCount,
    total,
    allMet,
    unmet,
    decision: allMet ? 'CAPITALISE' : 'EXPENSE',
    basis: allMet ? GATE_PASSED_BASIS : GATE_FAILED_BASIS
  };
}

/** The phase of internally generated work (IAS 38.54). */
export type ExpenditurePhase = 'RESEARCH' | 'DEVELOPMENT';

export interface ExpenditureSplit {
  phase: ExpenditurePhase;
  total: number;
  /** Taken to profit or loss this period. */
  expensed: number;
  /** Added to the cost of the intangible asset. */
  capitalised: number;
  decision: DevelopmentGateResult['decision'] | 'EXPENSE';
  basis: string;
}

/**
 * Split a period's internally generated spend between the income statement
 * and the balance sheet.
 *
 * Research is always expensed — the gate does not apply to it. Development
 * is capitalised only if the gate passes; otherwise it is expensed in full,
 * which is the treatment IAS 38.57 requires when any criterion fails.
 */
export function splitResearchDevelopment(
  phase: ExpenditurePhase,
  total: number,
  gate?: DevelopmentGateResult
): ExpenditureSplit {
  if (!Number.isFinite(total) || total < 0) {
    throw new Error('Expenditure must be a non-negative amount.');
  }

  const amount = r2(total);

  if (phase === 'RESEARCH') {
    return {
      phase,
      total: amount,
      expensed: amount,
      capitalised: 0,
      decision: 'EXPENSE',
      basis: 'IAS 38.54 — research expenditure is expensed as incurred because no future economic benefit can yet be demonstrated.'
    };
  }

  if (!gate) {
    throw new Error('Development expenditure requires the IAS 38.57 gate to be evaluated first.');
  }

  return {
    phase,
    total: amount,
    expensed: gate.allMet ? 0 : amount,
    capitalised: gate.allMet ? amount : 0,
    decision: gate.decision,
    basis: gate.basis
  };
}

export interface AmortisationResult {
  cost: number;
  residualValue: number;
  usefulLifeYears: number;
  /** Depreciable amount spread evenly over the useful life (IAS 38.97). */
  annualCharge: number;
  accumulatedAmortisation: number;
  carryingAmount: number;
  /** Review prompt — IAS 38.104 requires the useful life to be reviewed each year. */
  usefulLifeReviewDue: boolean;
}

/**
 * Straight-line amortisation of a capitalised intangible.
 *
 * IAS 38.97 requires the depreciable amount to be allocated on a systematic
 * basis over the useful life, and IAS 38.104 requires that life — and the
 * residual value — to be reviewed at least at each financial year end.
 */
export function computeAmortisation(input: {
  cost: number;
  residualValue?: number;
  usefulLifeYears: number;
  /** Number of full years elapsed since the asset was available for use. */
  periodsElapsed: number;
  /** Set at a year end to flag the mandatory review. */
  reviewAtYearEnd?: boolean;
}): AmortisationResult {
  const cost = r2(input.cost);
  const residualValue = r2(input.residualValue ?? 0);
  const usefulLife = input.usefulLifeYears;
  const elapsed = Math.max(0, Math.floor(input.periodsElapsed));

  if (cost <= 0) throw new Error('An intangible must cost more than zero to amortise.');
  if (residualValue >= cost) {
    throw new Error('Residual value must be less than the cost of the intangible.');
  }
  if (!Number.isFinite(usefulLife) || usefulLife <= 0) {
    throw new Error('Useful life must be greater than zero years.');
  }

  const depreciableAmount = r2(cost - residualValue);
  const annualCharge = r2(depreciableAmount / usefulLife);

  // Amortisation stops once the asset is fully written down: charging past the
  // depreciable amount would turn a balance-sheet figure negative.
  const chargedYears = Math.min(elapsed, usefulLife);
  const accumulatedAmortisation = r2(
    Math.min(depreciableAmount, annualCharge * chargedYears)
  );
  const carryingAmount = r2(cost - accumulatedAmortisation);

  return {
    cost,
    residualValue,
    usefulLifeYears: usefulLife,
    annualCharge,
    accumulatedAmortisation,
    carryingAmount,
    usefulLifeReviewDue: input.reviewAtYearEnd === true
  };
}

export interface IntangibleJournal {
  reference: string;
  date: string;
  description: string;
  sourceType: string;
  lines: Array<{ accountCode: string; debit: number; credit: number }>;
}

/** Capitalise development spend the gate has admitted. */
export function buildDevelopmentCapitalisationJournal(input: {
  reference: string;
  date: string;
  split: ExpenditureSplit;
  assetAccount: string;
  cashOrPayableAccount: string;
}): IntangibleJournal | null {
  if (input.split.capitalised <= 0) return null;
  return {
    reference: input.reference,
    date: input.date,
    description: `IAS 38 development expenditure capitalised (${input.split.decision})`,
    sourceType: 'CAPITALISATION',
    lines: [
      { accountCode: input.assetAccount, debit: input.split.capitalised, credit: 0 },
      { accountCode: input.cashOrPayableAccount, debit: 0, credit: input.split.capitalised }
    ]
  };
}

/** Expense the spend the gate refused, or any research spend. */
export function buildDevelopmentExpenseJournal(input: {
  reference: string;
  date: string;
  split: ExpenditureSplit;
  expenseAccount: string;
  cashOrPayableAccount: string;
}): IntangibleJournal | null {
  if (input.split.expensed <= 0) return null;
  return {
    reference: input.reference,
    date: input.date,
    description: `IAS 38 expenditure expensed as incurred (${input.split.decision})`,
    sourceType: 'EXPENSE',
    lines: [
      { accountCode: input.expenseAccount, debit: input.split.expensed, credit: 0 },
      { accountCode: input.cashOrPayableAccount, debit: 0, credit: input.split.expensed }
    ]
  };
}

/** Amortise the intangible for the period (IAS 38.97). */
export function buildAmortisationJournal(input: {
  reference: string;
  date: string;
  result: AmortisationResult;
  amortisationExpenseAccount: string;
  accumulatedAmortisationAccount: string;
}): IntangibleJournal | null {
  const depreciable = r2(input.result.cost - input.result.residualValue);
  const remaining = r2(depreciable - input.result.accumulatedAmortisation);
  // An asset already written down to its depreciable amount has nothing left
  // to charge. Posting another period of amortisation would push the
  // accumulated balance past cost and the carrying amount below zero.
  const charge = Math.min(input.result.annualCharge, Math.max(0, remaining));
  if (charge <= 0) return null;

  return {
    reference: input.reference,
    date: input.date,
    description: `IAS 38 amortisation of capitalised development cost`,
    sourceType: 'DEPRECIATION',
    lines: [
      { accountCode: input.amortisationExpenseAccount, debit: charge, credit: 0 },
      { accountCode: input.accumulatedAmortisationAccount, debit: 0, credit: charge }
    ]
  };
}

// Local copy of the engine's rounding helper. period-end.ts already exports
// one, but importing it here would couple the intangibles module to the
// period-end close for the sake of a single line.
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
