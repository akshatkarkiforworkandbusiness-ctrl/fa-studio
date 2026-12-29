import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateBatch,
  externalReferences,
  postableDocuments,
  requiredDisposition,
  type BatchInput,
  type Disposition,
  type ReviewDocument
} from '../document-review';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';

/**
 * One batch, six documents: two clean, one from next period, one never
 * signed off, and two entries for the same purchase under different
 * invoice numbers. The shape every messy batch has.
 */
const documents: ReviewDocument[] = [
  { id: 'd0', position: 0, reference: 'INV-4401', counterparty: 'Harbourline', documentDate: '2025-12-03', stockCode: 'SKU-118', amount: 1200, accountCode: '5000', requiresApproval: false, approved: true },
  { id: 'd1', position: 1, reference: 'INV-4402', counterparty: 'Harbourline', documentDate: '2025-12-11', stockCode: 'SKU-204', amount: 640, accountCode: '5000', requiresApproval: false, approved: true },
  // Dated after the year end: next period's cost, not this one's.
  { id: 'd2', position: 2, reference: 'INV-4403', counterparty: 'Harbourline', documentDate: '2026-01-04', stockCode: 'SKU-118', amount: 880, accountCode: '5000', requiresApproval: false, approved: true },
  // Above the approval threshold and never signed off.
  { id: 'd3', position: 3, reference: 'INV-4404', counterparty: 'Harbourline', documentDate: '2025-12-18', stockCode: 'SKU-330', amount: 5400, accountCode: '5000', requiresApproval: true, approved: false },
  // The same purchase keyed twice: same code, same figure, same day.
  { id: 'd4', position: 4, reference: 'INV-4405', counterparty: 'Harbourline', documentDate: '2025-12-22', stockCode: 'SKU-900', amount: 2100, accountCode: '5000', requiresApproval: false, approved: true },
  { id: 'd5', position: 5, reference: 'INV-4406', counterparty: 'Harbourline', documentDate: '2025-12-22', stockCode: 'SKU-900', amount: 2100, accountCode: '5000', requiresApproval: false, approved: true }
];

const fiscalYearEnd = '2025-12-31';

/** The batch worked the way it should be. */
const correctChoices: Record<string, Disposition> = {
  d0: 'POST',
  d1: 'POST',
  d2: 'DEFER',
  d3: 'RETURN',
  d4: 'POST',
  d5: 'REJECT'
};

function run(choices: Record<string, Disposition | null>, recordedReferences: string[] = []): BatchInput {
  return { documents, choices, fiscalYearEnd, recordedReferences };
}

test('each document is judged from the facts on it', () => {
  const input = run({});
  const required = Object.fromEntries(
    documents.map(d => [d.id, requiredDisposition(d, input)])
  );
  assert.equal(required.d0, 'POST');
  assert.equal(required.d1, 'POST');
  assert.equal(required.d2, 'DEFER');
  assert.equal(required.d3, 'RETURN');
  assert.equal(required.d4, 'POST');
  assert.equal(required.d5, 'REJECT');
});

test('the year end decides the cut-off, not the month', () => {
  const input = run({});
  const onTheDay = { ...documents[2], documentDate: '2025-12-31', reference: 'X1' };
  const dayAfter = { ...documents[2], documentDate: '2026-01-01', reference: 'X2' };
  assert.equal(requiredDisposition(onTheDay, input), 'POST');
  assert.equal(requiredDisposition(dayAfter, input), 'DEFER');
});

test('an unsigned document needs approval whether or not it is also out of period', () => {
  const input = run({});
  const unsigned = { ...documents[0], requiresApproval: true, approved: false, reference: 'X3' };
  assert.equal(requiredDisposition(unsigned, input), 'RETURN');
  // Cut-off is checked first: deferring hands it to next period's process.
  const both = { ...unsigned, documentDate: '2026-01-09' };
  assert.equal(requiredDisposition(both, input), 'DEFER');
});

