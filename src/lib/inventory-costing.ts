/**
 * IAS 2 — the cost formulas, and the stock card they produce.
 *
 * This is the one place in the app where the same set of movements has two
 * correct answers. A receipt of 100 units at $10 followed by 50 at $12 and
 * an issue of 120 costs $1,240 under FIFO and $1,280 under weighted average
 * — both are right, they answer different questions, and the difference is
 * the whole reason IAS 2 names the formula in the notes to the accounts.
 *
 * So the engine values the same history twice rather than taking a method
 * as an argument and calling it a day: the comparison is not a nice-to-have
 * bolted onto the UI, it is what the function returns, and the student sees
 * both figures before anything reaches the ledger.
 *
 * Two rules the implementation is built around:
 *
 *   1. **Conservation.** Closing value is receipts, less issues, less any
 *      write-down, under either method, to the penny. A valuation that
 *      cannot say where the money went has not valued anything. Unit costs
 *      are struck at two decimal places and quantities are whole units, so
 *      every product is exact and nothing drifts.
 *
 *   2. **You cannot issue what you do not hold.** An issue that exceeds the
 *      units on hand is refused rather than allowed to drive the balance
 *      negative — a stock card that goes below zero is describing stock the
 *      business does not have, which is how stock losses stay invisible.
 *
 * The weighted average is carried unrounded and only rounded for display,
 * because issuing at a rounded average leaves a residue: average $33.33 on
 * three units issues as $99.99 and strands a cent that is not there.
 */
import { ACCT } from './account-codes';
import { r2 } from './period-end';

export type CostingMethod = 'FIFO' | 'AVCO';
/**
 * A write-down is a movement in its own right rather than a footnote on the
 * NRV panel: it changes what the stock is worth without changing how much
 * of it there is, and it has to be on the card or the next test would
 * measure against a cost the ledger no longer carries.
 */
export type MovementType = 'RECEIPT' | 'ISSUE' | 'WRITE_DOWN';

/** Journal source type for a stock movement. */
export const STOCK_SOURCE = 'INVENTORY';

export interface StockMovement {
  id: string;
  date: string;
  type: MovementType;
  /** What the movement is — a bill number, a GRN, a sales order. */
  reference: string;
  /** Units moved. Always positive; direction comes from `type`. */
  quantity: number;
  /** Cost per unit. Meaningful on a receipt, ignored everywhere else. */
  unitCost?: number;
  /**
   * The amount this movement took out of stock's value. On an issue that is
   * its cost of sales; on a write-down, the impairment charged. Zero on a
   * receipt, whose value is quantity times unit cost.
   */
  cost?: number;
}

/**
 * A stored movement as either path reads it back.
 *
 * Structural rather than tied to the Prisma model, because the API route
 * passes rows whose money fields are `Decimal` and has to coerce them
 * first, while the guest path builds them from plain numbers.
 */
export interface StockMovementRecord extends StockMovement {
  position?: number;
  /** The formula this issue was actually valued under, once posted. */
  method?: CostingMethod | null;
  journalRef?: string | null;
}

export interface StockCardRow {
  movement: StockMovement;
  /** Units on hand immediately after this movement. */
  runningQuantity: number;
  /** Value of stock on hand immediately after this movement. */
  runningValue: number;
  /**
   * What this movement was valued at — the receipt's price, or the average
   * an issue was charged at. Carried unrounded for an issue: the weighted
   * average of $1600 over 150 units is $10.6667, and charging it at $10.67
   * would take $1600.50 out of a stock worth $1600. The UI rounds it for
   * display; the ledger does not.
   */
  unitCost: number;
  /** What moved: a receipt's cost, or an issue's cost of sales. */
  value: number;
  /**
   * The layers an issue consumed, oldest first. FIFO's answer is only
   * explainable in terms of them — "100 @ $10 + 20 @ $12" is what makes
   * $1,240 follow from the history rather than appear out of a total.
   */
  consumed: Array<{ quantity: number; unitCost: number }>;
}

