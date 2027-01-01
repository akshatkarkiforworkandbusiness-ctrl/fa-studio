/**
 * End-to-end check of the purchase cycle and the credit note.
 *
 * The unit tests prove the match logic and the double entry; this proves the
 * running app actually enforces them. It drives a headless Chrome over the
 * DevTools Protocol through the whole procure-to-pay loop:
 *
 *   raise an order (which posts nothing) -> record a SHORT delivery ->
 *   key an invoice billed for the full order -> the match refuses it and
 *   names the line -> correct it to what arrived -> the block lifts ->
 *   post the bill -> it lands in the register at the RECEIVED value, not
 *   the ordered one -> then issue a credit note against a sales invoice
 *   and confirm it links back and brackets the figure it reverses.
 *
 * Two properties are worth more than the rest: the Post button is disabled
 * while any line disagrees, and the bill carries what arrived rather than
 * what was ordered — the difference between paying for goods and paying for
 * an order.
 *
 * Run: node scripts/purchase-cycle-e2e.mjs   (server must be up on :3000)
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

const CHROME = CHROME_CANDIDATES.find(p => existsSync(p));
const PORT = 9337;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-purchase-'));
  const child = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1600,1400',
      'about:blank'
    ],
    { stdio: 'ignore', detached: false }
  );
  // A loaded runner can take a while to bring Chrome up; 15s was tight.
  for (let i = 0; i < 240; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return { child, profile };
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  // Take the child down before throwing: its handle keeps the event
  // loop alive, so the harness would hang instead of failing the step.
  try {
    child.kill('SIGKILL');
  } catch {
    /* already gone */
  }
  throw new Error('Chrome did not start');
}

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find(t => t.type === 'page');
  if (!page) throw new Error('no page target');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });

  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? 'page evaluation failed');
    }
    return r.result?.value;
  };

  return { send, evaluate, close: () => ws.close() };
}