test('the first of a duplicated pair is kept and the second rejected', () => {
  const input = run({});
  assert.equal(requiredDisposition(documents[4], input), 'POST');
  assert.equal(requiredDisposition(documents[5], input), 'REJECT');
});

test('a repeat of something already in the ledger is a duplicate too', () => {
  const input = run({}, ['inv-4401']);
  assert.equal(requiredDisposition(documents[0], input), 'REJECT');
  // The rest of the batch is unaffected by it.
  assert.equal(requiredDisposition(documents[1], input), 'POST');
});

test('the same figure under a different code is not a duplicate', () => {
  const input = run({});
  const differentCode = { ...documents[5], stockCode: 'SKU-901', reference: 'X4' };
  assert.equal(requiredDisposition(differentCode, input), 'POST');
});

test('a correctly worked batch clears', () => {
  const r = evaluateBatch(run(correctChoices));
  assert.equal(r.pending, 0);
  assert.equal(r.wrong, 0);
  assert.equal(r.cleared, true);
  assert.equal(r.findings.length, 0);
  assert.equal(r.decided, 6);
});

test('the batch stays open while anything is undecided, however right the rest', () => {
  const { d5: _dropped, ...partial } = correctChoices;
  const r = evaluateBatch(run(partial));
  assert.equal(r.pending, 1);
  assert.equal(r.cleared, false);
  assert.match(r.findings[0], /1 document still to decide/);
});

test('findings name the error type but never the document', () => {
  // Post the document from next period instead of deferring it.
  const r = evaluateBatch(run({ ...correctChoices, d2: 'POST' }));
  assert.equal(r.cleared, false);
  assert.equal(r.wrong, 1);
  assert.equal(r.errors.CUT_OFF, 1);
  const text = r.findings.join(' ');
  assert.match(text, /dated after the year end/);
  // Neither the document, its reference, nor its date may appear — the
  // student has to find the date that slipped past them.
  for (const doc of documents) {
    assert.ok(!text.includes(doc.reference), doc.reference);
    assert.ok(!text.includes(doc.id), doc.id);
    assert.ok(!text.includes(doc.documentDate), doc.documentDate);
  }
});

test('several errors are reported by type in one finding', () => {
  const r = evaluateBatch(run({ ...correctChoices, d2: 'POST', d3: 'POST', d5: 'POST' }));
  assert.equal(r.wrong, 3);
  assert.equal(r.errors.CUT_OFF, 1);
  assert.equal(r.errors.APPROVAL, 1);
  assert.equal(r.errors.DUPLICATE, 1);
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /3 documents need reconsidering/);
  assert.match(r.findings[0], /1 dated after the year end/);
  assert.match(r.findings[0], /1 raised without the approval/);
  assert.match(r.findings[0], /1 a duplicate/);
});

test('a wrong batch posts nothing at all', () => {
  const wrong = evaluateBatch(run({ ...correctChoices, d2: 'POST' }));
  assert.equal(postableDocuments(wrong).length, 0);

  const undecided = evaluateBatch(run({ ...correctChoices, d0: null }));
  assert.equal(postableDocuments(undecided).length, 0);
});

test('a cleared batch posts only the documents marked for posting', () => {
  const r = evaluateBatch(run(correctChoices));
  const postable = postableDocuments(r);
  assert.deepEqual(
    postable.map(d => d.reference),
    ['INV-4401', 'INV-4402', 'INV-4405']
  );
  // Deferred, returned and rejected documents never reach the ledger.
  assert.ok(!postable.some(d => ['INV-4403', 'INV-4404', 'INV-4406'].includes(d.reference)));
});

/**
 * Every batch that ships has to be solvable, and its traps have to be
 * traps: a batch whose problems cannot be found would strand a student
 * who worked it correctly, and one that clears by accident would let a
 * student through who read nothing.
 */