export interface StockValuation {
  method: CostingMethod;
  rows: StockCardRow[];
  receivedQuantity: number;
  receivedValue: number;
  issuedQuantity: number;
  /** What the issues cost under this method — the figure that matters. */
  costOfSales: number;
  /** Value written down to NRV, which is method-independent. */
  writeDownTotal: number;
  closingQuantity: number;
  closingValue: number;
  /** Empty when the history can be valued exactly as recorded. */
  findings: string[];
  /** True only when every issue was satisfied from stock actually held. */
  postable: boolean;
}

interface Layer {
  quantity: number;
  unitCost: number;
}

/** One line of a stock journal. */
export interface StockJournalLine {
  accountCode: string;
  debit: number;
  credit: number;
}

/**
 * Every account a stock posting touches, for the route to assert against
 * the company's chart before anything is written. Missing one would leave a
 * journal whose lines `computeGeneralLedger` drops — an entry that looks
 * posted and does not balance.
 */
export const INVENTORY_ACCOUNTS: readonly string[] = [
  ACCT.INVENTORY,
  ACCT.COST_OF_SALES,
  ACCT.PAYABLES,
  ACCT.IMPAIRMENT_EXPENSE
];

/**
 * Value a movement history under one cost formula.
 *
 * The history must be in date order: a stock card is a running record, and
 * FIFO in particular cannot be reconstructed from a set — only from the
 * sequence.
 */
