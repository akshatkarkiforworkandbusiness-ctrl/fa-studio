import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeReconciliation,
  itemEffect,
  appearsOn,
  locateCandidate,
  buildFromSeed,
  withReconciliation,
  type ReconcilingCandidate,
  type LedgerLine,
  type StatementLine,
  type ItemChoice
} from '../supplier-reconciliation';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';

/**
 * One supplier's month, in full.
 *
 * Their statement carries four lines and says we owe $10,050. Our day book
 * carries three and says $10,350. The $300 gap is made of three real items
 * and two that are not, which is the shape of every reconciliation ever set.
 */
const statementLines: StatementLine[] = [
  { id: 's1', date: '2025-12-02', reference: 'INV-100', debit: 10000, credit: 0 },
  { id: 's2', date: '2025-12-12', reference: 'INV-101', debit: 600, credit: 0 },
  { id: 's3', date: '2025-12-18', reference: 'CN-12', debit: 0, credit: 200 },
  { id: 's4', date: '2025-12-20', reference: 'CP-55', debit: 0, credit: 350 }
];

const ledgerLines: LedgerLine[] = [
  { id: 'l1', date: '2025-12-02', reference: 'INV-100', debit: 10000, credit: 0 },
  { id: 'l2', date: '2025-12-20', reference: 'PAY-9', debit: 0, credit: 350 },
  { id: 'l3', date: '2025-12-05', reference: 'INV-200', debit: 700, credit: 0 }
];

const candidates: ReconcilingCandidate[] = [
  { id: 'c1', date: '2025-12-12', reference: 'INV-101', description: 'Invoice INV-101 dated 12 Dec', amount: 600 },
  { id: 'c2', date: '2025-12-18', reference: 'CN-12', description: 'Credit note CN-12 dated 18 Dec', amount: 200 },
  { id: 'c3', date: '2025-12-20', reference: 'CP-55', description: 'Payment of $350 on 20 Dec not yet credited', amount: 350 },
  { id: 'c4', date: '2025-12-30', reference: 'INV-998', description: 'Invoice INV-998 dated 30 Dec', amount: 450 },
  { id: 'c5', date: '2025-12-05', reference: 'INV-200', description: 'Invoice INV-200 dated 05 Dec', amount: 700 }
];

/** The three genuine items, worked the way a student would work them. */
const correctChoices: Record<string, ItemChoice> = {
  c1: 'ADD', // on their statement, missing from ours
  c2: 'DEDUCT', // credit on their statement, missing from ours
  c3: 'IGNORE', // on both lists already — not a difference
  c4: 'IGNORE', // on neither list — belongs to next period
  c5: 'DEDUCT' // in our books, they have not raised it
};

function run(choices: Record<string, ItemChoice>) {
  return computeReconciliation({ statementLines, ledgerLines, candidates, choices });
}

test('the two balances are facts, taken from their own lines', () => {
  const r = run(correctChoices);
  // 10,000 + 600 − 200 − 350
  assert.equal(r.statementBalance, 10050);
  // 10,000 − 350 + 700
  assert.equal(r.ledgerBalance, 10350);
  // Theirs is $300 lower than ours.
  assert.equal(r.difference, -300);
});

test('a correctly worked reconciliation foots to the penny', () => {
  const r = run(correctChoices);
  assert.equal(r.adjustments, -300);
  assert.equal(r.adjustedLedger, 10050);
  assert.equal(r.residual, 0);
  assert.equal(r.reconciled, true);
  assert.equal(r.findings.length, 0);
  assert.equal(r.rows.length, 3);
  assert.equal(r.rejected, 2);
  assert.equal(r.pending, 0);
});

test('accepting an item that is already on both lists double-counts it', () => {
  const r = run({ ...correctChoices, c3: 'DEDUCT' });
  // The payment is agreed by both sides, so adjusting for it moves us away
  // from the statement rather than towards it.
  assert.equal(r.residual, 350);
  assert.equal(r.reconciled, false);
  assert.match(r.findings[0], /out by \$350\.00/);
});

test('accepting an item that is on neither list invents a difference', () => {
  const r = run({ ...correctChoices, c4: 'ADD' });
  assert.equal(r.residual, -450);
  assert.equal(r.reconciled, false);
});

test('a genuine item adjusted the wrong way leaves the gap open', () => {
  // The invoice is on their statement only, so it belongs in our balance.
  // Deducting it instead compounds the error.
  const r = run({ ...correctChoices, c1: 'DEDUCT' });
  assert.equal(r.residual, 1200);
  assert.equal(r.reconciled, false);
});