test('each seeded batch is solvable and carries exactly one of each problem', () => {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const docs: ReviewDocument[] = scenario.reviewDocuments.map((d, i) => ({
      id: `d${i}`,
      position: i,
      reference: d.reference,
      counterparty: d.counterparty,
      documentDate: d.documentDate,
      stockCode: d.stockCode,
      amount: d.amount,
      accountCode: d.accountCode,
      requiresApproval: d.requiresApproval ?? false,
      approved: d.approved ?? true
    }));

    const input: BatchInput = {
      documents: docs,
      choices: {},
      fiscalYearEnd: scenario.fiscalYearEnd,
      recordedReferences: []
    };

    const required = docs.map(d => requiredDisposition(d, input));
    const counts = required.reduce<Record<string, number>>((acc, r) => {
      acc[r] = (acc[r] ?? 0) + 1;
      return acc;
    }, {});

    assert.equal(docs.length, 6, `${scenario.slug} batch size`);
    assert.equal(counts.POST, 3, `${scenario.slug} clean documents`);
    assert.equal(counts.DEFER, 1, `${scenario.slug} cut-off`);
    assert.equal(counts.RETURN, 1, `${scenario.slug} approval`);
    assert.equal(counts.REJECT, 1, `${scenario.slug} duplicate`);

    // Worked correctly, the batch clears and posts the three real ones.
    const choices: Record<string, Disposition> = {};
    docs.forEach((d, i) => (choices[d.id] = required[i]));
    const result = evaluateBatch({ ...input, choices });
    assert.equal(result.cleared, true, `${scenario.slug} should clear`);
    assert.equal(result.findings.length, 0, `${scenario.slug} should be silent when right`);
    assert.equal(postableDocuments(result).length, 3, `${scenario.slug} posts three`);
  }
});

/**
 * A posted document carries its own reference into the ledger as its own
 * record. Counting that as a repeat would make every document a duplicate
 * of itself the moment it posts — the batch would report itself wrong
 * immediately after clearing, which is what happened before this rule
 * existed. Only bills that actually entered the ledger count.
 */
test('the bills a batch created do not count against it', () => {
  const ledger = ['SEEDED-1', 'HW-4401', 'HW-4402', 'HW-4405'];
  const batch = [
    { reference: 'HW-4401', journalRef: 'DOC-0001' },
    { reference: 'HW-4402', journalRef: 'DOC-0002' },
    { reference: 'HW-4405', journalRef: 'DOC-0005' },
    // Rejected as a repeat of an earlier bill: it created nothing, so its
    // reference must keep counting against it.
    { reference: 'HW-4406', journalRef: null }
  ];

  assert.deepEqual(externalReferences(ledger, batch), ['SEEDED-1']);
});

test('a cleared batch still evaluates correctly after its bills exist', () => {
  const choices = correctChoices;
  assert.equal(evaluateBatch(run(choices)).cleared, true);

  // The posted documents now have bills keyed with their own references.
  const postedRefs = ['INV-4401', 'INV-4402', 'INV-4405'];
  const batch = [
    { reference: 'INV-4401', journalRef: 'DOC-0001' },
    { reference: 'INV-4402', journalRef: 'DOC-0002' },
    { reference: 'INV-4405', journalRef: 'DOC-0005' }
  ];

  // Counting them: the batch reads its own posted documents as duplicates
  // of the bills processing them created, and doubts itself.
  const naive = evaluateBatch({ ...run(choices), recordedReferences: postedRefs });
  assert.equal(naive.cleared, false, 'the self-match is the bug this guards');
  assert.equal(naive.wrong, 3);

  // Excluding them: it still clears, with nothing to report.
  const after = evaluateBatch({
    ...run(choices),
    recordedReferences: externalReferences(postedRefs, batch)
  });
  assert.equal(after.cleared, true, 'the batch must not doubt itself after posting');
  assert.equal(after.wrong, 0);
  assert.equal(after.findings.length, 0);
});
