import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INVENTORY_ACCOUNTS,
  buildIssueJournal,
  buildReceiptJournal,
  buildWriteDownJournal,
  computeBothMethods,
  computeStockCard,
  dateOrderRefusal,
  inventoryWriteDown
} from '../inventory-costing';
import type { StockJournalLine, StockMovement } from '../inventory-costing';
import { ACCT } from '../account-codes';
import { MULTI_COMPANY_SCENARIOS } from '../scenarios';
import { r2 } from '../period-end';

const rcv = (id: string, quantity: number, unitCost?: number, date = '2025-12-01'): StockMovement => ({
  id,
  date,
  type: 'RECEIPT',
  reference: id.toUpperCase(),
  quantity,
  unitCost
});

const iss = (id: string, quantity: number, date = '2025-12-10'): StockMovement => ({
  id,
  date,
  type: 'ISSUE',
  reference: id.toUpperCase(),
  quantity
});

/** An NRV write-down: value leaves the card, units stay on the shelf. */
const wd = (cost: number, date = '2025-12-05'): StockMovement => ({
  id: `w-${date}-${cost}`,
  date,
  type: 'WRITE_DOWN',
  reference: 'NRV',
  quantity: 0,
  cost
});

/**
 * The textbook comparison: 100 units at $10, then 50 at $12, then 120 out.
 * FIFO hands out the $10 stock first and costs $1,240; the weighted average
 * charges everything at $10.6667 and costs $1,280. Both are correct, and
 * the forty dollars between them is the entire subject of IAS 2.
 */
const history = (): StockMovement[] => [rcv('r1', 100, 10), rcv('r2', 50, 12), iss('i1', 120)];

function total(lines: StockJournalLine[], side: 'debit' | 'credit'): number {
  return Math.round(lines.reduce((s, l) => s + l[side], 0) * 100) / 100;
}

test('FIFO hands out the oldest stock first', () => {
  const fifo = computeStockCard(history(), 'FIFO');
  assert.equal(fifo.postable, true);
  assert.equal(fifo.receivedValue, 1600);
  // 100 @ $10 + 20 @ $12 = $1,240, leaving 30 of the newer units.
  assert.equal(fifo.costOfSales, 1240);
  assert.equal(fifo.closingQuantity, 30);
  assert.equal(fifo.closingValue, 360);

  const issue = fifo.rows.find(r => r.movement.id === 'i1')!;
  assert.deepEqual(
    issue.consumed,
    [
      { quantity: 100, unitCost: 10 },
      { quantity: 20, unitCost: 12 }
    ],
    'the answer has to be explainable in terms of the layers it used'
  );
});

test('weighted average charges every unit at the average', () => {
  const avco = computeStockCard(history(), 'AVCO');
  assert.equal(avco.postable, true);
  // $1,600 / 150 units = $10.6667, so 120 units cost $1,280.
  assert.equal(avco.costOfSales, 1280);
  assert.equal(avco.closingQuantity, 30);
  assert.equal(avco.closingValue, 320);

  const issue = avco.rows.find(r => r.movement.id === 'i1')!;
  assert.equal(issue.consumed.length, 1, 'an average issue draws on no particular layer');
  // The rate is carried unrounded: multiplying it back must reproduce the
  // cost rather than landing a cent away from it.
  assert.ok(Math.abs(issue.unitCost - 1600 / 150) < 1e-9);
  assert.equal(r2(issue.unitCost * issue.movement.quantity), issue.value);
});

test('the same history values differently under the two formulas', () => {
  const both = computeBothMethods(history());
  assert.equal(both.FIFO.costOfSales, 1240);
  assert.equal(both.AVCO.costOfSales, 1280);
  assert.notEqual(both.FIFO.costOfSales, both.AVCO.costOfSales);
  assert.notEqual(both.FIFO.closingValue, both.AVCO.closingValue);
  // Neither formula invents or destroys value: both start from the same
  // receipts and split them between cost of sales and closing stock.
  assert.equal(both.FIFO.receivedValue, both.AVCO.receivedValue);
  assert.equal(
    r2(both.FIFO.costOfSales + both.FIFO.closingValue),
    r2(both.AVCO.costOfSales + both.AVCO.closingValue)
  );
});