test('the finding names the gap but never the misjudged candidate', () => {
  const r = run({ ...correctChoices, c1: 'DEDUCT' });
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /\$1200\.00/);
  // Handing over which candidate is wrong would give away the answer the
  // student is meant to derive from the two printouts.
  for (const candidate of candidates) {
    assert.ok(!r.findings[0].includes(candidate.reference), candidate.reference);
    assert.ok(!r.findings[0].includes(candidate.description), candidate.description);
  }
});

test('unreviewed candidates block completion however well the rest is worked', () => {
  const { c5: _dropped, ...partial } = correctChoices;
  const r = run(partial);
  assert.equal(r.pending, 1);
  assert.equal(r.reconciled, false);
  assert.match(r.findings[0], /1 candidate still to review/);
  // The arithmetic can be right and it still is not a reconciliation: with
  // the $700 invoice unreviewed, our side sits $700 over their statement.
  assert.equal(r.residual, -700);
});

test('rejecting every candidate leaves the original difference unexplained', () => {
  const r = run({ c1: 'IGNORE', c2: 'IGNORE', c3: 'IGNORE', c4: 'IGNORE', c5: 'IGNORE' });
  assert.equal(r.pending, 0);
  assert.equal(r.rejected, 5);
  assert.equal(r.residual, -300);
  assert.equal(r.reconciled, false);
});

test('a candidate whose amount disagrees with the list cannot be absorbed', () => {
  // The classic fudge: adjusting by a figure that makes the total work.
  const forged: ReconcilingCandidate[] = candidates.map(c =>
    c.id === 'c1' ? { ...c, amount: 300 } : c
  );
  const r = computeReconciliation({ statementLines, ledgerLines, candidates: forged, choices: correctChoices });
  // The forged $300 lands where a real $600 was needed.
  assert.equal(r.residual, 300);
  assert.equal(r.reconciled, false);
});

test('effects are signed from the ledger’s point of view', () => {
  assert.equal(itemEffect('ADD', 600), 600);
  assert.equal(itemEffect('DEDUCT', 600), -600);
  assert.equal(itemEffect('ADD', 0), 0);
});

test('appearances are matched on reference alone, case-insensitively', () => {
  assert.equal(appearsOn(statementLines, 'inv-101'), true);
  assert.equal(appearsOn(statementLines, ' INV-101 '), true);
  assert.equal(appearsOn(statementLines, 'INV-998'), false);
  assert.equal(appearsOn(ledgerLines, 'PAY-9'), true);
});

test('a candidate is located against both lists, by reference or by amount and date', () => {
  const locate = (id: string) => {
    const c = candidates.find(x => x.id === id)!;
    return locateCandidate(c, { statementLines, ledgerLines });
  };
  assert.equal(locate('c1'), 'STATEMENT_ONLY');
  assert.equal(locate('c2'), 'STATEMENT_ONLY');
  assert.equal(locate('c4'), 'NEITHER');
  assert.equal(locate('c5'), 'LEDGER_ONLY');
  // CP-55 is the supplier's reference for the payment our day book calls
  // PAY-9: same date, same amount, different label — which is how supplier
  // payments actually arrive. Reference matching alone would call this a
  // difference when both sides have already agreed it.
  assert.equal(locate('c3'), 'BOTH');
});

test('a statement that does not balance against its own lines is still reported plainly', () => {
  // The statement is taken at face value: it is the supplier's claim, and
  // the reconciliation explains the gap rather than re-deriving it.
  const lopsided = computeReconciliation({
    statementLines: [{ id: 'x', date: '2025-12-31', reference: 'INV-1', debit: 500, credit: 0 }],
    ledgerLines: [],
    candidates: [],
    choices: {}
  });
  assert.equal(lopsided.statementBalance, 500);
  assert.equal(lopsided.ledgerBalance, 0);
  assert.equal(lopsided.difference, 500);
  assert.equal(lopsided.reconciled, false);
});

test('rounding to the penny rather than floating point decides whether it foots', () => {
  const thirds = computeReconciliation({
    statementLines: [{ id: 'a', date: '2025-12-31', reference: 'A', debit: 100.01, credit: 0 }],
    ledgerLines: [
      { id: 'b', date: '2025-12-31', reference: 'B', debit: 33.33, credit: 0 },
      { id: 'c', date: '2025-12-31', reference: 'C', debit: 33.33, credit: 0 },
      { id: 'd', date: '2025-12-31', reference: 'D', debit: 33.34, credit: 0 }
    ],
    candidates: [
      { id: 'e', date: '2025-12-31', reference: 'E', description: 'rounding', amount: 0.01 }
    ],
    choices: { e: 'ADD' }
  });
  assert.equal(thirds.ledgerBalance, 100);
  assert.equal(thirds.residual, 0);
  assert.equal(thirds.reconciled, true);
});