export function computeStockCard(movements: StockMovement[], method: CostingMethod): StockValuation {
  const findings: string[] = [];
  const rows: StockCardRow[] = [];

  let receivedQuantity = 0;
  let receivedValue = 0;
  let issuedQuantity = 0;
  let costOfSales = 0;
  let writeDownTotal = 0;

  // FIFO holds the layers in the order they arrived; AVCO collapses them
  // into a single running quantity and value, from which the average is
  // read off each time it is needed.
  const layers: Layer[] = [];
  let avgQuantity = 0;
  let avgValue = 0;

  for (const movement of movements) {
    if (movement.type === 'RECEIPT') {
      const unitCost = movement.unitCost ?? 0;
      if (!(movement.quantity > 0)) {
        findings.push(`Receipt ${movement.reference} has no quantity.`);
      }
      if (!(unitCost > 0)) {
        findings.push(`Receipt ${movement.reference} has no unit cost — stock cannot be valued at nothing.`);
      }

      const value = r2(movement.quantity * unitCost);
      receivedQuantity += movement.quantity;
      receivedValue = r2(receivedValue + value);
      if (method === 'FIFO') {
        layers.push({ quantity: movement.quantity, unitCost });
      } else {
        avgQuantity += movement.quantity;
        avgValue = r2(avgValue + value);
      }
      rows.push({
        movement,
        runningQuantity: receivedQuantity - issuedQuantity,
        runningValue: r2(receivedValue - costOfSales - writeDownTotal),
        unitCost,
        value,
        consumed: []
      });
      continue;
    }

    if (movement.type === 'WRITE_DOWN') {
      const amount = r2(movement.cost ?? 0);
      if (!(amount > 0)) {
        findings.push(`Write-down ${movement.reference} has no amount.`);
      }
      writeDownTotal = r2(writeDownTotal + amount);
      // No quantity changes: the goods are still on the shelf, they are
      // simply no longer worth what the shelf says they cost.
      //
      // The value change does have to land somewhere the next issue will
      // see it. AVCO's pool is the value of the stock actually held, so
      // the impairment leaves it and every later issue is costed at the
      // reduced average rather than at the price paid. FIFO keeps its
      // layers at the prices paid — that is what makes "100 @ $10 + 20 @
      // $12" an explanation — and scales them at issue time instead.
      if (method === 'AVCO') avgValue = Math.max(0, r2(avgValue - amount));
      rows.push({
        movement,
        runningQuantity: receivedQuantity - issuedQuantity,
        runningValue: r2(receivedValue - costOfSales - writeDownTotal),
        unitCost: 0,
        value: amount,
        consumed: []
      });
      continue;
    }

    // --- issue ---
    const available = method === 'FIFO'
      ? layers.reduce((sum, layer) => sum + layer.quantity, 0)
      : avgQuantity;

    if (movement.quantity > available) {
      findings.push(
        `Issue ${movement.reference} asks for ${movement.quantity} units but only ${available} are in stock.`
      );
    }

    // Clamp to what is actually held: the card still has to render so the
    // student can see which line is wrong, but `postable` goes false and
    // nothing reaches the ledger until it is corrected.
    const issued = Math.min(movement.quantity, Math.max(0, available));
    let cost = 0;
    const consumed: Array<{ quantity: number; unitCost: number }> = [];

    if (method === 'FIFO') {
      // The layers keep the prices paid, because FIFO's whole explanation
      // is "100 @ $10 + 20 @ $12" and a write-down does not change the
      // order anything arrived in. What a write-down changes is what those
      // layers now carry, and that is the ratio of value still held to
      // value originally held.
      //
      // Taking the ratio from the running flows rather than from a stored
      // figure is what keeps the card exact: the pool absorbs each issue's
      // rounding the way AVCO's average does, so issuing the last unit
      // costs the last of the carrying value and the balance ends at nil
      // instead of a cent below it.
      const originalHeld = layers.reduce((sum, layer) => sum + layer.quantity * layer.unitCost, 0);
      const carried = r2(receivedValue - costOfSales - writeDownTotal);
      const ratio = originalHeld > 0 ? carried / originalHeld : 0;

      let remaining = issued;
      let originalCost = 0;
      while (remaining > 0 && layers.length > 0) {
        const layer = layers[0];
        const take = Math.min(remaining, layer.quantity);
        originalCost = r2(originalCost + take * layer.unitCost);
        consumed.push({ quantity: take, unitCost: layer.unitCost * ratio });
        layer.quantity -= take;
        remaining -= take;
        if (layer.quantity <= 0) layers.shift();
      }
      // Scaled once, at the end, so a multi-layer issue rounds once
      // rather than once per layer.
      cost = r2(originalCost * ratio);
    } else {
      const average = avgQuantity > 0 ? avgValue / avgQuantity : 0;
      cost = r2(issued * average);
      if (issued > 0) consumed.push({ quantity: issued, unitCost: average });
      avgQuantity -= issued;
      avgValue = r2(avgValue - cost);
    }

    issuedQuantity += issued;
    costOfSales = r2(costOfSales + cost);
    rows.push({
      movement,
      runningQuantity: receivedQuantity - issuedQuantity,
      runningValue: r2(receivedValue - costOfSales - writeDownTotal),
      // The effective rate for this issue, unrounded, so multiplying it
      // back by the units issued reproduces the cost instead of landing a
      // cent away from it. The UI rounds it; the ledger does not.
      unitCost: issued > 0 ? cost / issued : 0,
      value: cost,
      consumed
    });
  }

  return {
    method,
    rows,
    receivedQuantity,
    receivedValue,
    issuedQuantity,
    costOfSales,
    writeDownTotal,
    closingQuantity: receivedQuantity - issuedQuantity,
    // Closing value is derived from the flows rather than accumulated, so
    // conservation holds by construction under either formula — including
    // after a write-down, which removes value without removing units.
    closingValue: r2(receivedValue - costOfSales - writeDownTotal),
    findings,
    postable: findings.length === 0
  };
}

/**
 * Value the same history both ways.
 *
 * Called by the preview, so the comparison on screen costs one function
 * rather than a second implementation that could drift from the first.
 */
export function computeBothMethods(
  movements: StockMovement[]
): Record<CostingMethod, StockValuation> {
  return {
    FIFO: computeStockCard(movements, 'FIFO'),
    AVCO: computeStockCard(movements, 'AVCO')
  };
}