test('closing value is receipts less issues under either formula', () => {
  for (const method of ['FIFO', 'AVCO'] as const) {
    const v = computeStockCard(history(), method);
    assert.equal(v.closingValue, r2(v.receivedValue - v.costOfSales), method);
    assert.equal(v.closingQuantity, v.receivedQuantity - v.issuedQuantity, method);

    // Row by row, not just at the end — a card that only balances once has
    // not been kept.
    let received = 0;
    let issuedOut = 0;
    for (const row of v.rows) {
      if (row.movement.type === 'RECEIPT') received = r2(received + row.value);
      else issuedOut = r2(issuedOut + row.value);
      assert.equal(row.runningValue, r2(received - issuedOut), `${method} ${row.movement.id}`);
      assert.ok(row.runningQuantity >= 0, `${method} ${row.movement.id} went negative`);
    }
  }
});

test('an issue larger than the stock on hand is refused', () => {
  const bad = computeStockCard([rcv('r1', 10, 5), iss('i1', 25)], 'FIFO');
  assert.equal(bad.postable, false);
  assert.ok(
    bad.findings.some(f => f.includes('25') && f.includes('10')),
    `findings must name the shortage: ${bad.findings.join(' | ')}`
  );
  // The card still renders — clamped to what exists — so the student can
  // see which line is wrong instead of a blank screen.
  assert.equal(bad.closingQuantity, 0);
  assert.equal(bad.costOfSales, 50);
});

test('an issue before any stock has been received is refused', () => {
  const none = computeStockCard([iss('i1', 5)], 'AVCO');
  assert.equal(none.postable, false);
  assert.equal(none.costOfSales, 0);
  assert.equal(none.closingQuantity, 0);
  assert.ok(none.findings.length > 0);
});

test('a receipt with no unit cost is refused rather than valued at nothing', () => {
  const noCost = computeStockCard([rcv('r1', 10)], 'FIFO');
  assert.equal(noCost.postable, false);
  assert.ok(noCost.findings.some(f => f.includes('unit cost')), noCost.findings.join(' | '));
  assert.equal(noCost.receivedValue, 0);
});

test('issuing everything leaves nothing behind under either formula', () => {
  const drain = (): StockMovement[] => [rcv('r1', 100, 10), rcv('r2', 50, 12), iss('i1', 150)];
  for (const method of ['FIFO', 'AVCO'] as const) {
    const v = computeStockCard(drain(), method);
    assert.equal(v.postable, true, method);
    assert.equal(v.closingQuantity, 0, method);
    assert.equal(v.closingValue, 0, method);
    assert.equal(v.costOfSales, 1600, method);
  }
});

test('a receipt posts stock in against the supplier', () => {
  const lines = buildReceiptJournal(rcv('r1', 40, 12.5));
  assert.equal(lines.length, 2);
  assert.equal(total(lines, 'debit'), 500);
  assert.equal(total(lines, 'credit'), 500);
  assert.equal(lines[0].accountCode, ACCT.INVENTORY);
  assert.equal(lines[1].accountCode, ACCT.PAYABLES);
  assert.deepEqual(buildReceiptJournal(rcv('r1', 10)), [], 'a receipt with no cost posts nothing');
});

test('an issue moves the cost out of stock and into the period', () => {
  const lines = buildIssueJournal(1240);
  assert.equal(lines.length, 2);
  assert.equal(total(lines, 'debit'), 1240);
  assert.equal(total(lines, 'credit'), 1240);
  assert.equal(lines[0].accountCode, ACCT.COST_OF_SALES);
  assert.equal(lines[1].accountCode, ACCT.INVENTORY);
  assert.deepEqual(buildIssueJournal(0), []);
});

test('stock is written down to NRV but never written up', () => {
  assert.equal(inventoryWriteDown(300, 250), 50, 'the loss has happened and is recognised');
  assert.equal(inventoryWriteDown(300, 350), 0, 'recovery of a write-down is not recognised');
  assert.equal(inventoryWriteDown(300, 300), 0);
  assert.deepEqual(buildWriteDownJournal(inventoryWriteDown(300, 350)), []);
});

test('a write-down charges the expense and reduces stock', () => {
  const lines = buildWriteDownJournal(inventoryWriteDown(300, 250));
  assert.equal(total(lines, 'debit'), 50);
  assert.equal(total(lines, 'credit'), 50);
  assert.equal(lines[0].accountCode, ACCT.IMPAIRMENT_EXPENSE);
  assert.equal(lines[0].debit, 50);
  assert.equal(lines[1].accountCode, ACCT.INVENTORY);
  assert.equal(lines[1].credit, 50);
});

test('a fully written-off holding produces a journal, not a silent no-op', () => {
  const lines = buildWriteDownJournal(inventoryWriteDown(200, 1));
  assert.equal(total(lines, 'debit'), 199);
  assert.equal(lines[0].accountCode, ACCT.IMPAIRMENT_EXPENSE);
  assert.deepEqual(buildWriteDownJournal(0), []);
});