/** The whole browser-side scenario, run inside the page. */
const SCENARIO = String.raw`
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const report = { steps: [], errors: [] };
  const fail = m => { report.errors.push(m); };

  const click = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const buttons = () => [...document.querySelectorAll('button')];
  const until = async (fn, tries = 80) => { for (let i = 0; i < tries; i++) { const v = fn(); if (v) return v; await sleep(150); } return null; };
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];

  /**
   * Wait for a control, let the render settle, re-resolve it, then click
   * that fresh node. React replaces DOM nodes between renders, and a
   * dispatch on a detached element bubbles to nothing — silently doing
   * nothing at all, which reads as "the form never opened".
   */
  const tap = async (find, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      if (find()) {
        await sleep(150);
        const fresh = find();
        if (fresh) { click(fresh); return fresh; }
      }
      await sleep(150);
    }
    return null;
  };

  // React owns these inputs; assigning .value directly is invisible to it.
  const setVal = (el, v) => {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // --- open the purchase cycle ------------------------------------------
  const nav = await tap(() => buttons().find(b => b.textContent.includes('Purchase Cycle')));
  if (!nav) { fail('Purchase Cycle nav item not found'); return report; }

  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Purchase Cycle')));
  if (!heading) { fail('purchase cycle heading not found'); return report; }
  report.steps.push('opened purchase cycle');

  const empty = await until(() => [...document.querySelectorAll('p')].find(p => p.textContent.includes('No purchase orders yet')));
  if (!empty) fail('the register does not show an empty state');
  report.steps.push('empty register');

  // --- 1. raise an order, two lines -------------------------------------
  const raise = await tap(() => $('[data-testid="raise-order"]'));
  if (!raise) { fail('raise-order button missing'); return report; }

  const supplier = await until(() => $('input[placeholder="e.g. Northgate Metals"]'));
  if (!supplier) { fail('order form did not open'); return report; }
  setVal(supplier, 'Northgate Metals');

  const draftRows = () => $$('input[placeholder="Steel casing"]').map(d => {
    const sibs = [...d.parentElement.children];
    return { desc: d, qty: sibs[1], price: sibs[2] };
  });

  let rows = draftRows();
  if (!rows.length) { fail('order form has no line rows'); return report; }
  setVal(rows[0].desc, 'Steel casing');
  setVal(rows[0].qty, '10');
  setVal(rows[0].price, '50');

  const addLine = await tap(() => buttons().find(b => b.textContent.includes('Add line')));
  if (!addLine) { fail('cannot add a second order line'); return report; }

  rows = draftRows();
  if (rows.length < 2) { fail('adding a line did not work'); return report; }
  setVal(rows[1].desc, 'Copper wire');
  setVal(rows[1].qty, '20');
  setVal(rows[1].price, '12.5');

  const submitOrder = await tap(() => buttons().find(b => b.textContent.includes('Raise order')));
  if (!submitOrder) { fail('raise-order submit button missing'); return report; }

  const panel = await until(() => [...document.querySelectorAll('h3')].find(h =>
    h.textContent.includes('PO-1001') && h.textContent.includes('Northgate Metals')));
  if (!panel) { fail('the order panel did not open after raising'); return report; }
  report.steps.push('order raised');

  // --- 2. an order alone cannot be billed -------------------------------
  const gated = await until(() => [...document.querySelectorAll('p')].find(p =>
    p.textContent.includes('Record the delivery first')));
  if (!gated) fail('billing was not gated before any goods arrived');
  report.steps.push('billing gated until receipt');

  const noBillYet = await until(() => [...document.querySelectorAll('p')].find(p =>
    p.textContent.includes('Nothing has arrived yet')));
  if (!noBillYet) fail('the order does not say there is nothing to bill against');
  report.steps.push('order posts nothing');

  // --- 3. record a SHORT delivery ---------------------------------------
  const receiveBtn = await tap(() => $('[data-testid="record-receipt"]'));
  if (!receiveBtn) { fail('record-receipt button missing'); return report; }

  const qtyInputs = await until(() => $$('input[aria-label^="Received quantity for"]'));
  if (!qtyInputs || qtyInputs.length < 2) { fail('receipt form missing quantity inputs'); return report; }
  setVal(qtyInputs[0], '6');   // 6 of 10 Steel casing arrive
  setVal(qtyInputs[1], '20');  // Copper wire complete

  const submitReceipt = await tap(() => $('[data-testid="record-receipt-submit"]'));
  if (!submitReceipt) { fail('receipt submit button missing'); return report; }

  const grn = await until(() => [...document.querySelectorAll('p')].find(p =>
    p.textContent.includes('Goods received note')));
  if (!grn) { fail('goods received note was not recorded'); return report; }

  const shortFlag = await until(() => [...document.querySelectorAll('li')].find(li =>
    li.textContent.includes('Steel casing') && li.textContent.includes('short')));
  if (!shortFlag) fail('the short delivery is not flagged on the receipt');
  report.steps.push('short delivery recorded');

  // --- 4. an invoice for the full order is refused ----------------------
  const invoiceBtn = await tap(() => $('[data-testid="enter-invoice"]'));
  if (!invoiceBtn) { fail('enter-invoice button missing'); return report; }

  const billedQty = await until(() => $$('input[aria-label^="Billed quantity for"]'));
  if (!billedQty || billedQty.length < 2) { fail('invoice form missing billed quantity inputs'); return report; }

  // The supplier bills for all 10; only 6 arrived.
  setVal(billedQty[0], '10');
  await sleep(400);

  const verdict = await until(() => $('[data-testid="match-verdict"]'));
  if (!verdict) { fail('no match verdict was produced'); return report; }
  report.verdictBlocked = verdict.getAttribute('data-verdict');
  if (report.verdictBlocked !== 'OVER_BILLED') {
    fail('expected OVER_BILLED, got ' + report.verdictBlocked);
  }

  const findings = $('[data-testid="match-findings"]');
  if (!findings) fail('the match listed no findings');
  else {
    report.findings = [...findings.querySelectorAll('li')].map(li => li.textContent);
    if (!report.findings.some(f => f.includes('Steel casing'))) {
      fail('findings do not name the line at fault: ' + report.findings.join(' | '));
    }
    if (!report.findings.some(f => f.includes('never arrived') || f.includes('delivery'))) {
      fail('findings do not explain the over-billing: ' + report.findings.join(' | '));
    }
  }

  const blockedBtn = await until(() => $('[data-testid="post-bill"]'));
  if (!blockedBtn) fail('post button missing while the match fails');
  else {
    report.postBlockedOnVariance = blockedBtn.disabled;
    if (!blockedBtn.disabled) fail('POSTING WAS NOT BLOCKED on an over-billed invoice');
  }
  report.steps.push('over-billing blocked');

  // --- 5. correct it to what arrived, then post -------------------------
  setVal(billedQty[0], '6');
  await sleep(400);

  const fixed = $('[data-testid="match-verdict"]');
  report.verdictAfterFix = fixed ? fixed.getAttribute('data-verdict') : null;
  if (report.verdictAfterFix !== 'RECEIPT_SHORT' && report.verdictAfterFix !== 'MATCHED') {
    fail('correcting the quantity did not clear the block: ' + report.verdictAfterFix);
  }

  const postBtn = await until(() => $('[data-testid="post-bill"]'));
  if (!postBtn) fail('post button missing after correcting');
  else {
    report.postAllowedAfterFix = !postBtn.disabled;
    if (postBtn.disabled) fail('post button still disabled after correcting the invoice');
  }
  report.steps.push('match cleared');

  if (postBtn && !postBtn.disabled) {
    const tapped = await tap(() => $('[data-testid="post-bill"]'));
    if (tapped) {
      const confirmation = await until(() => [...document.querySelectorAll('div')].find(d =>
        d.textContent.includes('posted to the general ledger')));
      if (!confirmation) { fail('posting produced no confirmation'); return report; }
      report.steps.push('bill posted');
    }
  }

  const postedTag = await until(() => $$('[data-testid="purchase-row"] span').find(s =>
    s.textContent.trim() === 'Posted'));
  if (!postedTag) fail('the register does not mark the order as posted');
  else report.steps.push('register shows posted');

  // --- 6. the bill carries what ARRIVED, not what was ordered ------------
  // Ordered 10x$50 + 20x$12.50 = $750. Received 6x$50 + 20x$12.50 = $550.
  // Paying the ordered figure is precisely the mistake the control exists
  // to prevent, so the difference between the two numbers is the test.
  const invoicesNav = await tap(() => buttons().find(b => b.textContent.includes('Invoices & Bills')));
  if (!invoicesNav) { fail('Invoices & Bills nav item not found'); return report; }

  const billRow = await until(() => $$('[data-testid="invoice-row"]').find(tr =>
    tr.textContent.includes('BILL-PO-1001')));
  if (!billRow) { fail('the posted bill is not in the invoice register'); return report; }
  report.billRow = billRow.textContent.replace(/\s+/g, ' ').trim();
  if (!billRow.textContent.includes('$550')) {
    fail('bill total is not the RECEIVED value of $550: ' + report.billRow);
  }
  if (billRow.textContent.includes('$750')) {
    fail('bill was posted for the ordered $750 rather than the received $550');
  }
  report.steps.push('bill registered at the received value');

  // --- 7. strike a credit note against a sales invoice -------------------
  const sourceRow = $$('[data-testid="invoice-row"]').find(tr => tr.textContent.includes('Sales invoice'));
  if (!sourceRow) { fail('no sales invoice to credit'); return report; }
  const creditBtn = await tap(() => sourceRow.querySelector('[data-testid="credit-note"]'));
  if (!creditBtn) { fail('the sales invoice offers no credit note'); return report; }

  const noteForm = await until(() => $('[data-testid="credit-note-form"]'));
  if (!noteForm) { fail('credit note form did not open'); return report; }
  if (!noteForm.textContent.includes('against')) {
    fail('the note does not name the document it reverses');
  }
  report.steps.push('credit note form open');

  const noteSubmit = await tap(() => $('[data-testid="credit-note-submit"]'));
  if (!noteSubmit) { fail('credit note submit missing'); return report; }

  const noteRow = await until(() => $$('[data-testid="invoice-row"]').find(tr =>
    tr.textContent.includes('Credit note') && tr.textContent.includes('vs ')));
  if (!noteRow) { fail('the credit note did not post with a link back to the invoice'); return report; }
  report.noteRow = noteRow.textContent.replace(/\s+/g, ' ').trim();
  report.steps.push('credit note posted and linked');

  // Read the reference from its own span rather than the flattened row text:
  // adjacent cells run together ("INV-2025-401Credit") and swallow the number.
  const vsSpan = [...noteRow.querySelectorAll('span')].find(s => s.textContent.trim().startsWith('vs '));
  const against = vsSpan ? vsSpan.textContent.trim().slice(3).trim() : null;
  const original = against
    ? $$('[data-testid="invoice-row"]').find(tr =>
        tr.textContent.includes(against) && tr.textContent.includes('Sales invoice'))
    : null;
  if (!original) {
    fail('cannot find the invoice the note reverses: ' + (against ?? 'no reference'));
  } else {
    const srcNet = original.querySelectorAll('td')[3].textContent.trim();
    const noteNet = noteRow.querySelectorAll('td')[3].textContent.trim();
    report.credit = { against, srcNet, noteNet };
    if (noteNet !== '(' + srcNet + ')') {
      fail('credit note shows ' + noteNet + ' where the bracketed original is ' + srcNet);
    }
    if (!/\(\$[\d,]+\)/.test(noteNet)) {
      fail('credit note amount is not bracketed: ' + noteNet);
    }
  }

  const creditedTag = await until(() => $$('[data-testid="invoice-row"] span').find(s =>
    /credited/i.test(s.textContent)));
  if (!creditedTag) fail('the credited invoice does not show what was handed back');
  else report.steps.push('original marked as credited');

  return report;
})()
`;

