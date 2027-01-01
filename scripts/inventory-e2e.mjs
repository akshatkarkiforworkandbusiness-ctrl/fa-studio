/**
 * End-to-end check of the IAS 2 stock card.
 *
 * The unit tests prove the two formulas and that every journal balances;
 * this proves the running app drives them the way a stock card is actually
 * kept:
 *
 *   receive two batches at different prices -> see both formulas agree,
 *   because nothing has left stock yet -> issue 120 units -> watch the two
 *   answers part company ($360 against $320) while both still foot to the
 *   same receipts -> read the layers FIFO used -> be refused an issue of
 *   500 units when only 30 are held -> find the cost formula locked now
 *   that stock has been valued on the ledger -> write the closing stock
 *   down to a net realisable value of $300 -> find nothing left to charge
 *   on a second test at the same NRV -> the stock journals are in the
 *   ledger.
 *
 * Three properties are worth more than the rest: the two formulas give
 * different answers from one history without either inventing value, an
 * issue beyond the stock on hand never reaches the ledger, and a write-down
 * reduces value without reducing the units on the shelf.
 *
 * Run: node scripts/inventory-e2e.mjs   (server must be up on :3000)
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
const PORT = 9339;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-inventory-'));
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
   * nothing at all, which reads as "the button does not work".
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

  // "$1,240" -> 1240, so a figure read out of the DOM can be compared with
  // one computed in Node rather than string-matched.
  const cash = s => Number(String(s).replace(/[^0-9.]/g, ''));
  const rows = () => $$('[data-testid="movement-row"]');
  const cardText = () => ($('[data-testid="stock-card"]')?.textContent ?? '').replace(/\s+/g, ' ');

  // --- open the stock card ------------------------------------------------
  // CloudPulse holds no stock: account 1220 opens at nil there, so its
  // card starts empty and the FIFO/AVCO mechanics below can be asserted
  // exactly. Meridian and Atlas open with layers behind their inventory
  // control account — that tie-out is asserted in inventory-costing.test.ts
  // and in smoke.mjs rather than here, where it would only muddy figures
  // whose whole job is to show the two formulas part company.
  setVal(document.getElementById('company-switcher'), 'guest-2');
  await sleep(300);

  const nav = await tap(() => buttons().find(b => b.textContent.includes('Inventory (IAS 2)')));
  if (!nav) { fail('Inventory nav item not found'); return report; }

  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('IAS 2 Cost Formulas')));
  if (!heading) { fail('inventory heading not found'); return report; }
  report.steps.push('opened inventory');

  const empty = await until(() => $('[data-testid="stock-card-empty"]'));
  if (!empty) fail('an empty stock card does not show its empty state');
  report.steps.push('empty stock card');

  // --- record one movement ------------------------------------------------
  // opts.expectRefusal waits for the error instead of the row: a movement
  // the card refuses must not look like a control that silently did nothing.
  const record = async (type, date, reference, quantity, unitCost, opts = {}) => {
    const addBtn = await tap(() => $('[data-testid="record-movement"]'));
    if (!addBtn) { fail('record-movement button missing'); return 'missing'; }
    const form = await until(() => $('[data-testid="movement-form"]'));
    if (!form) { fail('movement form did not open'); return 'missing'; }
    setVal($('[data-testid="movement-type"]'), type);
    setVal($('[data-testid="movement-date"]'), date);
    setVal($('[data-testid="movement-reference"]'), reference);
    setVal($('[data-testid="movement-quantity"]'), String(quantity));
    if (type === 'RECEIPT') setVal($('[data-testid="movement-unit-cost"]'), String(unitCost));
    const submit = await tap(() => $('[data-testid="movement-submit"]'));
    if (!submit) { fail('movement submit missing'); return 'missing'; }

    if (opts.expectRefusal) {
      const outcome = await until(() =>
        rows().some(r => r.textContent.includes(reference))
          ? 'posted'
          : ($('[data-testid="inventory-error"]') ? 'refused' : null)
      );
      return outcome ?? 'missing';
    }

    const row = await until(() => rows().find(r => r.textContent.includes(reference)));
    if (!row) { fail('no stock card row appeared for ' + reference); return 'missing'; }
    return 'posted';
  };

  if ((await record('RECEIPT', '2025-06-01', 'GRN-1041', 100, 10)) !== 'posted') return report;
  if ((await record('RECEIPT', '2025-07-01', 'GRN-1042', 50, 12)) !== 'posted') return report;
  if (rows().length !== 2) fail('expected 2 rows after two receipts, got ' + rows().length);
  report.steps.push('two receipts on the card');

  // --- both formulas agree while nothing has left stock -------------------
  const closingBefore = {
    fifo: cash($('[data-testid="closing-FIFO"]')?.textContent),
    avco: cash($('[data-testid="closing-AVCO"]')?.textContent)
  };
  report.closingBeforeIssue = closingBefore;
  if (closingBefore.fifo !== 1600) fail('FIFO closing before an issue is ' + closingBefore.fifo + ', expected 1600');
  if (closingBefore.avco !== 1600) fail('AVCO closing before an issue is ' + closingBefore.avco + ', expected 1600');
  if (closingBefore.fifo !== closingBefore.avco) fail('the formulas disagree before anything has been issued');
  if (cash($('[data-testid="cos-FIFO"]')?.textContent) !== 0) fail('cost of sales is not zero before an issue');
  report.steps.push('both formulas agree before any issue');

  // --- issue 120 units ----------------------------------------------------
  if ((await record('ISSUE', '2025-08-01', 'SO-2207', 120)) !== 'posted') return report;

  const figures = {
    cosFifo: cash($('[data-testid="cos-FIFO"]')?.textContent),
    cosAvco: cash($('[data-testid="cos-AVCO"]')?.textContent),
    closingFifo: cash($('[data-testid="closing-FIFO"]')?.textContent),
    closingAvco: cash($('[data-testid="closing-AVCO"]')?.textContent)
  };
  report.figures = figures;

  // 100 @ $10 + 20 @ $12 = $1,240; $1,600 / 150 = $10.6667, so 120 units
  // cost $1,280. Different answers, same receipts.
  if (figures.cosFifo !== 1240) fail('FIFO cost of sales is ' + figures.cosFifo + ', expected 1240');
  if (figures.cosAvco !== 1280) fail('AVCO cost of sales is ' + figures.cosAvco + ', expected 1280');
  if (figures.closingFifo !== 360) fail('FIFO closing stock is ' + figures.closingFifo + ', expected 360');
  if (figures.closingAvco !== 320) fail('AVCO closing stock is ' + figures.closingAvco + ', expected 320');

  // Neither formula invents value: both split the same $1,600 of receipts
  // between cost of sales and closing stock.
  if (figures.cosFifo + figures.closingFifo !== 1600) {
    fail('FIFO does not split the receipts: ' + figures.cosFifo + ' + ' + figures.closingFifo);
  }
  if (figures.cosAvco + figures.closingAvco !== 1600) {
    fail('AVCO does not split the receipts: ' + figures.cosAvco + ' + ' + figures.closingAvco);
  }
  if (figures.cosFifo === figures.cosAvco) fail('the two formulas gave the same answer');
  report.steps.push('the two formulas part company');

  // --- FIFO explains itself in terms of the layers it used ----------------
  const issueRow = rows().find(r => r.textContent.includes('SO-2207'));
  if (!issueRow) fail('the issue row is missing from the card');
  else {
    const text = issueRow.textContent.replace(/\s+/g, ' ');
    if (!text.includes('100 @ $10.00 + 20 @ $12.00')) {
      fail('FIFO does not show the layers it consumed: ' + text);
    } else {
      report.layers = '100 @ $10.00 + 20 @ $12.00';
      report.steps.push('FIFO shows the layers it used');
    }
  }

  // --- an issue beyond the stock on hand is refused ------------------------
  const outcome = await record('ISSUE', '2025-08-02', 'SO-2208', 500, 0, { expectRefusal: true });
  if (outcome === 'posted') {
    fail('an issue of 500 units against 30 in stock was accepted');
  } else if (outcome === 'missing') {
    fail('an issue of 500 units was neither posted nor refused with a message');
  } else {
    const err = $('[data-testid="inventory-error"]');
    const text = (err?.textContent ?? '').replace(/\s+/g, ' ');
    if (!text.includes('500') || !text.includes('30')) {
      fail('the refusal does not name the shortage: ' + text);
    } else {
      report.refusal = text;
      report.steps.push('over-issue refused');
    }
  }
  if (rows().length !== 3) fail('the refused issue still reached the card: ' + rows().length + ' rows');

  // --- the formula is locked once stock has been valued -------------------
  const avcoBtn = $('[data-testid="policy-avco"]');
  if (!avcoBtn) fail('the weighted average policy button is missing');
  else if (!avcoBtn.disabled) fail('the cost formula can still be changed after an issue was posted');
  else {
    const note = $('[data-testid="policy-note"]');
    if (!note) fail('the policy note is missing');
    else if (!note.textContent.includes('Locked')) fail('the lock is not explained: ' + note.textContent);
    else report.steps.push('policy locked once stock is valued');
  }

  // --- lower of cost and NRV ----------------------------------------------
  const nrvInput = await until(() => $('[data-testid="nrv-input"]'));
  if (!nrvInput) { fail('no NRV input on the page'); return report; }
  setVal(nrvInput, '300');
  await sleep(200);

  const writeBtn = await until(() => {
    const b = $('[data-testid="nrv-submit"]');
    return b && !b.disabled && b.textContent.includes('Write down') ? b : null;
  });
  if (!writeBtn) fail('a $60 write-down was not offered against a $360 carrying amount');
  else {
    report.writeDownOffer = writeBtn.textContent.trim();
    const submitted = await tap(() => $('[data-testid="nrv-submit"]'));
    if (!submitted) fail('write-down submit missing');
    const notice = await until(() => $('[data-testid="inventory-notice"]'));
    if (!notice) fail('the write-down produced no confirmation');
    else report.steps.push('written down to NRV');
  }

  const closingAfter = await until(() => $('[data-testid="nrv-closing"]'));
  if (!closingAfter) fail('the carrying amount is no longer reported');
  else {
    const text = closingAfter.textContent.replace(/\s+/g, ' ');
    report.carryingAfterWriteDown = text;
    if (!text.includes('cost $300')) fail('carrying amount did not fall to $300: ' + text);
    // The units are still on the shelf — only the value left.
    if (!text.includes('on hand 30 units')) fail('the write-down removed units as well as value: ' + text);
  }

  // A second test at the same NRV has nothing left to charge, because the
  // base it measures against already has the loss taken out of it.
  setVal($('[data-testid="nrv-input"]'), '300');
  await sleep(300);
  const secondBtn = $('[data-testid="nrv-submit"]');
  const nrvNote = $('[data-testid="nrv-note"]');
  if (secondBtn && !secondBtn.disabled) fail('a second write-down at the same NRV is still offered');
  else if (!nrvNote) fail('the NRV note is missing');
  else if (!nrvNote.textContent.includes('at or above')) {
    fail('the second test does not explain itself: ' + nrvNote.textContent);
  } else {
    report.steps.push('no second write-down at the same NRV');
  }

  // --- the stock journals reached the ledger -------------------------------
  const ledgerNav = await tap(() => buttons().find(b => b.textContent.includes('Journals & Ledger')));
  if (!ledgerNav) fail('Journals & Ledger nav item not found');
  else {
    await until(() => document.body.textContent.includes('Posted Audit Trail'));
    const body = document.body.textContent;
    if (!body.includes('STK-0001')) fail('the first stock journal reference is not in the ledger');
    else if (!body.includes('STK-0003')) fail('the issue journal reference is not in the ledger');
    else report.steps.push('stock journals in the ledger');
  }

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
      'opened inventory',
      'empty stock card',
      'two receipts on the card',
      'both formulas agree before any issue',
      'the two formulas part company',
      'FIFO shows the layers it used',
      'over-issue refused',
      'policy locked once stock is valued',
      'written down to NRV',
      'no second write-down at the same NRV',
      'stock journals in the ledger'
    ];
    const missing = required.filter(s => !report.steps?.includes(s));

    const bad = report.errors.length > 0 || missing.length > 0;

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
