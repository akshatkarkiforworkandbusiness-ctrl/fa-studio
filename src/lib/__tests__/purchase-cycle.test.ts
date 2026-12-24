import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildThreeWayMatch,
  createPurchaseOrder,
  hasReceipt,
  purchaseOrderValue,
  receiptValue,
  recordReceipt
} from '../purchase-cycle';
import type { BilledLine, PurchaseOrder } from '../purchase-cycle';

const ORDER_LINES = [
  { description: 'Steel casing', quantity: 10, unitPrice: 50 },
  { description: 'Copper wire', quantity: 20, unitPrice: 12.5 }
];

function makeOrder(): PurchaseOrder {
  return createPurchaseOrder({
    id: 'po-1',
    number: 'PO-1001',
    supplier: 'Northgate Metals',
    issueDate: '2025-12-01',
    lines: ORDER_LINES
  });
}

function received(quantities: number[]): PurchaseOrder {
  return recordReceipt(makeOrder(), quantities, { grnNumber: 'GRN-4401', grnDate: '2025-12-08' });
}

function billed(qty: number[], price: number[]): BilledLine[] {
  return ORDER_LINES.map((l, i) => ({
    description: l.description,
    quantity: qty[i],
    unitPrice: price[i]
  }));
}

test('a clean order, receipt and invoice agree on all three legs', () => {
  const order = received([10, 20]);
  const match = buildThreeWayMatch(order, billed([10, 20], [50, 12.5]));

  assert.equal(match.status, 'MATCHED');
  assert.equal(match.postable, true);
  assert.equal(match.difference, 0);
  assert.deepEqual(match.findings, []);
  assert.equal(match.orderedTotal, 750);
  assert.equal(match.receivedTotal, 750);
  assert.equal(match.billedTotal, 750);
});

test('an order that has been billed but not received cannot be posted', () => {
  const order = makeOrder();
  const match = buildThreeWayMatch(order, billed([10, 20], [50, 12.5]));

  assert.equal(match.status, 'NOTHING_RECEIVED');
  assert.equal(match.postable, false);
  assert.ok(match.findings.some(f => f.includes('No goods have been recorded')));
});

test('billing the full order after a short delivery is over-billing', () => {
  // The rule an AP clerk applies: pay for what arrived, not for what was
  // ordered. Six of ten came in; the invoice for ten must not go through.
  const order = received([6, 20]);
  const match = buildThreeWayMatch(order, billed([10, 20], [50, 12.5]));

  assert.equal(match.status, 'OVER_BILLED');
  assert.equal(match.postable, false);
  assert.equal(match.difference, 200, '4 units at $50 are being charged for that never arrived');
  assert.ok(
    match.findings.some(f => f.includes('Steel casing') && f.includes('10 billed against 6 received')),
    'the finding must name the line and both quantities: ' + match.findings.join(' | ')
  );
  assert.ok(match.findings.some(f => f.includes('delivery difference')));
});

test('billing only what arrived after a short delivery still posts', () => {
  const order = received([6, 20]);
  const match = buildThreeWayMatch(order, billed([6, 20], [50, 12.5]));

  assert.equal(match.status, 'RECEIPT_SHORT');
  assert.equal(match.postable, true, 'a short delivery is a supplier problem, not a reason to withhold payment');
  assert.equal(match.difference, 0);
  assert.ok(
    match.findings.some(f => f.includes('Steel casing') && f.includes('short of the 10 ordered')),
    'the short delivery must still be reported: ' + match.findings.join(' | ')
  );
});

test('a billed price above the agreed price blocks the posting', () => {
  const order = received([10, 20]);
  const match = buildThreeWayMatch(order, billed([10, 20], [60, 12.5]));

  assert.equal(match.status, 'PRICE_VARIANCE');
  assert.equal(match.postable, false);
  assert.equal(match.difference, 100);
  assert.ok(
    match.findings.some(f => f.includes('Steel casing') && f.includes('$60') && f.includes('$50')),
    'the finding must quote both prices: ' + match.findings.join(' | ')
  );
});

