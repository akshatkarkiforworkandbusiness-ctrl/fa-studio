import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import {
  allocateTransactionPrice,
  buildRevenueReleaseJournal,
  buildRevenueSchedule,
  buildSchedulePeriods,
  computeTransactionPrice,
  contractLiabilityBalance,
  monthLabels,
  straightLinePeriods,
  type PerformanceObligationInput
} from '../ifrs15';

const OBLIGATIONS: PerformanceObligationInput[] = [
  { id: 'po-1', description: 'Platform licence', standaloneSellingPrice: 24000, satisfactionMethod: 'OVER_TIME' },
  { id: 'po-2', description: 'Implementation', standaloneSellingPrice: 6000, satisfactionMethod: 'AT_POINT' },
  { id: 'po-3', description: 'Premium support', standaloneSellingPrice: 10000, satisfactionMethod: 'OVER_TIME' }
];

const base = {
  contractRef: 'CT-1',
  customer: 'Northstar FinTech Corp',
  fixedConsideration: 36000,
  variableConsideration: 0,
  obligations: OBLIGATIONS
};

test('transaction price is fixed consideration plus unconstrained variable consideration', () => {
  const price = computeTransactionPrice({ ...base, variableConsideration: 4000 });
  assert.equal(price.variableConsiderationIncluded, 4000);
  assert.equal(price.variableConsiderationExcluded, 0);
  assert.equal(price.transactionPrice, 40000);
});

test('the IFRS 15.56 constraint holds variable consideration back', () => {
  const price = computeTransactionPrice({
    ...base,
    variableConsideration: 4000,
    variableConstraintPercent: 75
  });
  assert.equal(price.variableConsiderationIncluded, 3000);
  assert.equal(price.variableConsiderationExcluded, 1000);
  assert.equal(price.transactionPrice, 39000);
});

test('a financing adjustment restates the promised consideration', () => {
  const price = computeTransactionPrice({ ...base, financingComponent: -1000 });
  assert.equal(price.financingComponent, -1000);
  assert.equal(price.transactionPrice, 35000);
});

test('a negative transaction price is refused', () => {
  assert.throws(
    () => computeTransactionPrice({ ...base, fixedConsideration: -1 }),
    /non-negative/
  );
});

test('allocation spreads a discount in proportion to standalone selling prices', () => {
  const price = computeTransactionPrice(base);
  const allocation = allocateTransactionPrice(price.transactionPrice, OBLIGATIONS);

  assert.equal(allocation.transactionPrice, 36000);
  assert.equal(allocation.totalStandaloneSellingPrice, 40000);
  assert.deepEqual(
    allocation.obligations.map(o => o.allocatedPrice),
    [21600, 5400, 9000]
  );
  assert.equal(
    allocation.obligations.reduce((sum, o) => sum + o.allocatedPrice, 0),
    36000
  );
});

test('a remainder that will not divide evenly lands on one obligation, not on nothing', () => {
  const allocation = allocateTransactionPrice(10, [
    { id: 'a', description: 'a', standaloneSellingPrice: 1, satisfactionMethod: 'AT_POINT' },
    { id: 'b', description: 'b', standaloneSellingPrice: 1, satisfactionMethod: 'AT_POINT' },
    { id: 'c', description: 'c', standaloneSellingPrice: 1, satisfactionMethod: 'AT_POINT' }
  ]);
  const total = allocation.obligations.reduce((sum, o) => sum + o.allocatedPrice, 0);
  assert.equal(Math.round(total * 100) / 100, 10);
  assert.equal(allocation.obligations.filter(o => o.allocatedPrice !== 3.33).length, 1);
});

test('allocation refuses a contract with no obligations or no value to spread', () => {
  assert.throws(() => allocateTransactionPrice(100, []), /at least one performance obligation/);
  assert.throws(
    () =>
      allocateTransactionPrice(100, [
        { id: 'x', description: 'x', standaloneSellingPrice: 0, satisfactionMethod: 'AT_POINT' }
      ]),
    /more than zero/
  );
});

test('a straight-line schedule earns evenly and closes the contract liability to nil', () => {
  const allocation = allocateTransactionPrice(36000, OBLIGATIONS);
  const licence = allocation.obligations[0];
  const rows = buildRevenueSchedule(licence, straightLinePeriods(4, i => `P${i}`));

  assert.deepEqual(rows.map(r => r.recognised), [5400, 5400, 5400, 5400]);
  assert.deepEqual(rows.map(r => r.contractLiability), [16200, 10800, 5400, 0]);
  assert.equal(contractLiabilityBalance(rows), 0);
  assert.equal(rows[rows.length - 1].cumulativeRecognised, licence.allocatedPrice);
});

test('an obligation satisfied at a point in time recognises nothing until control transfers', () => {
  const allocation = allocateTransactionPrice(36000, OBLIGATIONS);
  const implementation = allocation.obligations[1];
  const periods = buildSchedulePeriods(implementation, 4, i => `P${i}`);
  const rows = buildRevenueSchedule(implementation, periods);

  assert.deepEqual(rows.map(r => r.recognised), [0, 0, 0, 5400]);
  assert.equal(contractLiabilityBalance(rows), 0);
});