/**
 * The card's date policy, enforced at the door: a movement may not be
 * dated before entries already on it.
 *
 * The card is read in sequence and FIFO cannot be reconstructed from a
 * set, so the order movements are recorded in IS the order they are
 * valued in. Allowing a backdated movement would append it after the
 * issues it should have preceded and cost them against stock that was
 * not there yet — the journals already posted and a re-run of the card
 * would then disagree, and the disagreement would be invisible. Refusing
 * is the honest answer for a teaching ledger: the message names both
 * dates and the way out (record on or after the latest, or reverse the
 * later journals and re-enter in order), so the sequence is learned as
 * accounting rather than as form validation.
 *
 * Same-day movements are allowed — the position breaks the tie, which is
 * how a real stock card treats goods that arrive together.
 *
 * Returns the refusal, or null when the movement belongs on the card as
 * dated.
 */
export function dateOrderRefusal(movements: StockMovement[], date: string, label: string): string | null {
  let latest = '';
  for (const movement of movements) if (movement.date > latest) latest = movement.date;
  if (!latest || date >= latest) return null;
  return (
    `${label} is dated ${date}, but the latest movement on the stock card is dated ${latest}. ` +
    'The card runs in date order because issues are valued chronologically (IAS 2), so entering ' +
    `this now would restate the entries already posted after ${latest}. Record it on or after ` +
    `${latest}, or reverse the later journals first and re-enter them in order.`
  );
}

/** Receipt into stores: stock in, supplier owed. */
export function buildReceiptJournal(movement: StockMovement): StockJournalLine[] {
  const value = r2(movement.quantity * (movement.unitCost ?? 0));
  if (value <= 0) return [];
  return [
    { accountCode: ACCT.INVENTORY, debit: value, credit: 0 },
    { accountCode: ACCT.PAYABLES, debit: 0, credit: value }
  ];
}

/**
 * Issue out of stores: the cost leaves the balance sheet and becomes an
 * expense of the period. This is the entry that makes inventory an
 * estimate — the goods were sold for their selling price, but they leave
 * at what they cost.
 */
export function buildIssueJournal(cost: number): StockJournalLine[] {
  const amount = r2(cost);
  if (amount <= 0) return [];
  return [
    { accountCode: ACCT.COST_OF_SALES, debit: amount, credit: 0 },
    { accountCode: ACCT.INVENTORY, debit: 0, credit: amount }
  ];
}

/**
 * IAS 2 measures at the lower of cost and net realisable value.
 *
 * The asymmetry is the standard: a write-down is recognised because the
 * loss has happened, but a recovery of a previous write-down is not — the
 * stock is not worth more than it cost, it is merely no longer as bad as
 * we thought.
 */
export function inventoryWriteDown(closingValue: number, nrv: number): number {
  // An NRV of zero is a measurement, not the absence of one: stock that
  // cannot be sold for anything is written down to nothing, and that full
  // impairment is the whole of the entry. Only a negative NRV is refused,
  // since it would ask for a write-down larger than the carrying amount.
  if (!(closingValue > 0) || !(nrv >= 0)) return 0;
  return r2(Math.max(0, closingValue - nrv));
}

/**
 * The write-down entry itself. Takes the amount rather than a cost and an
 * NRV, because the caller has already had to decide that figure in order to
 * record the movement — passing both would let the two disagree.
 */
export function buildWriteDownJournal(amount: number): StockJournalLine[] {
  const value = r2(amount);
  if (!(value > 0)) return [];
  return [
    { accountCode: ACCT.IMPAIRMENT_EXPENSE, debit: value, credit: 0 },
    { accountCode: ACCT.INVENTORY, debit: 0, credit: value }
  ];
}

export const COSTING_LABELS: Record<CostingMethod, string> = {
  FIFO: 'FIFO (first in, first out)',
  AVCO: 'Weighted average cost'
};

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  RECEIPT: 'Receipt',
  ISSUE: 'Issue',
  WRITE_DOWN: 'Write-down'
};