test('bidding fewer units than arrived is a difference, not a discount', () => {
  const order = received([10, 20]);
  const match = buildThreeWayMatch(order, billed([8, 20], [50, 12.5]));

  assert.equal(match.status, 'QUANTITY_VARIANCE');
  assert.equal(match.postable, false);
  assert.equal(match.difference, -100);
  assert.ok(match.findings.some(f => f.includes('short on the bill')));
});

test('quantities and values are compared line by line, not in total', () => {
  // The totals agree exactly — $750 received, $750 billed — but the lines
  // do not: one is over-billed by $200 and the other under-billed by the
  // same amount. A totals-only check would call this clean.
  const order = received([10, 20]);
  const match = buildThreeWayMatch(order, billed([14, 4], [50, 12.5]));

  assert.equal(match.orderedTotal, 750);
  assert.equal(match.receivedTotal, 750);
  assert.equal(match.billedTotal, 750, 'the totals genuinely agree');
  assert.equal(match.difference, 0, 'and so does the headline difference');
  assert.equal(match.postable, false, 'a totals-only match must not pass this');
  assert.ok(
    match.findings.some(f => f.includes('Steel casing')),
    'the over-billed line must be named: ' + match.findings.join(' | ')
  );
  assert.ok(
    match.findings.some(f => f.includes('Copper wire')),
    'the under-billed line must be named too: ' + match.findings.join(' | ')
  );
});

test('the order and receipt foot to their line values', () => {
  const order = received([6, 20]);
  assert.equal(purchaseOrderValue(makeOrder()), 750);
  assert.equal(receiptValue(order), 6 * 50 + 20 * 12.5);
  assert.equal(hasReceipt(order), true);
  assert.equal(hasReceipt(makeOrder()), false);
});

test('quantities are normalised, so a match cannot hinge on floating point', () => {
  const order = createPurchaseOrder({
    id: 'po-2',
    number: 'PO-1002',
    supplier: 'Northgate Metals',
    issueDate: '2025-12-01',
    lines: [{ description: 'Steel casing', quantity: 0.1 + 0.2, unitPrice: 33.333333 }]
  });
  assert.equal(order.lines[0].quantity, 0.3);

  const withReceipt = recordReceipt(order, [0.1 + 0.2], { grnNumber: 'GRN-4402', grnDate: '2025-12-09' });
  const match = buildThreeWayMatch(withReceipt, [
    { description: 'Steel casing', quantity: 0.3, unitPrice: order.lines[0].unitPrice }
  ]);
  assert.equal(match.status, 'MATCHED', '0.30000000000000004 must not read as a quantity difference');
});

test('a receipt records what arrived rather than what was ordered', () => {
  const order = received([12, 20]);
  assert.equal(order.lines[0].quantityReceived, 12, 'an over-delivery is recorded as it happened');
  assert.equal(order.status, 'RECEIVED');
  assert.equal(order.grnNumber, 'GRN-4401');
  assert.equal(order.lines[0].quantity, 10, 'the ordered quantity must not be overwritten');

  const match = buildThreeWayMatch(order, billed([12, 20], [50, 12.5]));
  assert.equal(match.status, 'RECEIPT_SHORT');
  assert.ok(match.findings.some(f => f.includes('more arrived than the 10 ordered')));
});

test('a missing billed line bills nothing, which is itself a difference', () => {
  const order = received([10, 20]);
  const match = buildThreeWayMatch(order, [
    { description: 'Steel casing', quantity: 10, unitPrice: 50 }
  ]);

  assert.equal(match.status, 'QUANTITY_VARIANCE');
  assert.equal(match.postable, false);
  assert.equal(match.lines[1].quantityBilled, 0);
  assert.ok(match.findings.some(f => f.includes('Copper wire') && f.includes('0 billed')));
});