test('cumulative progress that goes backwards is refused', () => {
  const allocation = allocateTransactionPrice(36000, OBLIGATIONS);
  assert.throws(
    () =>
      buildRevenueSchedule(allocation.obligations[0], [
        { period: 1, label: 'P1', cumulativeProgressPercent: 60 },
        { period: 2, label: 'P2', cumulativeProgressPercent: 40 }
      ]),
    /went backwards/
  );
});

test('the final period absorbs the rounding so a schedule lands exactly on the allocation', () => {
  const allocation = allocateTransactionPrice(1000, [
    { id: 'x', description: 'x', standaloneSellingPrice: 3, satisfactionMethod: 'OVER_TIME' }
  ]);
  const rows = buildRevenueSchedule(
    allocation.obligations[0],
    straightLinePeriods(3, i => `P${i}`)
  );
  const total = rows.reduce((sum, r) => sum + r.recognised, 0);
  assert.equal(Math.round(total * 100) / 100, allocation.obligations[0].allocatedPrice);
});

test('a release journal debits the contract liability and credits revenue', () => {
  const journal = buildRevenueReleaseJournal({
    reference: 'REV-1',
    date: '2025-12-31',
    contractRef: 'CT-1',
    customer: 'Northstar FinTech Corp',
    obligationDescription: 'Platform licence',
    row: { period: 1, label: 'Jan 26', recognised: 5400, cumulativeRecognised: 5400, contractLiability: 16200 },
    liabilityAccount: '2120',
    revenueAccount: '4000'
  });

  assert.ok(journal);
  assert.equal(journal.sourceType, 'REVENUE');
  assert.deepEqual(journal.lines, [
    { accountCode: '2120', debit: 5400, credit: 0 },
    { accountCode: '4000', debit: 0, credit: 5400 }
  ]);
});

test('an empty slice posts nothing rather than a nil journal', () => {
  const journal = buildRevenueReleaseJournal({
    reference: 'REV-0',
    date: '2025-12-31',
    contractRef: 'CT-1',
    customer: 'Northstar FinTech Corp',
    obligationDescription: 'Implementation',
    row: { period: 1, label: 'P1', recognised: 0, cumulativeRecognised: 0, contractLiability: 5400 },
    liabilityAccount: '2120',
    revenueAccount: '4000'
  });
  assert.equal(journal, null);
});

test('month labels roll into the next calendar year', () => {
  assert.deepEqual(monthLabels('2025-11', 4), ['Nov 25', 'Dec 25', 'Jan 26', 'Feb 26']);
  assert.throws(() => monthLabels('2025-13', 1), /between 01 and 12/);
  assert.throws(() => monthLabels('Jan 2025', 1), /YYYY-MM/);
});

test('property: an allocation always sums back to the transaction price', () => {
  fc.assert(
    fc.property(
      fc.double({ min: 0.01, max: 1_000_000, noNaN: true, noDefaultInfinity: true }),
      fc.array(
        fc.double({ min: 0.01, max: 100_000, noNaN: true, noDefaultInfinity: true }),
        { minLength: 1, maxLength: 12 }
      ),
      (price, prices) => {
        const obligations = prices.map((ssp, i) => ({
          id: `po-${i}`,
          description: `PO ${i}`,
          standaloneSellingPrice: Math.round(ssp * 100) / 100,
          satisfactionMethod: 'OVER_TIME' as const
        }));
        const tp = Math.round(price * 100) / 100;
        const allocation = allocateTransactionPrice(tp, obligations);
        const total = allocation.obligations.reduce((sum, o) => sum + o.allocatedPrice, 0);
        assert.ok(Math.abs(total - tp) < 0.01, `${total} != ${tp}`);
        for (const o of allocation.obligations) {
          assert.ok(o.allocatedPrice >= 0, 'no obligation may be allocated a negative price');
        }
      }
    ),
    { numRuns: 200 }
  );
});

test('property: a schedule never recognises more than it was allocated', () => {
  fc.assert(
    fc.property(
      fc.double({ min: 0.01, max: 1_000_000, noNaN: true, noDefaultInfinity: true }),
      fc.integer({ min: 1, max: 24 }),
      (price, count) => {
        const obligation = {
          id: 'po-1',
          description: 'PO',
          standaloneSellingPrice: 100,
          satisfactionMethod: 'OVER_TIME' as const,
          allocatedPrice: Math.round(price * 100) / 100
        };
        const rows = buildRevenueSchedule(obligation, straightLinePeriods(count, i => `P${i}`));
        const total = rows.reduce((sum, r) => sum + r.recognised, 0);
        assert.ok(Math.abs(total - obligation.allocatedPrice) < 0.01);
        for (const row of rows) {
          assert.ok(row.contractLiability >= -0.01, 'a contract liability cannot go negative');
        }
      }
    ),
    { numRuns: 200 }
  );
});