async function main() {
  const { child, profile } = await launchChrome();
  let conn;
  try {
    conn = await connect();
    await conn.send('Page.enable');
    await conn.send('Runtime.enable');
    await conn.send('Page.navigate', { url: `${BASE}/app` });
    await sleep(4000);

    const report = await conn.evaluate(SCENARIO);
    console.log(JSON.stringify(report, null, 2));

    const required = [
      'opened purchase cycle',
      'order raised',
      'billing gated until receipt',
      'short delivery recorded',
      'over-billing blocked',
      'match cleared',
      'bill posted',
      'bill registered at the received value',
      'credit note posted and linked',
      'original marked as credited'
    ];
    const missing = required.filter(s => !report.steps?.includes(s));

    const bad =
      report.errors.length > 0 ||
      missing.length > 0 ||
      report.verdictBlocked !== 'OVER_BILLED' ||
      report.postBlockedOnVariance !== true ||
      report.postAllowedAfterFix !== true;

    if (missing.length) console.log('\nMissing steps: ' + missing.join(', '));
    console.log(bad ? '\nRESULT: FAIL' : '\nRESULT: PASS');
    process.exitCode = bad ? 1 : 0;
  } finally {
    conn?.close();
    child.kill();
    await sleep(500);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

main().catch(err => {
  console.error('E2E harness error:', err);
  // The Chrome child and any open CDP socket keep the event loop alive,
  // so setting exitCode alone leaves the harness hanging — a transient
  // Chrome failure once burned a CI run's entire 25-minute budget. Give
  // stderr a moment to flush, then force the exit.
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 300);
});
