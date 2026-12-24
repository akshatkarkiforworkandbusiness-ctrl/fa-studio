/**
 * Purchase to pay: raise the order, receive the goods, check the invoice.
 *
 * The control this module exists to teach is the one that stops a business
 * paying for something it never got. Three documents have to agree before
 * money leaves:
 *
 *   purchase order    what we said we would buy, at what price
 *   goods received    what actually arrived
 *   supplier invoice  what we are being asked to pay for it
 *
 * Two rules decide everything, and both are the ones an accounts-payable
 * clerk applies by hand:
 *
 * 1. **The bill must match what was received, not what was ordered.** A
 *    short delivery is a supplier problem; paying the full order anyway is
 *    your problem. So a partial receipt is *postable* — you owe for what
 *    arrived — while anything billed above that is not.
 *
 * 2. **The price must match the order.** Quantity agreed at the wrong
 *    price is still a difference, because the order is where the price was
 *    agreed.
 *
 * Granularity, stated plainly: the order and the receipt are compared line
 * by line, because both carry quantities. The invoice leg is compared line
 * by line too — the student keys what was billed against each order line
 * when they enter the bill, which is what an AP clerk does — and the total
 * that produces is what posts to the ledger.
 *
 * Everything here is a pure function of the three documents, so a match can
 * be asserted without a database, a browser or a network.
 */
import { r2 } from './period-end';

export interface PurchaseOrderLine {
  description: string;
  /** Units ordered. */
  quantity: number;
  /** Agreed price per unit, net of tax. */
  unitPrice: number;
  /** Units actually delivered. Zero until a goods received note is raised. */
  quantityReceived: number;
}

/**
 * Where an order has got to.
 *
 * Only three states are *stored*, because only three are facts about the
 * order: it was raised, goods arrived against it, the bill was posted.
 * Whether the three documents currently agree is not a fact about the
 * order — it is a verdict about a set of figures, and it changes every
 * time a line is edited. That lives on `ThreeWayMatch` instead, so a
 * reloaded order cannot claim to be "matched" when nobody has looked.
 */
export type PurchaseOrderStatus =
  /** Raised; nothing has arrived. */
  | 'ORDERED'
  /** Goods in; no supplier invoice posted yet. */
  | 'RECEIVED'
  /** Bill posted to the ledger. */
  | 'POSTED';

export interface PurchaseOrder {
  id: string;
  number: string;
  supplier: string;
  issueDate: string;
  /** Set when goods arrive. */
  grnNumber: string | null;
  grnDate: string | null;
  /** Set once the supplier invoice has been matched to this order. */
  invoiceNumber: string | null;
  status: PurchaseOrderStatus;
  lines: PurchaseOrderLine[];
}

/** What the supplier says it billed us, keyed against each order line. */
export interface BilledLine {
  description: string;
  quantity: number;
  unitPrice: number;
}

export type MatchVerdict =
  /** Billed quantity and price agree with what arrived. */
  | 'MATCHED'
  /** Agrees with the receipt, but fewer units arrived than were ordered. */
  | 'RECEIPT_SHORT'
  /** No goods received note yet — there is nothing to bill against. */
  | 'NOTHING_RECEIVED'
  /** Billed quantity differs from what arrived. */
  | 'QUANTITY_VARIANCE'
  /** Billed unit price differs from the price on the order. */
  | 'PRICE_VARIANCE'
  /** Billed more in value than the goods delivered are worth. */
  | 'OVER_BILLED';

export interface MatchLine {
  description: string;
  quantityOrdered: number;
  quantityReceived: number;
  quantityBilled: number;
  unitPrice: number;
  billedUnitPrice: number;
  orderedValue: number;
  receivedValue: number;
  billedValue: number;
  /** What arrived short of the order — negative when extra arrived. */
  receiptVariance: number;
  /** What we are billed for beyond what arrived. */
  overBilling: number;
}

export interface ThreeWayMatch {
  /** Headline verdict. Every difference also appears in `findings`. */
  status: MatchVerdict;
  /** True only when the entry is allowed to reach the ledger. */
  postable: boolean;
  lines: MatchLine[];
  orderedTotal: number;
  receivedTotal: number;
  billedTotal: number;
  /** billed less received: the money the invoice is asking for that no goods back. */
  difference: number;
  /** One sentence per difference, named with the line it belongs to. */
  findings: string[];
}

export function purchaseOrderValue(order: PurchaseOrder): number {
  return r2(order.lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0));
}

export function receiptValue(order: PurchaseOrder): number {
  return r2(order.lines.reduce((sum, l) => sum + l.quantityReceived * l.unitPrice, 0));
}

export function hasReceipt(order: PurchaseOrder): boolean {
  return order.lines.some(l => l.quantityReceived > 0);
}

/**
 * Build an order. Quantities and prices are normalised here rather than at
 * each call site, because a match that compares `4.000000000000001` to `4`
 * teaches the student to distrust the tool.
 */
export function createPurchaseOrder(input: {
  id: string;
  number: string;
  supplier: string;
  issueDate: string;
  lines: Array<{ description: string; quantity: number; unitPrice: number }>;
}): PurchaseOrder {
  return {
    id: input.id,
    number: input.number,
    supplier: input.supplier,
    issueDate: input.issueDate,
    grnNumber: null,
    grnDate: null,
    invoiceNumber: null,
    status: 'ORDERED',
    lines: input.lines.map(l => ({
      description: l.description.trim(),
      quantity: r2(l.quantity),
      unitPrice: r2(l.unitPrice),
      quantityReceived: 0
    }))
  };
}

