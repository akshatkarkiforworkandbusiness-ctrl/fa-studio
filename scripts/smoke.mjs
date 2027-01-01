/**
 * API contract checks against a running server.
 * Run: node scripts/smoke.mjs   (server must be up on :3000)
 *
 * Every expectation below FAILS the process if it is not met, so CI can
 * actually gate on this step rather than just printing statuses.
 */
const BASE = 'http://localhost:3000';
let failures = 0;

function check(label, actual, expected) {
  const ok = String(actual) === String(expected);
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} -> ${actual}${ok ? '' : ` (expected ${expected})`}`);
}

async function main() {
  const email = `node-${Date.now()}@example.com`;

  const reg = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Node Verify', email, password: 'password123' })
  });
  check('register', reg.status, 201);

  const setCookie = reg.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  check('cookie Secure', setCookie.includes('Secure'), 'true');
  check('cookie HttpOnly', setCookie.includes('HttpOnly'), 'true');

  // F-18: production-like deploys carry no shared demo account — the
  // seed that would create one is flag-gated and CI never sets the flag,
  // so the known credentials from the README must not sign in here.
  const demo = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@fastudio.app', password: 'fastudio2025' })
  });
  check('demo account absent', demo.status, 401);

  const H = { Cookie: cookie };

  const coRes = await fetch(`${BASE}/api/companies`, { headers: H });
  const { companies } = await coRes.json();
  const c = companies[0];
  check('companies', coRes.status, 200);
  check('company seeded', !!c?.accounts?.length, 'true');

  // Prisma Decimal must serialise to a plain number, not a string.
  const amt = c.bankTransactions[0].amount;
  const opening = c.accounts[0].openingDr;
  check('bank.amount is number', typeof amt, 'number');
  check('openingDr is number', typeof opening, 'number');

  const cid = c.id;
  // The single-company route wraps the payload; re-reading after a write is
  // how these checks observe what actually reached the database.
  const readCompany = async () =>
    (await (await fetch(`${BASE}/api/companies/${cid}`, { headers: H })).json()).company;
  const post = (path, body) => fetch(`${BASE}/api/companies/${cid}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...H }, body: JSON.stringify(body)
  }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));

  // The scenario baseline, taken before anything has been posted. Reset is
  // measured against this rather than against the state at the time, since
  // the point of a reset is to land back here after every module has added
  // to the workspace.
  const fresh = await readCompany();
  const baseline = {
    invoices: fresh.invoices.length,
    bankTransactions: fresh.bankTransactions.length,
    fixedAssets: fresh.fixedAssets.length,
    movements: fresh.movements.length
  };

  // The opening stock has to be on the card, because the opening debit is
  // in account 1220 — the two records either start in agreement or every
  // later receipt moves one of them alone. Measured before any activity,
  // which is the only moment the two can be compared cleanly.
  const invAccount = fresh.accounts.find(a => a.code === '1220');
  const cardOpening = fresh.movements.reduce(
    (sum, m) => sum + (m.type === 'RECEIPT' ? Number(m.quantity) * Number(m.unitCost) : 0),
    0
  );
  check('opening stock on the card ties to account 1220', cardOpening, Number(invAccount?.openingDr ?? 0));

  // 1. Journals must reject account codes that are not on the chart.
  const ghost = await post('/journals', { reference: 'G', date: '2025-12-31', description: 'x',
    lines: [{ accountCode: '9999-NOPE', debit: 500, credit: 0 }, { accountCode: '2130', debit: 0, credit: 500 }] });
  check('ghost account rejected', ghost.status, 400);

  // 2. A bank line must not settle against a document of a different amount.
  const tx = c.bankTransactions.find(t => t.amount > 0);
  const doc = c.invoices.find(d => Math.abs(Math.abs(d.totalAmount) - Math.abs(tx.amount)) >= 0.005);
  if (tx && doc) {
    const mm = await post('/bank-feed', { bankTxId: tx.id, mode: 'MATCH_DOC', docId: doc.id });
    check('amount mismatch rejected', mm.status, 400);
  } else {
    check('amount mismatch pair present', false, true);
  }

  // 3. Depreciation can only be charged once per asset per year.
  const a = c.fixedAssets[0].id;
  const d1 = await post('/assets', { assetId: a, fiscalYear: 2025 });
  const d2 = await post('/assets', { assetId: a, fiscalYear: 2025 });
  check('dep #1', d1.status, 200);
  check('dep #2 rejected', d2.status, 409);

  // 4. A correct-amount match still works, and the SAME line cannot be
  //    reconciled twice afterwards (it is already RECONCILED).
  const txOk = c.bankTransactions.find(t => t.amount > 0);
  const docOk = c.invoices.find(d => d.type === 'INVOICE' && Math.abs(Math.abs(d.totalAmount) - Math.abs(txOk.amount)) < 0.005);
  if (txOk && docOk) {
    const ok = await post('/bank-feed', { bankTxId: txOk.id, mode: 'MATCH_DOC', docId: docOk.id });
    check('valid match', ok.status, 200);

    const again = await post('/bank-feed', { bankTxId: txOk.id, mode: 'MATCH_DOC', docId: docOk.id });
    check('second reconcile rejected', again.status, 409);
  } else {
    check('exact bank/doc pair present', false, true);
  }

  // 5. Purchase cycle. An order posts nothing, a short delivery is receivable,
  //    an over-billed invoice is refused, and the posted bill is struck from
  //    what ARRIVED rather than what was ordered.
  const billAccount =
    c.accounts.find(a => a.code === '1220') ?? c.accounts.find(a => a.category === 'Expense');
  check('bill account present', !!billAccount, 'true');

  // Taken from a fresh read rather than the payload fetched at the top:
  // depreciation and the bank-feed match both post journals of their own
  // between the two, so comparing against the original count would fail an
  // order that genuinely posted nothing.
  const beforeOrder = await readCompany();
  const journalsBefore = beforeOrder.journals.length;
  const ordered = [
    { description: 'Steel casing', quantity: 10, unitPrice: 50 },
    { description: 'Copper wire', quantity: 20, unitPrice: 12.5 }
  ];

  const po = await post('/purchase-orders', {
    action: 'create',
    number: `PO-${Date.now().toString().slice(-6)}`,
    supplier: 'Northgate Metals',
    issueDate: '2025-12-01',
    lines: ordered
  });
  check('order raised', po.status, 201);
  check('order starts ORDERED', po.body?.status, 'ORDERED');

  // A purchase order is a commitment, not a transaction: nothing has been
  // bought, received or invoiced yet, so the ledger must not have moved.
  const afterOrder = await readCompany();
  check('order posts no journal', afterOrder.journals.length, journalsBefore);

  // Nothing has arrived, so there is nothing to bill against.
  const tooEarly = await post('/purchase-orders', {
    action: 'post', orderId: po.body.id, invoiceNumber: 'BILL-EARLY',
    issueDate: '2025-12-08', dueDate: '2026-01-07', billed: ordered,
    taxRate: 0, accountCode: billAccount.code
  });
  check('billing before receipt refused', tooEarly.status, 409);
  check('refusal says nothing arrived',
    String(tooEarly.body?.error ?? '').includes('received against this order'), 'true');

  // 6 of 10 Steel casing arrive; Copper wire is complete.
  const rcv = await post('/purchase-orders', {
    action: 'receive', orderId: po.body.id, grnNumber: 'GRN-4401', grnDate: '2025-12-08',
    quantities: [6, 20]
  });
  check('receipt recorded', rcv.status, 201);
  check('receipt sets status', rcv.body?.status, 'RECEIVED');
  check('receipt holds a GRN', !!rcv.body?.grnNumber, 'true');

  // The supplier bills for everything ordered. The match is re-run here, so
  // a script that skips the browser still cannot get it past the control.
  const over = await post('/purchase-orders', {
    action: 'post', orderId: po.body.id, invoiceNumber: 'BILL-OVER',
    issueDate: '2025-12-08', dueDate: '2026-01-07', billed: ordered,
    taxRate: 0, accountCode: billAccount.code
  });
  check('over-billed invoice refused', over.status, 409);
  check('refusal names the line', String(over.body?.error ?? '').includes('Steel casing'), 'true');

  // Bill for what arrived: 6x50 + 20x12.50 = 550, against the ordered 750.
  const okBill = await post('/purchase-orders', {
    action: 'post', orderId: po.body.id, invoiceNumber: 'BILL-PO-OK',
    issueDate: '2025-12-08', dueDate: '2026-01-07',
    billed: [
      { description: 'Steel casing', quantity: 6, unitPrice: 50 },
      { description: 'Copper wire', quantity: 20, unitPrice: 12.5 }
    ],
    taxRate: 0, accountCode: billAccount.code
  });
  check('matching bill posts', okBill.status, 201);

  const afterPost = await readCompany();
  const posted = afterPost.purchaseOrders.find(o => o.id === po.body.id);
  check('order marked POSTED', posted?.status, 'POSTED');
  const bill = afterPost.invoices.find(d => d.number === 'BILL-PO-OK');
  check('bill struck at received value', bill?.netAmount, 550);

  // 6. A credit note must carry the number of the invoice it reverses, both
  //    on the document and in the journal narrative, or it cannot be traced
  //    back to the sale it is undoing.
  const sale = c.invoices.find(d => d.type === 'INVOICE');
  check('seeded sale to credit', !!sale, 'true');
  if (!sale) throw new Error('no seeded sales invoice to credit');
  const noteNumber = `CN-${Date.now().toString().slice(-6)}`;
  const note = await post('/invoices', {
    type: 'CREDIT_NOTE', number: noteNumber, counterparty: sale.counterparty,
    issueDate: '2025-12-20', dueDate: '2025-12-20',
    netAmount: 1000, taxRate: 0, accountCode: '4000', againstNumber: sale.number
  });
  check('credit note posts', note.status, 201);
  check('credit note stores the link', note.body?.invoice?.againstNumber, sale.number);

  const afterNote = await readCompany();
  const stored = afterNote.invoices.find(d => d.number === noteNumber);
  check('link survives a round trip', stored?.againstNumber, sale.number);
  const noteJournal = afterNote.journals.find(j => j.reference === noteNumber);
  check('journal narrative names the invoice',
    String(noteJournal?.description ?? '').includes(`(against ${sale.number})`), 'true');

  // 7. Payroll. Gross, net and cost are three different figures; the
  //    withholding is a liability of its own; and settling the run in two
  //    independent steps leaves nothing outstanding at the end.
  const empRes = await post('/payroll', {
    action: 'save-employee',
    name: 'Priya Nair', role: 'Finance Assistant',
    annualSalary: 60000, pensionPct: 5, employerPensionPct: 5
  });
  check('employee added', empRes.status, 201);
  const empId = empRes.body?.id;
  check('employee has an id', !!empId, 'true');

  const beforeRun = await readCompany();
  const payrollJournalsBefore = beforeRun.journals.length;

  const runRes = await post('/payroll', {
    action: 'post', periodStart: '2025-12-01', periodEnd: '2025-12-31',
    payDate: '2025-12-31', periodsPerYear: 12
  });
  check('payroll posts', runRes.status, 201);
  check('run number issued', runRes.body?.run?.number, 'PAY-0001');

  const afterRun = await readCompany();
  check('payroll posts one journal', afterRun.journals.length, payrollJournalsBefore + 1);

  const prun = afterRun.payrollRuns.find(r => r.number === 'PAY-0001');
  check('run is in the register', !!prun, 'true');
  const pline = prun?.lines?.[0];
  check('payslip carries gross', (pline?.grossPay ?? 0) > 0, 'true');
  check('net sits below gross', (pline?.netPay ?? 0) < (pline?.grossPay ?? 0), 'true');
  check('cost sits above gross', (pline?.employerCost ?? 0) > (pline?.grossPay ?? 0), 'true');

  // The journal must balance, and its debits are the employer cost — not
  // gross pay, which is the figure the employee is paid rather than the
  // figure the period costs.
  const pj = afterRun.journals.find(j => j.reference === 'PAY-0001');
  const pjDr = (pj?.lines ?? []).reduce((s, l) => s + Number(l.debit), 0);
  const pjCr = (pj?.lines ?? []).reduce((s, l) => s + Number(l.credit), 0);
  check('payroll journal balances', Math.round(pjDr * 100), Math.round(pjCr * 100));
  check('journal debits the employer cost',
    Math.round(pjDr * 100), Math.round(Number(pline?.employerCost ?? 0) * 100));

  // Paying a period twice would double that month's expense.
  const dup = await post('/payroll', {
    action: 'post', periodStart: '2025-12-01', periodEnd: '2025-12-31',
    payDate: '2025-12-31', periodsPerYear: 12
  });
  check('duplicate period refused', dup.status, 409);

  // Paying the staff settles net pay and nothing else: the tax withheld
  // from them is still owed to the revenue authority.
  const payRes = await post('/payroll', { action: 'pay', runId: prun.id, date: '2025-12-31' });
  check('net pay settles', payRes.status, 201);
  const afterPay = await readCompany();
  const paidRun = afterPay.payrollRuns.find(r => r.id === prun.id);
  check('run records the payment', !!paidRun?.paidDate, 'true');
  check('withholding still outstanding', paidRun?.remittedDate ?? null, null);

  const remitRes = await post('/payroll', { action: 'remit', runId: prun.id, date: '2026-01-15' });
  check('withholding remits', remitRes.status, 201);

  const settled = await readCompany();
  const finalRun = settled.payrollRuns.find(r => r.id === prun.id);
  check('run fully settled', !!finalRun?.paidDate && !!finalRun?.remittedDate, 'true');

  // Net every payroll entry against its account: every liability the run
  // created must be nil, and the cash that left must be the run's cost.
  const netBy = {};
  for (const j of settled.journals.filter(j => j.reference === 'PAY-0001')) {
    for (const l of j.lines) {
      netBy[l.accountCode] = (netBy[l.accountCode] ?? 0) + Number(l.debit) - Number(l.credit);
    }
  }
  for (const code of ['2140', '2150', '2160', '2170', '2180']) {
    check(`payable ${code} cleared`, Math.round((netBy[code] ?? 0) * 100), 0);
  }
  check('cash out equals the employer cost',
    Math.round(-(netBy['1200'] ?? 0) * 100), Math.round(Number(pline?.employerCost ?? 0) * 100));

  // Changing a salary must not restate a payslip already issued.
  const editRes = await post('/payroll', {
    action: 'save-employee', id: empId,
    name: 'Priya Nair', role: 'Finance Assistant',
    annualSalary: 90000, pensionPct: 5, employerPensionPct: 5
  });
  check('employee edited', editRes.status, 201);
  const afterEdit = await readCompany();
  check('register rate changed',
    Number(afterEdit.employees.find(e => e.id === empId)?.annualSalary ?? 0), 90000);
  const unchanged = afterEdit.payrollRuns.find(r => r.id === prun.id)?.lines?.[0];
  check('issued payslip not restated', Number(unchanged?.grossPay ?? 0), pline?.grossPay);

  // 8. IAS 2: the cost formula, the stock card, and lower of cost and NRV.
  const inv = (action, extra = {}) => post('/inventory', { action, ...extra });

  // The formula is free to change while nothing has been valued under it —
  // a receipt costs what the supplier charged whichever formula is in force.
  const pol1 = await inv('set-policy', { method: 'AVCO' });
  check('policy settable before an issue', pol1.status, 201);
  const polBack = await inv('set-policy', { method: 'FIFO' });
  check('policy switched back', polBack.status, 201);
  check('policy stored', (await readCompany()).inventoryPolicy, 'FIFO');

  const r1 = await inv('record', {
    date: '2025-06-01', type: 'RECEIPT', reference: 'GRN-1041', quantity: 100, unitCost: 10
  });
  check('first receipt posts', r1.status, 201);
  // The opening layer holds position 0 and posts no journal, so the first
  // receipt is the second position on the card.
  check('first receipt journal issued', r1.body?.journalRef, 'STK-0002');

  const r2 = await inv('record', {
    date: '2025-07-01', type: 'RECEIPT', reference: 'GRN-1042', quantity: 50, unitCost: 12
  });
  check('second receipt posts', r2.status, 201);

  const afterReceipts = await readCompany();
  check('opening layer and both receipts on the card', afterReceipts.movements.length, 3);
  const receiptJournal = afterReceipts.journals.find(j => j.reference === 'STK-0002');
  const rjDr = (receiptJournal?.lines ?? []).reduce((s, l) => s + Number(l.debit), 0);
  const rjCr = (receiptJournal?.lines ?? []).reduce((s, l) => s + Number(l.credit), 0);
  check('receipt journal balances', Math.round(rjDr * 100), Math.round(rjCr * 100));
  check('receipt debits inventory',
    Number(receiptJournal?.lines?.find(l => l.accountCode === '1220')?.debit ?? 0), 1000);
  check('receipt credits the supplier',
    Number(receiptJournal?.lines?.find(l => l.accountCode === '2100')?.credit ?? 0), 1000);

  const iss = await inv('record', {
    date: '2025-08-01', type: 'ISSUE', reference: 'SO-2207', quantity: 120
  });
  check('issue posts', iss.status, 201);
  check('issue journal issued', iss.body?.journalRef, 'STK-0004');

  const afterIssue = await readCompany();
  const issued = afterIssue.movements.find(m => m.reference === 'SO-2207');
  // 120 @ $10 — the opening layer is the oldest stock, so it leaves first.
  check('issue stores the cost it posted', Number(issued?.cost ?? 0), 1200);
  check('issue records the formula used', issued?.method, 'FIFO');
  const issueJournal = afterIssue.journals.find(j => j.reference === 'STK-0004');
  const ijDr = (issueJournal?.lines ?? []).reduce((s, l) => s + Number(l.debit), 0);
  const ijCr = (issueJournal?.lines ?? []).reduce((s, l) => s + Number(l.credit), 0);
  check('issue journal balances', Math.round(ijDr * 100), Math.round(ijCr * 100));
  check('issue debits cost of sales',
    Number(issueJournal?.lines?.find(l => l.accountCode === '5000')?.debit ?? 0), 1200);
  check('issue credits inventory',
    Number(issueJournal?.lines?.find(l => l.accountCode === '1220')?.credit ?? 0), 1200);

  // An issue beyond the stock on hand must never reach the ledger.
  const overIssue = await inv('record', {
    date: '2025-08-02', type: 'ISSUE', reference: 'SO-2208', quantity: 5000
  });
  check('over-issue refused', overIssue.status, 400);
  check('refusal names the shortage', String(overIssue.body?.error ?? '').includes('only 1450'), 'true');
  check('over-issue did not persist', (await readCompany()).movements.length, 4);

  // Once stock has been valued on the ledger the formula is an accounting
  // policy, and moving it would restate every issue already posted.
  const locked = await inv('set-policy', { method: 'AVCO' });
  check('policy locked after an issue', locked.status, 409);
  check('lock explains IAS 8', String(locked.body?.error ?? '').includes('IAS 8'), 'true');

  // Lower of cost and NRV: FIFO closing stock is $15,800 - $1,200 = $14,600.
  const wd = await inv('write-down', { date: '2025-12-15', reference: 'NRV Dec', nrv: 300 });
  check('write-down posts', wd.status, 201);
  check('write-down strikes the difference', Number(wd.body?.amount ?? 0), 14300);

  const afterWd = await readCompany();
  const wdMov = afterWd.movements.find(m => m.type === 'WRITE_DOWN');
  check('write-down leaves the units alone', Number(wdMov?.quantity ?? 0), 0);
  check('write-down takes value out', Number(wdMov?.cost ?? 0), 14300);
  check('five movements on the card', afterWd.movements.length, 5);

  // The card now carries $300, so the same test has nothing left to charge.
  const again = await inv('write-down', { date: '2025-12-16', reference: 'NRV Dec 2', nrv: 300 });
  check('second NRV test refused', again.status, 400);
  check('nothing left to write down',
    String(again.body?.error ?? '').includes('nothing to write down'), 'true');

  // F-08 / INV-04: the card runs in date order. A movement dated before
  // entries already valued would restate them, so the API refuses it by
  // name instead of appending it out of sequence — which is what keeps
  // FIFO from depending on the order things happened to be typed in.
  const backdated = await inv('record', {
    date: '2025-07-15', type: 'RECEIPT', reference: 'GRN-LATE', quantity: 5, unitCost: 9
  });
  check('backdated movement refused', backdated.status, 400);
  check('refusal states the date policy',
    String(backdated.body?.error ?? '').includes('date order'), 'true');
  check('refusal names the latest entry on the card',
    String(backdated.body?.error ?? '').includes('2025-12-15'), 'true');
  check('backdated movement never reaches the card', (await readCompany()).movements.length, 5);

  // Same-day movements are allowed — the position breaks the tie, which is
  // how goods that arrive together get onto a real stock card. Dated after
  // the write-down already on the card: the date policy holds either way.
  const sameA = await inv('record', {
    date: '2025-12-20', type: 'RECEIPT', reference: 'GRN-TOGETHER-A', quantity: 10, unitCost: 10
  });
  const sameB = await inv('record', {
    date: '2025-12-20', type: 'RECEIPT', reference: 'GRN-TOGETHER-B', quantity: 10, unitCost: 11
  });
  check('first same-day receipt posts', sameA.status, 201);
  check('second same-day receipt posts', sameB.status, 201);
  check('same-day entries take consecutive positions',
    Number(sameA.body?.movement?.position ?? -1) + 1, Number(sameB.body?.movement?.position ?? -99));
  check('same-day entries keep distinct journals',
    Boolean(sameA.body?.journalRef) && sameA.body?.journalRef !== sameB.body?.journalRef, 'true');

  // INV-05: two issues fired together must not both pass the same
  // stock-on-hand test. The company lock serialises them; between them
  // they ask for 1,600 units against 1,470 on the shelf, so exactly one
  // posts — and neither a duplicate position nor a duplicate journal
  // reference is left behind by the pair racing for the same slot.
  const [raceA, raceB] = await Promise.all([
    inv('record', { date: '2025-12-21', type: 'ISSUE', reference: 'SO-RACE-A', quantity: 800 }),
    inv('record', { date: '2025-12-21', type: 'ISSUE', reference: 'SO-RACE-B', quantity: 800 })
  ]);
  check('one concurrent issue wins, the other is refused',
    [raceA.status, raceB.status].sort((a, b) => a - b).join(','), '201,400');
  const afterRace = await readCompany();
  const winners = afterRace.movements.filter(
    m => m.reference === 'SO-RACE-A' || m.reference === 'SO-RACE-B'
  );
  check('exactly one concurrent issue posted', winners.length, 1);
  const held = afterRace.movements.reduce(
    (s, m) => s + (m.type === 'RECEIPT' ? Number(m.quantity) : m.type === 'ISSUE' ? -Number(m.quantity) : 0),
    0
  );
  check('the shelf never goes negative', held >= 0, 'true');
  const stockRefs = afterRace.journals
    .filter(j => String(j.reference).startsWith('STK-'))
    .map(j => j.reference);
  check('no duplicate stock journal references',
    new Set(stockRefs).size, stockRefs.length);
  const positions = afterRace.movements.map(m => m.position);
  check('no duplicate positions on the card',
    new Set(positions).size, positions.length);

  // 9. Supplier statement reconciliation: two independent records of one
  // month, a gap that has to be explained, and traps that only a student
  // checking both lists will rule out.
  const st0 = await (await fetch(`${BASE}/api/companies/${cid}/supplier-statement`, { headers: H })).json();
  check('statement loads', st0.statement?.supplier, 'Harbourline Wholesale Ltd');
  check('statement reference', st0.statement?.reference, 'STM-0001');
  check('both lists come across', (st0.statementLines?.length ?? 0) + (st0.ledgerLines?.length ?? 0), 7);
  check('five candidates offered', st0.candidates?.length, 5);
  // Their printout says $10,050; our day book says $10,350.
  check('statement balance', st0.reconciliation?.statementBalance, 10050);
  check('ledger balance', st0.reconciliation?.ledgerBalance, 10350);
  check('the gap to explain', st0.reconciliation?.difference, -300);
  check('nothing reviewed yet', st0.reconciliation?.pending, 5);
  check('not reconciled yet', st0.reconciliation?.reconciled, false);

  // Which list a candidate belongs on is the judgement being tested, so it
  // must not travel with the payload.
  const candJson = JSON.stringify(st0.candidates ?? []);
  const stLeaks = ['"side"', '"location"', '"kind"'].filter(k => candJson.includes(k));
  check('candidate leak check', stLeaks.length ? `LEAK ${stLeaks}` : 'clean', 'clean');

  const byRef = Object.fromEntries((st0.candidates ?? []).map(c => [c.reference, c.id]));
  const choose = (ref, choice) =>
    post('/supplier-statement', { action: 'choose', candidateId: byRef[ref], choice });

  // Accepting the payment both sides have already agreed double-counts it.
  const trap = await choose('CP-55', 'ADD');
  check('trap accepted', trap.status, 201);
  check('worksheet refuses to foot', trap.body?.reconciliation?.reconciled, false);
  check('gap widened by the trap', trap.body?.reconciliation?.residual, -650);
  check('trap did not reconcile it', !!trap.body?.statement?.reconciledAt, 'false');

  await choose('CP-55', 'IGNORE');
  await choose('INV-998', 'IGNORE');
  await choose('INV-101', 'ADD');
  await choose('CN-12', 'DEDUCT');
  const done = await choose('INV-200', 'DEDUCT');
  check('every candidate reviewed', done.body?.reconciliation?.pending, 0);
  check('two traps ruled out', done.body?.reconciliation?.rejected, 2);
  check('reconciled', done.body?.reconciliation?.reconciled, true);
  check('footed to the penny', done.body?.reconciliation?.residual, 0);
  check('adjusted to their figure', done.body?.reconciliation?.adjustedLedger, 10050);
  check('conclusion recorded', !!done.body?.statement?.reconciledAt, 'true');
  check('three adjustments made', done.body?.reconciliation?.rows?.length, 3);
  // A reconciliation posts nothing — it says what to fix, not how.
  const stJournals = (await readCompany()).journals.filter(j => String(j.description ?? '').includes('Harbourline'));
  check('reconciliation posted no journals', stJournals.length, 0);

  // 10. Document review: a batch of messy supplier documents, released as
  // one only when every decision in it is right.
  const dr0 = await (await fetch(`${BASE}/api/companies/${cid}/document-review`, { headers: H })).json();
  check('batch issued', dr0.documents?.length, 6);
  check('batch starts undecided', dr0.result?.pending, 6);
  check('batch starts unprocessed', dr0.processed, false);

  // The disposition each document requires is the answer. The facts that
  // decide it — date, approval, stock code — travel; the verdict does not.
  const drJson = JSON.stringify(dr0);
  const drLeaks = ['"required"', '"correct"', '"errors"'].filter(k => drJson.includes(k));
  check('review answer leak check', drLeaks.length ? `LEAK ${drLeaks}` : 'clean', 'clean');

  // A batch nothing has been decided on releases nothing.
  const drEmpty = await post('/document-review', { action: 'submit' });
  check('undecided batch refused', drEmpty.body?.processed, false);
  check('undecided batch still open', drEmpty.body?.result?.pending, 6);

  const drById = Object.fromEntries((dr0.documents ?? []).map(d => [d.reference, d.id]));
  const decide = (ref, disposition) =>
    post('/document-review', { action: 'decide', docId: drById[ref], disposition });

  // Work it wrongly first: the document dated 4 January posted as though it
  // belonged to this period, which is the whole cut-off question.
  await decide('HW-4401', 'POST');
  await decide('HW-4402', 'POST');
  await decide('HW-4403', 'POST');
  await decide('HW-4404', 'RETURN');
  await decide('HW-4405', 'POST');
  const drWrong = await decide('HW-4406', 'REJECT');
  check('wrong batch not released', drWrong.body?.processed, false);
  check('one decision wrong', drWrong.body?.result?.wrong, 1);

  const drFindings = (drWrong.body?.result?.findings ?? []).join(' ');
  check('findings name the cut-off', /dated after the year end/.test(drFindings), 'true');
  // Named by error, never by document: finding the date is the work.
  check('findings name no document', /HW-440|2026-01-04/.test(drFindings), 'false');

  // A batch that is wrong posts nothing — not even the five it got right.
  const drEarly = (await readCompany()).journals.filter(j => String(j.description ?? '').includes('Supplier document processed'));
  check('wrong batch posted no journals', drEarly.length, 0);

  // Correct the one that slipped, then release the batch.
  await decide('HW-4403', 'DEFER');
  const drDone = await post('/document-review', { action: 'submit' });
  check('correct batch processed', drDone.body?.processed, true);
  check('findings cleared once right', (drDone.body?.result?.findings ?? []).length, 0);

  const drCompany = await readCompany();
  const drJournals = drCompany.journals.filter(j => String(j.description ?? '').includes('Supplier document processed'));
  check('three documents posted', drJournals.length, 3);
  const drBills = drCompany.invoices.filter(d => d.type === 'BILL' && /^HW-440[125]$/.test(d.number));
  check('three bills recorded', drBills.length, 3);
  // Deferred, returned and rejected documents stay out of the books.
  const drHeld = drCompany.invoices.filter(d => d.type === 'BILL' && /^HW-440[346]$/.test(d.number));
  check('held documents not recorded', drHeld.length, 0);

  // Once processed the batch is fixed: a decision cannot be quietly undone
  // after the ledger has moved.
  const drLocked = await decide('HW-4401', 'DEFER');
  check('processed batch refuses changes', drLocked.status, 409);

  // 11. The exam is a server-owned session (F-12): the server hands out
  // the paper, remembers it, keeps answers while the attempt is live, and
  // grades — and reveals — only what was handed out.
  const examHeaders = { 'Content-Type': 'application/json', ...H };

  // The standalone bank endpoint must still carry no marking key.
  const pq = await (await fetch(`${BASE}/api/exam/questions`)).json();
  const leaks = ['answer', 'expected', 'explanation', 'working'].filter(k => JSON.stringify(pq).includes(`"${k}"`));
  check('exam leak check', leaks.length ? `LEAK ${leaks}` : 'clean', 'clean');

  const startRes = await fetch(`${BASE}/api/exam/start`, { method: 'POST', headers: H });
  const started = await startRes.json();
  const sess = started.session;
  check('the server hands out the paper', startRes.status, 200);
  check('the session carries a server deadline', !!sess?.expiresAt, 'true');
  check('the clock opens at two hours', (sess?.remainingSeconds ?? 0) > 7100 && sess.remainingSeconds <= 7200, 'true');
  check('one question per syllabus topic', (sess?.paper?.sectionA ?? []).length, 35);

  // This is the exact payload the browser receives — no marking key on it.
  const pLeak = ['answer', 'expected', 'explanation', 'working'].filter(k => JSON.stringify(sess?.paper ?? {}).includes(`"${k}"`));
  check('handed-out paper carries no marking key', pLeak.length ? `LEAK ${pLeak}` : 'clean', 'clean');

  // Begin pressed twice must not burn a second paper or reset the clock.
  const beginAgain = await (await fetch(`${BASE}/api/exam/start`, { method: 'POST', headers: H })).json();
  check('a second Begin resumes instead of restarting', beginAgain?.session?.attemptId, sess?.attemptId);

  // Reload: same attempt, same paper, and a remaining time that only
  // counts down — measured by the server, never by the tab.
  const resumed = await (await fetch(`${BASE}/api/exam/session`, { headers: H })).json();
  check('a reload resumes the same attempt', resumed?.session?.attemptId, sess?.attemptId);
  check('resume hands back the same paper', JSON.stringify(resumed?.session?.paper?.sectionA ?? []), JSON.stringify(sess?.paper?.sectionA ?? []));
  check('resume keeps the remaining time', (resumed?.session?.remainingSeconds ?? 0) <= (sess?.remainingSeconds ?? 0), 'true');

  // Answers typed while the attempt is live are saved server-side and
  // come back on reload — that is what makes resume worth having.
  const firstQ = sess.paper.sectionA[0];
  const saveRes = await fetch(`${BASE}/api/exam/answer`, {
    method: 'POST', headers: examHeaders,
    body: JSON.stringify({ answersA: { [firstQ.id]: 0 }, answersB: {} })
  });
  check('answers are saved while the attempt is live', saveRes.status, 200);
  const afterSave = await (await fetch(`${BASE}/api/exam/session`, { headers: H })).json();
  check('saved answers survive a reload', afterSave?.session?.savedAnswers?.answersA?.[firstQ.id], 0);

  const subRes = await fetch(`${BASE}/api/exam/submit`, {
    method: 'POST', headers: examHeaders,
    body: JSON.stringify({ answersA: { [firstQ.id]: 0 }, answersB: {}, paperIds: sess.paper.sectionA.map(q => q.id) })
  });
  const sub = await subRes.json();
  check('exam submit solutions', !!sub.solutions, 'true');
  check('solutions cover exactly the paper', (sub.solutions?.sectionA ?? []).length, 35);
  // Signed in, so the attempt is stored — it is what the re-test queue reads.
  check('exam submit attempt saved', !!sub.attempt, 'true');
  // One answered question is worth either 0 or 2: the mark comes from the
  // handed-out paper alone, not from anywhere else in the bank.
  check('marks come from the paper alone', sub.sectionAScore === 0 || sub.sectionAScore === 2, 'true');

  // The diagnosis aggregates Section A by area. It must account for every
  // question on the paper and must not carry a marking key.
  const areas = sub.diagnosis?.areas ?? [];
  const covered = areas.reduce((n, a) => n + a.total, 0);
  check('diagnosis covers every question', covered, 35);
  check('diagnosis verdicts', areas.every(a => ['SECURE', 'NEEDS_WORK', 'WEAK'].includes(a.verdict)), 'true');
  const dLeaks = ['answer', 'explanation', 'expected', 'working']
    .filter(k => JSON.stringify(sub.diagnosis ?? {}).includes(`"${k}"`));
  check('diagnosis leak check', dLeaks.length ? `LEAK ${dLeaks}` : 'clean', 'clean');

  // That attempt must be readable as a re-test queue: one question answered,
  // so it is either due or proven, and the two must add up.
  const rq = await (await fetch(`${BASE}/api/exam/review`, { headers: H })).json();
  check('review queue signed in', rq.signedIn, 'true');
  check('review queue saw the attempt', rq.queue?.attemptsConsidered, 1);
  check('review queue partitions what was answered', (rq.queue?.total ?? 0) + (rq.queue?.mastered ?? 0), 1);

  // Once the attempt is closed the write window is shut: answers are
  // refused and the paper cannot be handed in a second time.
  const lateSave = await fetch(`${BASE}/api/exam/answer`, {
    method: 'POST', headers: examHeaders,
    body: JSON.stringify({ answersA: { [firstQ.id]: 1 }, answersB: {} })
  });
  check('answers after the attempt closes are refused', lateSave.status, 409);
  const twice = await fetch(`${BASE}/api/exam/submit`, {
    method: 'POST', headers: examHeaders,
    body: JSON.stringify({ answersA: {}, answersB: {}, paperIds: sess.paper.sectionA.map(q => q.id) })
  });
  check('a closed attempt cannot be submitted again', twice.status, 400);

  // 11b. The Work Inbox keeps its own attempt history (F-15): appended
  // per document so first try and final try both stay readable, and a
  // new queue adds rows instead of rewriting old ones. The unfinished
  // document also joins the re-test queue the exam tab shows.
  const workItemId = 'inbox-20250630-0';
  const firstCheck = await post('/inbox-attempts', {
    action: 'attempt',
    itemId: workItemId,
    queueSeed: 20250630,
    topic: 'INVENTORY',
    picked: 'Accrual',
    classificationCorrect: false,
    grade: { status: 'INCORRECT', marksAwarded: 0, marksAvailable: 4, feedback: ['Not yet'] },
    lines: [{ accountCode: '5000', debit: 100, credit: 0 }],
    passed: false
  });
  check('first work attempt recorded', firstCheck.status, 201);
  check('the first try is attempt 1', firstCheck.body?.attempt?.attemptNo, 1);

  const finalCheck = await post('/inbox-attempts', {
    action: 'attempt',
    itemId: workItemId,
    queueSeed: 20250630,
    topic: 'INVENTORY',
    picked: 'Accrual',
    classificationCorrect: false,
    grade: { status: 'CORRECT', marksAwarded: 4, marksAvailable: 4, feedback: [] },
    lines: [
      { accountCode: '5000', debit: 100, credit: 0 },
      { accountCode: '1220', debit: 0, credit: 100 }
    ],
    passed: true
  });
  check('the retry is a new row, not an overwrite', finalCheck.status, 201);
  check('the retry is attempt 2', finalCheck.body?.attempt?.attemptNo, 2);

  const history = await (await fetch(`${BASE}/api/companies/${cid}/inbox-attempts`, { headers: H })).json();
  check('both attempts survive a reload', history.attempts?.length, 2);
  check('first response still available', String(history.attempts?.[0]?.gradeJson ?? '').includes('INCORRECT'), 'true');
  check('final response still available', String(history.attempts?.[1]?.gradeJson ?? '').includes('CORRECT'), 'true');

  // The record links to the entry it became — stamped on the attempt
  // that earned it, never rewriting the first.
  const postedLink = await post('/inbox-attempts', { action: 'posted', itemId: workItemId, reference: 'INBX-SMOKE01' });
  check('posted link recorded', postedLink.status, 201);
  check('the reference lands on the latest attempt', postedLink.body?.attempt?.postedReference, 'INBX-SMOKE01');
  const historyAfterPost = await (await fetch(`${BASE}/api/companies/${cid}/inbox-attempts`, { headers: H })).json();
  check('history grows, never rewrites', historyAfterPost.attempts?.length, 2);
  check('the first attempt keeps its own record', historyAfterPost.attempts?.[0]?.postedReference ?? null, null);

  // A new queue appends its own rows rather than taking the old ones.
  const otherQueue = await post('/inbox-attempts', {
    action: 'attempt',
    itemId: 'inbox-zzz99-0',
    queueSeed: 999999,
    topic: 'ERRORS',
    picked: 'Suspense',
    classificationCorrect: false,
    grade: { status: 'INCORRECT', marksAwarded: 0, marksAvailable: 4, feedback: [] },
    lines: [{ accountCode: '5500', debit: 1, credit: 0 }],
    passed: false
  });
  check('a new queue records its own attempt', otherQueue.status, 201);
  const afterQueue = await (await fetch(`${BASE}/api/companies/${cid}/inbox-attempts`, { headers: H })).json();
  check('the old queue history is not overwritten', afterQueue.attempts?.length, 3);
  check('the old first attempt is still attempt 1', afterQueue.attempts?.[0]?.attemptNo, 1);

  // The re-test queue the exam tab shows now spans both: the posted
  // document has left, the unfinished one has joined.
  const rq2 = await (await fetch(`${BASE}/api/exam/review`, { headers: H })).json();
  const workDue = (rq2.queue?.items ?? []).filter(i => String(i.questionId).includes('inbox-zzz99-0'));
  check('the unfinished document reaches the re-test queue', workDue.length, 1);
  check('it carries its miss count', workDue[0]?.timesMissed, 1);
  check(
    'the posted document has left the queue',
    (rq2.queue?.items ?? []).some(i => String(i.questionId).includes(workItemId)),
    'false'
  );
  check('the queue counts both work documents', (rq2.queue?.total ?? 0) + (rq2.queue?.mastered ?? 0), 3);

  // 12. Posting is atomic: a document never exists without its journal,
  // and a bank line settles exactly once.
  //
  // The duplicate number is the fault injection. The journal write is the
  // one that rejects, so if the document were not inside the same
  // transaction it would already be committed — and the register would
  // hold a receivable that the trial balance had never seen.
  const atomicPayload = {
    type: 'INVOICE', number: 'ATOMIC-1', counterparty: 'Atomic Trading Ltd',
    issueDate: '2025-12-15', dueDate: '2026-01-14',
    netAmount: 100, taxRate: 0, accountCode: '4000'
  };
  check('first post of a number succeeds', (await post('/invoices', atomicPayload)).status, 201);
  check('duplicate number is refused', (await post('/invoices', atomicPayload)).status, 409);

  const atomic = await readCompany();
  check('duplicate left no orphan document', atomic.invoices.filter(d => d.number === 'ATOMIC-1').length, 1);
  check('duplicate left no second journal', atomic.journals.filter(j => j.reference === 'ATOMIC-1').length, 1);

  // Two matches on the same line, at the same moment. The claim only
  // succeeds while the line is still unmatched, so one request wins, one
  // is refused, and exactly one settlement entry exists — decided by the
  // database rather than by the read both of them made first.
  const openLine = atomic.bankTransactions.find(t => t.status === 'UNMATCHED');
  check('an unmatched bank line to race for', !!openLine, 'true');
  if (openLine) {
    const feedBefore = atomic.journals.filter(j => j.sourceType === 'BANK_FEED').length;
    const raceBody = {
      bankTxId: openLine.id,
      mode: 'CREATE_TX',
      accountCode: openLine.amount > 0 ? '4000' : '5000'
    };
    const [win, lose] = await Promise.all([post('/bank-feed', raceBody), post('/bank-feed', raceBody)]);
    check('exactly one match wins the race', [win.status, lose.status].sort().join(','), '200,409');
    const afterRace = await readCompany();
    const feedAfter = afterRace.journals.filter(j => j.sourceType === 'BANK_FEED').length;
    check('the race produced exactly one settlement', feedAfter - feedBefore, 1);
    check('the line ends reconciled', afterRace.bankTransactions.find(t => t.id === openLine.id)?.status, 'RECONCILED');
  }

  // 13. A journal cannot claim a workflow it did not come from. The source
  // type is what the mission evaluator reads, so a client that could set it
  // at will could mark a depreciation task complete by typing an entry and
  // calling it one.
  const beforeForge = await readCompany();
  const depBefore = beforeForge.journals.filter(j => j.sourceType === 'DEPRECIATION').length;
  const forged = await post('/journals', {
    reference: 'FORGED-DEP', date: '2025-12-31', description: 'Not really depreciation',
    sourceType: 'DEPRECIATION',
    lines: [{ accountCode: '5000', debit: 10, credit: 0 }, { accountCode: '1220', debit: 0, credit: 10 }]
  });
  check('a forged source type is refused', forged.status, 400);
  const afterForge = await readCompany();
  check(
    'the refused claim posted nothing',
    afterForge.journals.filter(j => j.sourceType === 'DEPRECIATION').length,
    depBefore
  );

  // The claims that are legitimate still post: the binding is on the
  // reference the domain view chooses, not on the type alone.
  const bound = await post('/journals', {
    reference: 'REV-ATOMIC-P1', date: '2025-12-31', description: 'IFRS 15 revenue recognised',
    sourceType: 'REVENUE',
    lines: [{ accountCode: '1210', debit: 100, credit: 0 }, { accountCode: '4000', debit: 0, credit: 100 }]
  });
  check('a bound source type still posts', bound.status, 201);

  // 13b. Statements sign-off: opening the pack is not a review, a review
  // is a submission, and the sign-off belongs to the numbers it was made
  // against — post anything afterwards and it reopens.
  const srPath = '/statement-review';

  const viewed = await post(srPath, { action: 'view' });
  check('opening the statements is recorded as opened', viewed.status, 201);
  check('opened is not reviewed', viewed.body?.status, 'VIEWED');

  // A submission with nothing in it is refused on every count at once,
  // each line saying what to do — not waved through with a shrug.
  const refused = await post(srPath, {
    action: 'sign-off',
    evidence: {
      checks: { equation: false, captions: false, completeness: false },
      ratioAnswer: 'nothing',
      riskNote: ''
    }
  });
  check('an empty sign-off is refused', refused.status, 400);
  check('the refusal names every gap', (refused.body?.errors ?? []).length >= 5, 'true');

  const evidence = {
    checks: { equation: true, captions: true, completeness: true },
    ratioAnswer: 'profit-to-re',
    riskNote: 'Gross margin fell while revenue rose — worth explaining before the pack goes out.'
  };

  const draft = await post(srPath, { action: 'draft', evidence });
  check('a draft is saved without signing', draft.status, 201);
  check('a draft is not a sign-off', draft.body?.status, 'DRAFTED');

  const signedOff = await post(srPath, { action: 'sign-off', evidence });
  check('a complete sign-off is accepted', signedOff.status, 201);
  check('the sign-off is recorded as signed', signedOff.body?.status, 'SIGNED_OFF');
  check('the sign-off carries a timestamp', !!signedOff.body?.signedOffAt, 'true');
  check('the sign-off names the reviewer', !!signedOff.body?.reviewer, 'true');

  // Reload equivalent: the record comes back from the database with its
  // evidence, not from whatever the tab happened to be holding.
  const afterSignoff = await readCompany();
  check('the sign-off survives a reload', afterSignoff.statementReview?.status, 'SIGNED_OFF');
  check('the evidence survives a reload', afterSignoff.statementReview?.riskNote, evidence.riskNote);

  // Editing the ledger moves the pack, so the sign-off no longer describes
  // anything on screen and the review reopens with the evidence intact.
  const moved = await post('/journals', {
    reference: 'REVIEW-REOPEN',
    date: '2025-12-30',
    description: 'A posting made after sign-off',
    sourceType: 'MANUAL',
    lines: [
      { accountCode: '5500', debit: 10, credit: 0 },
      { accountCode: '1200', debit: 0, credit: 10 }
    ]
  });
  check('a journal can be posted after sign-off', moved.status, 201);

  const afterReviewPost = await readCompany();
  check('posting after sign-off reopens the review', afterReviewPost.statementReview?.status, 'INVALIDATED');

  // 13c. Study progress: the badge is a state machine over evidence, and
  // this is where "Mark Studied" is prevented from becoming "Mastered".
  const progressPost = async body => {
    const r = await fetch(`${BASE}/api/progress`, {
      method: 'POST',
      headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const progressGet = async () =>
    (await fetch(`${BASE}/api/progress`, { headers: H })).json();
  const ias2Row = payload => (payload?.progress ?? []).find(p => p.topicCode === 'IAS 2');

  // LEARN-01: a click with no assessment behind it records Read — never
  // Mastered, whatever the button used to claim.
  const readClick = await progressPost({ action: 'read', topicCode: 'IAS 2' });
  check('marking a standard studied is accepted', readClick.status, 200);
  check('a click without assessment is Read, not Mastered', ias2Row(readClick.body)?.status, 'READ');

  // One correct problem is practice, not mastery: a single hit proves
  // nothing about transfer.
  const firstHit = await progressPost({ action: 'attempt', topic: 'INVENTORY', problemId: 'smoke-p1', correct: true });
  check('one correct variant is Practised, not Mastered', ias2Row(firstHit.body)?.status, 'PRACTISED');

  // A second, different variant clears the threshold.
  const secondHit = await progressPost({ action: 'attempt', topic: 'INVENTORY', problemId: 'smoke-p2', correct: true });
  check('two different variants are Mastered', ias2Row(secondHit.body)?.status, 'MASTERED');
  check('the evidence lists both variants', ias2Row(secondHit.body)?.solvedVariants?.length, 2);

  // Re-entering the same problem is not a second variant.
  const repeatHit = await progressPost({ action: 'attempt', topic: 'INVENTORY', problemId: 'smoke-p2', correct: true });
  check('re-entering one problem stays at one variant', ias2Row(repeatHit.body)?.solvedVariants?.length, 2);

  // A later wrong answer sends the mastered topic back to review and takes
  // the evidence with it, so re-mastering means doing the work again.
  const wrongHit = await progressPost({ action: 'attempt', topic: 'INVENTORY', problemId: 'smoke-p3', correct: false });
  check('a later wrong answer returns the topic to review', ias2Row(wrongHit.body)?.status, 'PRACTISED');
  check('the evidence behind the lost badge is cleared', ias2Row(wrongHit.body)?.solvedVariants?.length, 0);

  // A topic with no simulation earns no standard any credit — the badge
  // for those standards stops at Read rather than inventing practice.
  const errorsHit = await progressPost({ action: 'attempt', topic: 'ERRORS', problemId: 'smoke-e1', correct: true });
  check('an unsimulated topic credits no standard', (errorsHit.body?.progress ?? []).length, 0);

  // The rows come back from the database, not from the request that wrote them.
  const progressReload = await progressGet();
  check('study progress survives a reload', ias2Row(progressReload)?.status, 'PRACTISED');

  // 14. Reset means every operational table, not only the four that existed
  // when it was written. Purchasing, payroll, staff and the stock card came
  // later and were not being cleared — so a reset mid-exercise handed back
  // orders and runs whose journals had just been deleted, every one of them
  // pointing at an entry that no longer existed.
  const reset1 = await fetch(`${BASE}/api/companies/${cid}/reset`, { method: 'POST', headers: H });
  check('reset accepted', reset1.status, 200);

  const clean = await readCompany();
  check('reset clears journals', clean.journals.length, 0);
  check('reset clears purchase orders', clean.purchaseOrders.length, 0);
  check('reset clears employees', clean.employees.length, 0);
  check('reset clears payroll runs', clean.payrollRuns.length, 0);
  // Back to the opening layers and no further: the learner's movements are
  // gone, and the opening stock that account 1220 still carries is on the
  // card again rather than left in the ledger with nothing to value it.
  check('reset restores the opening stock card', clean.movements.length, baseline.movements);
  check('reset restores the seeded invoices', clean.invoices.length, baseline.invoices);
  check('reset restores the seeded bank lines', clean.bankTransactions.length, baseline.bankTransactions);
  check('reset restores the seeded assets', clean.fixedAssets.length, baseline.fixedAssets);
  // The sign-off described the pack that clearing the journals just took
  // away, so it goes with them rather than certifying numbers that are gone.
  check('reset clears the statements sign-off', clean.statementReview ?? null, null);

  // The document batch is provisioned on demand, so clearing it is what
  // makes the next visit start again instead of resuming a half-decided
  // one — section 10 decided every document in it.
  const batch = await (await fetch(`${BASE}/api/companies/${cid}/document-review`, { headers: H })).json();
  check('the batch starts again after reset', batch.result?.decided, 0);
  check('the restarted batch is complete', batch.documents?.length, 6);

  // A second reset lands in the same place: idempotent, not additive.
  await fetch(`${BASE}/api/companies/${cid}/reset`, { method: 'POST', headers: H });
  const clean2 = await readCompany();
  check('a second reset is stable', clean2.invoices.length, baseline.invoices);
  check('a second reset restores the opening card', clean2.movements.length, baseline.movements);

  // 8. Logging out invalidates the session cookie.
  await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: H });
  const after = await fetch(`${BASE}/api/companies`, { headers: H });
  check('after logout', after.status, 401);

  console.log(failures === 0 ? '\nAll smoke checks passed.' : `\n${failures} smoke check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