test('a write-down takes value out of stock without taking units', () => {
  const movements: StockMovement[] = [
    rcv('r1', 100, 10),
    iss('i1', 60),
    { id: 'w1', date: '2025-12-20', type: 'WRITE_DOWN', reference: 'NRV', quantity: 0, cost: 100 }
  ];
  const v = computeStockCard(movements, 'FIFO');
  assert.equal(v.postable, true);
  assert.equal(v.closingQuantity, 40, 'the goods are still on the shelf');
  assert.equal(v.costOfSales, 600);
  assert.equal(v.writeDownTotal, 100);
  assert.equal(v.closingValue, 300, '100 @ $10 less the $100 written off');

  // Conservation still holds: the write-down is a third flow, not a
  // rounding difference to be explained away.
  assert.equal(v.closingValue, r2(v.receivedValue - v.costOfSales - v.writeDownTotal));

  const row = v.rows.find(r => r.movement.id === 'w1')!;
  assert.equal(row.runningQuantity, 40);
  assert.equal(row.runningValue, 300);
});

test('running the NRV test again against an already-written-down card finds nothing left to do', () => {
  // The reason the write-down is a movement rather than a button: the base
  // it measures against has already fallen, so a repeated test at the same
  // NRV cannot charge the loss twice.
  const first = computeStockCard(
    [
      rcv('r1', 50, 10),
      { id: 'w1', date: '2025-12-20', type: 'WRITE_DOWN', reference: 'NRV', quantity: 0, cost: 100 }
    ],
    'FIFO'
  );
  assert.equal(first.closingValue, 400);
  assert.equal(inventoryWriteDown(first.closingValue, 400), 0, 'the card is already at NRV');
});

test('every inventory account exists in all three scenario charts', () => {
  // The route asserts these before posting, but a chart that never got the
  // accounts would fail only at run time — so the seed is checked here too.
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const codes = new Set(scenario.accounts.map(a => a.code));
    for (const code of INVENTORY_ACCOUNTS) {
      assert.ok(codes.has(code), `${scenario.slug} is missing inventory account ${code}`);
    }
  }
});

test('both methods are produced from one history, not two inputs', () => {
  // Guard against the comparison being computed from separate copies that
  // could drift apart the moment one of them is edited.
  const movements = history();
  const both = computeBothMethods(movements);
  assert.equal(both.FIFO.rows.length, movements.length);
  assert.equal(both.AVCO.rows.length, movements.length);
  assert.equal(both.FIFO.receivedQuantity, both.AVCO.receivedQuantity);
  assert.equal(both.FIFO.issuedQuantity, both.AVCO.issuedQuantity);
  assert.notEqual(both.FIFO.costOfSales, both.AVCO.costOfSales);
});

// --- audit F-01 / F-02: a write-down has to survive to the next issue ---

test('INV-02: an NRV of zero writes the holding down to nothing', () => {
  // A measurement of zero, not a missing one. Stock that cannot be sold at
  // all is impaired by its whole carrying amount, and the route has to be
  // able to charge it.
  assert.equal(inventoryWriteDown(1000, 0), 1000);
  assert.equal(inventoryWriteDown(1000, -1), 0, 'a negative NRV is refused');

  for (const method of ['FIFO', 'AVCO'] as const) {
    const card = computeStockCard([rcv('r1', 100, 10), wd(inventoryWriteDown(1000, 0))], method);
    assert.equal(card.writeDownTotal, 1000, `${method} charges the full impairment`);
    assert.equal(card.closingQuantity, 100, `${method} keeps the units`);
    assert.equal(card.closingValue, 0, `${method} carries them at nothing`);
    assert.equal(card.postable, true, method);
  }
});

test('INV-01: an issue after a write-down leaves at the reduced carrying cost', () => {
  // 100 units at $10 written down to an NRV of $8 a unit: $200 of value
  // goes, 100 units stay, and the next 50 issued are costed at $8 rather
  // than at the $10 on the invoice.
  const impairment = inventoryWriteDown(1000, 800);
  assert.equal(impairment, 200);

  for (const method of ['FIFO', 'AVCO'] as const) {
    const card = computeStockCard([rcv('r1', 100, 10), wd(impairment), iss('i1', 50)], method);
    assert.equal(card.costOfSales, 400, `${method} charges $8 a unit, not $10`);
    assert.equal(card.closingQuantity, 50, method);
    assert.equal(card.closingValue, 400, `${method} leaves 50 units at $8 each`);
    assert.equal(card.postable, true, method);
  }
});