/**
 * Every scenario that ships has to be solvable, and its traps have to be
 * traps: a statement that foots for the wrong reasons is worse than none,
 * because a student who works it correctly would be told they were wrong.
 */
test('each seeded statement reconciles under the choices it was designed for', () => {
  // The seed offers five candidates in a fixed order: two genuine items on
  // the supplier's side, two that look like differences but are not, and
  // one that is ours alone.
  const design: ItemChoice[] = ['ADD', 'DEDUCT', 'IGNORE', 'IGNORE', 'DEDUCT'];

  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const seed = scenario.supplierStatement;
    const statementLines = seed.lines
      .filter(l => l.side === 'STATEMENT')
      .map((l, i) => ({ id: `s${i}`, ...l }));
    const ledgerLines = seed.lines
      .filter(l => l.side === 'LEDGER')
      .map((l, i) => ({ id: `l${i}`, ...l }));
    const candidates = seed.candidates.map((c, i) => ({ id: `c${i}`, ...c }));

    assert.equal(candidates.length, design.length, `${scenario.slug} candidate count`);

    const choices: Record<string, ItemChoice> = {};
    design.forEach((choice, i) => (choices[`c${i}`] = choice));

    const r = computeReconciliation({ statementLines, ledgerLines, candidates, choices });
    assert.equal(r.residual, 0, `${scenario.slug} should foot`);
    assert.equal(r.reconciled, true, `${scenario.slug} should be reconcilable`);
    assert.equal(r.pending, 0);
    assert.notEqual(r.difference, 0, `${scenario.slug} must start with a gap to explain`);

    // And the two traps must not be absorbable — accepting either one is
    // what the student is being asked to notice.
    for (const trapIndex of [2, 3]) {
      const trapChoices = { ...choices, [`c${trapIndex}`]: 'ADD' as ItemChoice };
      const withTrap = computeReconciliation({ statementLines, ledgerLines, candidates, choices: trapChoices });
      assert.notEqual(withTrap.residual, 0, `${scenario.slug} trap ${trapIndex} must not foot`);
    }
  }
});

/**
 * The signed-out workspace works the same statement off the template, so
 * the two paths have to produce one worksheet — otherwise a guest session
 * and a signed-in one would be marked against different arithmetic.
 */
test('the guest build from a seed reconciles exactly as the stored statement does', () => {
  const seed = MULTI_COMPANY_SCENARIOS[0].supplierStatement;

  const guest = withReconciliation({
    ...buildFromSeed(seed, 'guest-company'),
    candidates: buildFromSeed(seed, 'guest-company').candidates.map(c => ({ ...c, choice: null as ItemChoice | null }))
  });

  assert.equal(guest.statement.supplier, seed.supplier);
  assert.equal(guest.statementLines.length, 4);
  assert.equal(guest.ledgerLines.length, 3);
  assert.equal(guest.candidates.length, 5);
  assert.equal(guest.reconciliation.pending, 5);
  assert.equal(guest.reconciliation.statementBalance, 10050);
  assert.equal(guest.reconciliation.ledgerBalance, 10350);

  // The same choices a signed-in student would make, on the same numbers.
  const design: ItemChoice[] = ['ADD', 'DEDUCT', 'IGNORE', 'IGNORE', 'DEDUCT'];
  const worked = withReconciliation({
    ...guest,
    candidates: guest.candidates.map((c, i) => ({ ...c, choice: design[i] }))
  });

  assert.equal(worked.reconciliation.reconciled, true);
  assert.equal(worked.reconciliation.residual, 0);
  assert.equal(worked.reconciliation.adjustedLedger, 10050);
});

test('the three scenarios come from one seed shape', () => {
  assert.equal(MULTI_COMPANY_SCENARIOS.length, 3);
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const seed = scenario.supplierStatement;
    assert.ok(seed.supplier.length > 0, scenario.slug);
    assert.match(seed.reference, /^STM-\d{4}$/, scenario.slug);
    assert.equal(seed.lines.filter(l => l.side === 'STATEMENT').length >= 4, true, scenario.slug);
    assert.equal(seed.lines.filter(l => l.side === 'LEDGER').length >= 3, true, scenario.slug);
    for (const c of seed.candidates) {
      assert.ok(c.amount > 0, `${scenario.slug} ${c.reference}`);
      assert.ok(c.description.length > 10, `${scenario.slug} ${c.reference}`);
    }
  }
});