/**
 * Record what arrived, one quantity per ordered line.
 *
 * A short or over delivery is recorded as it happened rather than being
 * forced to match the order — the whole point of the receipt is that it is
 * an independent observation of what turned up.
 */
export function recordReceipt(
  order: PurchaseOrder,
  quantities: number[],
  receipt: { grnNumber: string; grnDate: string }
): PurchaseOrder {
  return {
    ...order,
    grnNumber: receipt.grnNumber,
    grnDate: receipt.grnDate,
    status: 'RECEIVED',
    lines: order.lines.map((line, i) => ({
      ...line,
      quantityReceived: r2(Math.max(0, quantities[i] ?? 0))
    }))
  };
}

const money = (n: number) =>
  Number.isInteger(n)
    ? `$${n.toLocaleString('en-US')}`
    : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Compare the three documents.
 *
 * `billed` is aligned to the order's lines by position — the form renders
 * one row per ordered line, so a missing entry bills nothing, which is
 * itself the honest answer for a line the supplier did not charge for.
 */
export function buildThreeWayMatch(order: PurchaseOrder, billed: BilledLine[]): ThreeWayMatch {
  const lines: MatchLine[] = order.lines.map((line, i) => {
    const b = billed[i] ?? { description: line.description, quantity: 0, unitPrice: 0 };
    const billedQty = r2(b.quantity);
    const billedPrice = r2(b.unitPrice);

    const orderedValue = r2(line.quantity * line.unitPrice);
    const receivedValue = r2(line.quantityReceived * line.unitPrice);
    const billedValue = r2(billedQty * billedPrice);

    return {
      description: line.description,
      quantityOrdered: line.quantity,
      quantityReceived: line.quantityReceived,
      quantityBilled: billedQty,
      unitPrice: line.unitPrice,
      billedUnitPrice: billedPrice,
      orderedValue,
      receivedValue,
      billedValue,
      receiptVariance: r2(line.quantityReceived - line.quantity),
      overBilling: r2(Math.max(0, billedValue - receivedValue))
    };
  });

  const orderedTotal = r2(lines.reduce((s, l) => s + l.orderedValue, 0));
  const receivedTotal = r2(lines.reduce((s, l) => s + l.receivedValue, 0));
  const billedTotal = r2(lines.reduce((s, l) => s + l.billedValue, 0));
  const difference = r2(billedTotal - receivedTotal);

  const findings: string[] = [];
  const anyReceipt = hasReceipt(order);

  if (!anyReceipt) {
    findings.push('No goods have been recorded against this order, so there is nothing to bill.');
  }

  const qtyDifferences = lines.filter(l => l.quantityBilled !== l.quantityReceived);
  const priceDifferences = lines.filter(
    l => l.quantityBilled > 0 && l.billedUnitPrice !== l.unitPrice
  );
  const shortDeliveries = lines.filter(l => l.receiptVariance < 0);
  const excessDeliveries = lines.filter(l => l.receiptVariance > 0);

  for (const l of qtyDifferences) {
    const direction = l.quantityBilled > l.quantityReceived ? 'billed' : 'short on the bill';
    findings.push(
      `${l.description}: ${l.quantityBilled} billed against ${l.quantityReceived} received ` +
        `(${direction} by ${r2(Math.abs(l.quantityBilled - l.quantityReceived))}).`
    );
  }

  for (const l of priceDifferences) {
    findings.push(
      `${l.description}: billed at ${money(l.billedUnitPrice)} against the ordered ` +
        `${money(l.unitPrice)}.`
    );
  }

  for (const l of shortDeliveries) {
    findings.push(
      `${l.description}: ${r2(Math.abs(l.receiptVariance))} short of the ` +
        `${l.quantityOrdered} ordered — a delivery difference, not a billing one.`
    );
  }

  for (const l of excessDeliveries) {
    findings.push(
      `${l.description}: ${l.receiptVariance} more arrived than the ${l.quantityOrdered} ordered.`
    );
  }

  if (anyReceipt && difference > 0) {
    findings.push(
      `The invoice asks for ${money(billedTotal)} against ${money(receivedTotal)} of goods ` +
        `actually received — ${money(difference)} more than the delivery supports.`
    );
  }

  // Worst-first, and the order matters: a quantity billed above what
  // arrived is over-billing whatever else is wrong, while a price
  // difference only counts once the quantities agree — otherwise a short
  // delivery billed at the right price would be reported as a price
  // problem, which it is not.
  let status: MatchVerdict;
  if (!anyReceipt) status = 'NOTHING_RECEIVED';
  else if (qtyDifferences.some(l => l.quantityBilled > l.quantityReceived)) status = 'OVER_BILLED';
  else if (qtyDifferences.length > 0) status = 'QUANTITY_VARIANCE';
  else if (priceDifferences.length > 0) status = 'PRICE_VARIANCE';
  else if (shortDeliveries.length > 0 || excessDeliveries.length > 0) status = 'RECEIPT_SHORT';
  else status = 'MATCHED';

  const postable = status === 'MATCHED' || status === 'RECEIPT_SHORT';

  return {
    status,
    postable,
    lines,
    orderedTotal,
    receivedTotal,
    billedTotal,
    difference,
    findings
  };
}

export const MATCH_LABELS: Record<MatchVerdict, string> = {
  MATCHED: 'Three-way match passed',
  RECEIPT_SHORT: 'Agrees with the receipt — partial delivery',
  NOTHING_RECEIVED: 'Nothing received yet',
  QUANTITY_VARIANCE: 'Quantity difference',
  PRICE_VARIANCE: 'Price difference',
  OVER_BILLED: 'Over-billed'
};

export const STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  ORDERED: 'Ordered',
  RECEIVED: 'Received',
  POSTED: 'Posted'
};