test('issuing everything after a write-down ends at nil rather than below it', () => {
  // Before the write-down reached the valuation, a full issue after a
  // full write-off reported negative closing inventory: the write-down
  // had been charged twice, once through the layers and once through the
  // flows.
  for (const method of ['FIFO', 'AVCO'] as const) {
    const card = computeStockCard(
      [rcv('r1', 100, 10), wd(inventoryWriteDown(1000, 0)), iss('i1', 100)],
      method
    );
    assert.equal(card.issuedQuantity, 100, method);
    assert.equal(card.costOfSales, 0, `${method} has nothing left to cost`);
    assert.equal(card.closingQuantity, 0, method);
    assert.ok(card.closingValue >= 0, `${method} must not go negative`);
    assert.equal(card.closingValue, 0, `${method} ends at nil`);
  }
});

test('a holding written down between cost formulas foots when issued in pieces', () => {
  // 3 units at $10 less a $10 write-down leaves $20 — a figure no 2dp unit
  // cost reproduces exactly. Issuing one at a time is where a scaled layer
  // would drift a cent per issue and strand a negative balance; both
  // formulas have to land on the penny.
  for (const method of ['FIFO', 'AVCO'] as const) {
    const card = computeStockCard(
      [rcv('r1', 3, 10), wd(10), iss('i1', 1), iss('i2', 1), iss('i3', 1)],
      method
    );
    assert.equal(card.issuedQuantity, 3, method);
    assert.equal(card.costOfSales, 20, `${method} issues the whole carrying value`);
    assert.ok(card.closingValue >= 0, `${method} must not go negative`);
    assert.equal(card.closingValue, 0, `${method} ends at nil`);
    assert.equal(card.postable, true, method);
  }
});

test('a write-down scales what the remaining layers carry, not what they cost', () => {
  // FIFO's explanation stays in the prices paid — "100 @ $10" is still why
  // the first 50 cost $400 after a $200 write-down — while the issue is
  // valued on the carrying cost those layers now represent.
  const card = computeStockCard(
    [rcv('r1', 100, 10), wd(inventoryWriteDown(1000, 800)), iss('i1', 50)],
    'FIFO'
  );
  const issue = card.rows[card.rows.length - 1];
  assert.equal(issue.consumed.length, 1);
  assert.equal(issue.consumed[0].quantity, 50);
  assert.equal(issue.consumed[0].unitCost, 8, 'reported at the carrying cost');
  assert.equal(issue.value, 400);
});

/** The scenario's opening layers in the shape the card reads them. */
const openingLayers = (scenario: (typeof MULTI_COMPANY_SCENARIOS)[number]): StockMovement[] =>
  scenario.movements.map((m, i) => ({
    id: `seed-${i}`,
    date: m.date,
    type: m.type,
    reference: m.reference,
    quantity: m.quantity,
    unitCost: m.unitCost
  }));

/**
 * F-06: the opening stock has to be on the card, because the opening debit
 * is in account 1220. The balance sheet and the stock card are two records
 * of the same goods — when only one of them starts with them, every later
 * receipt moves that one alone and the gap never closes, and neither side
 * can value or issue what the other does not know about.
 */
test('the opening stock card ties to the inventory control account', () => {
  for (const scenario of MULTI_COMPANY_SCENARIOS) {
    const control = scenario.accounts.find(a => a.code === '1220')?.openingDr ?? 0;
    const card = computeStockCard(openingLayers(scenario), 'FIFO');

    assert.equal(card.closingValue, control, `${scenario.slug}: card ${card.closingValue}, account 1220 ${control}`);
    assert.equal(card.postable, true, `${scenario.slug}: the seeded card should be clean`);
    // CloudPulse holds no stock, and an empty card is the honest answer
    // there — nil against nil, rather than the check quietly skipped.
    assert.equal(
      card.closingQuantity > 0,
      control > 0,
      `${scenario.slug}: units and value disagree`
    );
  }
});

/**
 * The opening layers are real stock, not a display figure: a receipt goes
 * on top of them, an issue is priced out of them, and a write-down takes
 * value off them while leaving the units on the shelf.
 */
