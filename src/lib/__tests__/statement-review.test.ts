import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CORRECT_RATIO_ANSWER,
  RATIO_OPTIONS,
  RISK_NOTE_MIN_LENGTH,
  resolveReview,
  statementsFingerprint,
  validateSignOff,
  type StatementReviewEvidence,
  type StoredStatementReview
} from '../statement-review';
import type { CashFlowStatement, FinancialStatements } from '../accounting-engine';

/**
 * The pack as a sign-off describes it: the figures that get fingerprinted.
 * Cast rather than fully built — these tests are about sign-off semantics,
 * not about how a statement is assembled.
 */
const pack = (overrides: Record<string, unknown> = {}): FinancialStatements =>
  ({
    totalAssets: 1000,
    totalEquityAndLiabilities: 1000,
    revenue: 500,
    netProfit: 120,
    currentAssets: [
      { code: '1210', name: 'Trade Receivables', amount: 200 },
      { code: '1220', name: 'Inventory', amount: 300 }
    ],
    ...overrides
  }) as unknown as FinancialStatements;

const cash = (overrides: Record<string, unknown> = {}): CashFlowStatement =>
  ({ netChange: 10, closingCash: 90, ...overrides }) as unknown as CashFlowStatement;

const evidence: StatementReviewEvidence = {
  checks: { equation: true, captions: true, completeness: true },
  ratioAnswer: CORRECT_RATIO_ANSWER,
  riskNote: 'Gross margin fell while revenue rose — worth explaining before the pack goes out.'
};

const signed = (patch: Partial<StoredStatementReview> = {}): StoredStatementReview => ({
  status: 'SIGNED_OFF',
  checks: evidence.checks,
  ratioAnswer: evidence.ratioAnswer,
  riskNote: evidence.riskNote,
  fingerprint: statementsFingerprint(pack(), cash()),
  signedOffAt: '2025-12-31T17:00:00.000Z',
  reviewer: 'Ada Student',
  ...patch
});

test('opening the statements records opened, not reviewed (MIS-02)', () => {
  const opened: StoredStatementReview = {
    status: 'VIEWED',
    checks: null,
    ratioAnswer: null,
    riskNote: null,
    fingerprint: null,
    signedOffAt: null,
    reviewer: null
  };

  // The tab was visited. That is the whole of it — no evidence, no
  // timestamp, and nothing the mission step could mistake for a review.
  assert.equal(resolveReview(opened, pack(), cash()).status, 'VIEWED');
  assert.notEqual(resolveReview(opened, pack(), cash()).status, 'SIGNED_OFF');
  assert.equal(resolveReview(null, pack(), cash()).status, 'NOT_STARTED');
});

test('a submitted sign-off carries its evidence, timestamp and reviewer (MIS-03)', () => {
  const resolved = resolveReview(signed(), pack(), cash());

  assert.equal(resolved.status, 'SIGNED_OFF');
  assert.equal(resolved.signedOffAt, '2025-12-31T17:00:00.000Z');
  assert.equal(resolved.reviewer, 'Ada Student');
  assert.deepEqual(resolved.checks, evidence.checks);
  assert.equal(resolved.ratioAnswer, CORRECT_RATIO_ANSWER);
  assert.equal(resolved.riskNote, evidence.riskNote);
});

test('posting after sign-off reopens the review rather than keeping a stale certificate', () => {
  const stored = signed();
  const moved = pack({ revenue: 600, netProfit: 200 });

  // The pack moved, so the sign-off no longer describes anything on screen.
  assert.equal(resolveReview(stored, moved, cash()).status, 'INVALIDATED');

  // The evidence survives the reopening: what they checked is still on
  // record, only the certification is withdrawn.
  const reopened = resolveReview(stored, moved, cash());
  assert.deepEqual(reopened.checks, evidence.checks);
  assert.equal(reopened.reviewer, 'Ada Student');

  // Nothing moved, nothing reopens.
  assert.equal(resolveReview(stored, pack(), cash()).status, 'SIGNED_OFF');
});

test('a sign-off needs all three confirmations, the tie-out answered and a real note', () => {
  assert.deepEqual(validateSignOff(evidence), []);

  const missingEquation = validateSignOff({
    ...evidence,
    checks: { ...evidence.checks, equation: false }
  });
  assert.ok(
    missingEquation.some(e => e.includes('balances')),
    'an unticked confirmation is named, not waved through'
  );

  assert.ok(
    validateSignOff({ ...evidence, ratioAnswer: 'cash-equals-profit' }).length > 0,
    'a wrong interpretation is not evidence of reading the statements'
  );

  assert.ok(
    validateSignOff({ ...evidence, riskNote: 'looks fine' }).some(e =>
      e.includes(String(RISK_NOTE_MIN_LENGTH))
    ),
    'a tick in a box is not a risk note'
  );

  assert.ok(
    validateSignOff({}).length >= 5,
    'an empty submission is refused on every count at once'
  );
});

test('the tie-out question offers the answer the statements actually show', () => {
  const ids = RATIO_OPTIONS.map(o => o.id);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate options');
  assert.ok(ids.includes(CORRECT_RATIO_ANSWER), 'the correct answer is on the paper');
});

test('the fingerprint ignores presentation order but not the figures', () => {
  const reordered = pack({
    currentAssets: [
      { code: '1220', name: 'Inventory', amount: 300 },
      { code: '1210', name: 'Trade Receivables', amount: 200 }
    ]
  });

  // Same line items, other way round — the pack on screen is the same pack.
  assert.equal(statementsFingerprint(reordered, cash()), statementsFingerprint(pack(), cash()));

  // A figure that moved is a different pack, however slightly.
  assert.notEqual(
    statementsFingerprint(pack({ revenue: 501 }), cash()),
    statementsFingerprint(pack(), cash())
  );

  // Floating-point dust below the cent is the same number, which is what
  // lets the server and the browser hash the same pack identically.
  assert.equal(
    statementsFingerprint(pack({ revenue: 500.00000001 }), cash()),
    statementsFingerprint(pack({ revenue: 500 }), cash())
  );

  // The cash flow is part of what was signed, not a bystander.
  assert.notEqual(
    statementsFingerprint(pack(), cash({ closingCash: 80 })),
    statementsFingerprint(pack(), cash())
  );
});