test('the opening stock can be received against, issued and written down', () => {
  const scenario = MULTI_COMPANY_SCENARIOS.find(s => s.movements.length > 0);
  assert.ok(scenario, 'at least one scenario should open with stock');

  const opening = openingLayers(scenario);
  const control = scenario.accounts.find(a => a.code === '1220')?.openingDr ?? 0;
  const openingCost = opening[0].unitCost ?? 0;

  // A receipt on top of the opening layers: card and control account move
  // together, by the value of what arrived.
  const received = computeStockCard([...opening, rcv('grn-9', 10, 10)], 'FIFO');
  assert.equal(received.closingValue, r2(control + 100));
  assert.equal(received.closingQuantity, opening[0].quantity + 10);

  // An issue priced out of the opening layer — the stock the ledger said
  // was on the shelf is the stock that leaves it.
  const issued = computeStockCard([...opening, iss('so-1', 100)], 'FIFO');
  assert.equal(issued.costOfSales, r2(100 * openingCost));
  assert.equal(issued.closingValue, r2(control - r2(100 * openingCost)));
  assert.ok(issued.closingValue > 0, 'issuing from opening stock must not drive the card below zero');

  // Written down below its carrying amount: value leaves the card, the
  // units stay exactly where they were.
  const written = computeStockCard([...opening, iss('so-1', 100), wd(500)], 'FIFO');
  assert.equal(written.closingValue, r2(issued.closingValue - 500));
  assert.equal(written.closingQuantity, opening[0].quantity - 100);
  assert.equal(written.writeDownTotal, 500);
});

/**
 * INV-04 — the card's date policy. The route enforces it through
 * `dateOrderRefusal`: a movement can only ever be appended with a date on
 * or after everything already valued, so the sequence the FIFO engine
 * reads is chronological whatever order the student typed things in.
 */
test('INV-04: a movement dated before entries already on the card is refused', () => {
  const card = [rcv('grn-a', 10, 10, '2025-03-01'), iss('so-a', 5, '2025-04-01')];

  const refusal = dateOrderRefusal(card, '2025-03-15', 'Receipt GRN-LATE');
  assert.ok(refusal, 'a backdated movement must be refused');
  // The message teaches the policy rather than rejecting a field: it
  // names the movement, both dates, the reason and the way out.
  assert.ok(refusal.includes('Receipt GRN-LATE'), 'names the movement');
  assert.ok(refusal.includes('2025-03-15'), 'names the date offered');
  assert.ok(refusal.includes('2025-04-01'), 'names the latest entry on the card');
  assert.ok(refusal.includes('date order'), 'states the policy');
  assert.ok(refusal.includes('IAS 2'), 'grounds the policy in the standard');
  assert.ok(refusal.includes('reverse'), 'offers the accounting way out');
});

test('INV-04: a movement on or after the latest date belongs on the card', () => {
  const card = [rcv('grn-a', 10, 10, '2025-03-01'), iss('so-a', 5, '2025-04-01')];

  // The latest date itself: same-day movements are how goods received
  // together get onto a card, and the position breaks the tie.
  assert.equal(dateOrderRefusal(card, '2025-04-01', 'Receipt GRN-SAME'), null);
  assert.equal(dateOrderRefusal(card, '2025-04-02', 'Receipt GRN-AFTER'), null);
  // Nothing on the card yet — any date is the first entry.
  assert.equal(dateOrderRefusal([], '2025-01-01', 'Receipt GRN-FIRST'), null);
});

test('INV-04: FIFO answers the same whatever order the entries were typed in', () => {
  // With the date policy holding the sequence chronological, the engine's
  // answer cannot depend on user entry order: the issue still leaves from
  // the older, cheaper layer, and the card reads back the same closing
  // figures as the ledger recorded.
  const card = [
    rcv('grn-a', 10, 12, '2025-04-01'),
    rcv('grn-b', 10, 10, '2025-03-01'), // the cheaper layer is the older one
    iss('so-a', 10, '2025-05-01')
  ];
  // The route would never accept that ordering — which is the point — so
  // feed the engine the order the policy guarantees: dates ascending.
  const ordered = [...card].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const valuation = computeStockCard(ordered, 'FIFO');
  const issue = valuation.rows.find(r => r.movement.id === 'so-a');
  assert.equal(issue?.value, 100, 'ten units out of the $10 layer, not the $12 one');
  assert.equal(valuation.closingValue, 120, 'the dearer layer is what remains');
  // And the same-date tie is the entry order, deterministic either way.
  const tie = computeStockCard(
    [rcv('first', 1, 10, '2025-06-01'), rcv('second', 1, 20, '2025-06-01'), iss('out', 1, '2025-06-02')],
    'FIFO'
  );
  const tieIssue = tie.rows.find(r => r.movement.id === 'out');
  assert.equal(tieIssue?.value, 10, 'same-day receipts are consumed in the order they were entered');
});
