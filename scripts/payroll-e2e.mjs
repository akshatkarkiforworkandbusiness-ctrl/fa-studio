/**
 * End-to-end check of the payroll cycle.
 *
 * The unit tests prove the withholding maths and that the three journals
 * balance; this proves the running app drives them the way a payroll
 * actually moves through a business:
 *
 *   set up two people -> read a preview that separates gross, net and cost
 *   -> confirm the cash the business eventually parts with equals the
 *   employer cost, not gross pay -> post the run -> be refused when the
 *   same period is posted a second time -> settle net pay (which leaves the
 *   withholding outstanding) -> remit the withholding -> the run reports
 *   nothing outstanding and offers no further settlement -> the journal is
 *   in the ledger.
 *
 * Three properties are worth more than the rest: the three headline figures
 * are different numbers, cash out equals the employer cost rather than
 * gross, and paying your employees does not discharge the tax you withheld
 * from them — the run is PART_SETTLED after the payment, not settled.
 *
 * Run: node scripts/payroll-e2e.mjs   (server must be up on :3000)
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
const PORT = 9338;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-payroll-'));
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

  // "$4,583.33" -> 4583.33, so a figure read out of the DOM can be compared
  // with the one computed in Node rather than string-matched.
  const cash = s => Number(String(s).replace(/[^0-9.]/g, ''));
  // The view's own formatter, so a run row can be checked against the
  // preview it was struck from.
  const fmt = n => Number.isInteger(n)
    ? '$' + n.toLocaleString('en-US')
    : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // --- open payroll -------------------------------------------------------
  const nav = await tap(() => buttons().find(b => b.textContent.includes('Payroll')));
  if (!nav) { fail('Payroll nav item not found'); return report; }

  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Gross, Net and Cost')));
  if (!heading) { fail('payroll heading not found'); return report; }
  report.steps.push('opened payroll');

  // The worksheet names the ruleset it computes under — jurisdiction and
  // effective period, not a rate table the student has to take on trust.
  const ruleset = await until(() => $('[data-testid="payroll-ruleset"]'));
  if (!ruleset) {
    fail('the worksheet does not show its ruleset');
  } else {
    const rulesetText = ruleset.textContent.replace(/\s+/g, ' ');
    if (!rulesetText.includes('US 2025 training scenario')) {
      fail('the ruleset is not labelled as the US 2025 training scenario');
    }
    if (!rulesetText.includes('effective 1 January 2025 to 31 December 2025')) {
      fail('the ruleset does not show its effective period');
    }
  }
  report.steps.push('ruleset labelled');

  const empty = await until(() => $('[data-testid="employees-empty"]'));
  if (!empty) fail('an empty register does not show its empty state');
  report.steps.push('empty register');

  // --- 1. put two people on the register ---------------------------------
  const addEmployee = async (name, role, salary, pension, match) => {
    const addBtn = await tap(() => $('[data-testid="add-employee"]'));
    if (!addBtn) { fail('add-employee button missing'); return false; }
    const form = await until(() => $('[data-testid="employee-form"]'));
    if (!form) { fail('employee form did not open'); return false; }
    setVal($('[data-testid="employee-name"]'), name);
    setVal($('[data-testid="employee-role"]'), role);
    setVal($('[data-testid="employee-salary"]'), salary);
    setVal($('[data-testid="employee-pension"]'), pension);
    setVal($('[data-testid="employee-employer-pension"]'), match);
    const submit = await tap(() => $('[data-testid="employee-submit"]'));
    if (!submit) { fail('employee submit missing'); return false; }
    const row = await until(() => $$('[data-testid="employee-row"]').find(r => r.textContent.includes(name)));
    if (!row) { fail('no register row appeared for ' + name); return false; }
    return true;
  };

  if (!(await addEmployee('Priya Nair', 'Finance Assistant', '60000', '5', '5'))) return report;
  if (!(await addEmployee('Tom Okafor', 'Warehouse Lead', '36000', '0', '0'))) return report;
  report.steps.push('two employees on the register');

  // --- 2. the preview separates gross, net and cost -----------------------
  const preview = await until(() => $('[data-testid="payroll-preview"]'));
  if (!preview) { fail('no payroll preview was computed'); return report; }

  // The totals row lives in the same tbody as the employee rows, so it has
  // to be excluded by testid — counting every <tr> would always be one too
  // many and hide a genuinely missing payslip behind a correct-looking sum.
  const previewRows = $$('[data-testid="payroll-preview"] tbody tr')
    .filter(r => !r.hasAttribute('data-testid'));
  if (previewRows.length !== 2) fail('expected 2 preview rows, got ' + previewRows.length);

  const totals = await until(() => $('[data-testid="payroll-totals"]'));
  if (!totals) { fail('the preview has no totals row'); return report; }
  const cells = [...totals.querySelectorAll('td')].map(td => td.textContent.trim());
  report.totalsRow = cells;
  if (cells.length !== 8) fail('expected 8 totals cells, got ' + cells.length);

  const gross = cash(cells[1]);
  const net = cash(cells[6]);
  const cost = cash(cells[7]);
  report.figures = { gross, net, cost };

  if (!(gross > 0)) fail('gross pay is zero');
  if (!(net > 0)) fail('net pay is zero');
  if (!(cost > 0)) fail('employer cost is zero');
  if (!(net < gross)) fail('net pay ' + net + ' is not below gross ' + gross);
  if (!(cost > gross)) fail('employer cost ' + cost + ' does not exceed gross ' + gross);
  report.steps.push('preview separates gross, net and cost');

  // --- 3. cash out equals the employer cost, not gross --------------------
  const insight = await until(() => $('[data-testid="payroll-insight"]'));
  if (!insight) fail('no cost insight panel');
  else {
    const strong = insight.querySelector('strong');
    if (!strong) fail('the insight panel does not state what the business parts with');
    else {
      report.cashOut = cash(strong.textContent);
      if (report.cashOut !== cost) {
        fail('cash out ' + report.cashOut + ' does not equal the employer cost ' + cost);
      }
      if (report.cashOut === gross) {
        fail('cash out equals gross pay — the employer contributions were not counted');
      }
    }
  }
  report.steps.push('cash out equals employer cost');

  // --- 4. post the run ----------------------------------------------------
  const postBtn = await tap(() => $('[data-testid="post-payroll"]'));
  if (!postBtn) { fail('post payroll button missing'); return report; }

  const runRow = await until(() => $('[data-testid="run-row"]'));
  if (!runRow) { fail('posting produced no run in the register'); return report; }
  report.steps.push('payroll posted');

  const runNumber = $('[data-testid="run-number"]');
  report.runNumber = runNumber ? runNumber.textContent.trim() : null;
  if (report.runNumber !== 'PAY-0001') fail('expected PAY-0001, got ' + report.runNumber);

  const status = $('[data-testid="run-status"]');
  report.statusAfterPost = status ? status.getAttribute('data-status') : null;
  if (report.statusAfterPost !== 'POSTED') fail('expected POSTED, got ' + report.statusAfterPost);

  // The register must report the same figures the preview showed: a run
  // struck from different numbers would not be the run that was approved.
  const rowText = runRow.textContent.replace(/\s+/g, ' ');
  if (!rowText.includes(fmt(gross))) {
    fail('the posted run does not show the previewed gross ' + fmt(gross) + ': ' + rowText);
  }
  report.steps.push('register agrees with the preview');

  // --- 5. the same period cannot be posted twice --------------------------
  const postAgain = await tap(() => $('[data-testid="post-payroll"]'));
  if (!postAgain) fail('the post button disappeared after posting');
  const guardErr = await until(() => $('[data-testid="payroll-error"]'));
  if (!guardErr) fail('posting the same period a second time was not refused');
  else {
    report.duplicateError = guardErr.textContent.replace(/\s+/g, ' ').trim();
    if (!/already been posted/.test(report.duplicateError)) {
      fail('the refusal does not explain itself: ' + report.duplicateError);
    }
  }
  report.steps.push('duplicate period refused');

  // --- 6. pay the staff: PART_SETTLED, not settled ------------------------
  const payBtn = await tap(() => $('[data-testid="pay-run"]'));
  if (!payBtn) { fail('no pay button on a posted run'); return report; }

  const partSettled = await until(() => $('[data-testid="run-status"][data-status="PART_SETTLED"]'));
  if (!partSettled) fail('paying did not move the run to PART_SETTLED');
  else report.steps.push('net pay settled');

  const afterPay = $('[data-testid="run-row"]');
  if (afterPay) {
    const t = afterPay.textContent.replace(/\s+/g, ' ');
    if (!t.includes('Net paid')) fail('the run does not show when net pay was settled');
    if (t.includes('Net pay outstanding')) fail('net pay still reads as outstanding after being paid');
    if (t.includes('withholding outstanding') === false) {
      fail('the withholding should still read as outstanding after only paying the staff');
    }
  }
  if ($('[data-testid="pay-run"]')) fail('the pay button is still offered after net pay settled');

  // --- 7. remit: only now is the run settled -----------------------------
  const remitBtn = await tap(() => $('[data-testid="remit-run"]'));
  if (!remitBtn) { fail('no remittance button while withholding is outstanding'); return report; }

  const settled = await until(() => $('[data-testid="run-status"][data-status="SETTLED"]'));
  if (!settled) fail('remitting did not settle the run');
  else report.steps.push('withholding remitted');

  const afterSettle = $('[data-testid="run-row"]');
  if (afterSettle) {
    const t = afterSettle.textContent.replace(/\s+/g, ' ');
    if (t.includes('outstanding')) {
      fail('a settled run still reports something outstanding: ' + t);
    }
    report.settledRow = t;
  }
  if ($('[data-testid="remit-run"]')) fail('the remittance button is still offered on a settled run');
  report.steps.push('settled run offers no further settlement');

  // --- 8. the payroll journal reached the ledger --------------------------
  const ledgerNav = await tap(() => buttons().find(b => b.textContent.includes('Journals & Ledger')));
  if (!ledgerNav) fail('Journals & Ledger nav item not found');
  else {
    // The audit trail lists every posted entry with its reference, so the
    // payroll journal's own number appearing here proves it reached the
    // ledger rather than only the payroll register.
    await until(() => document.body.textContent.includes('Posted Audit Trail'));
    const body = document.body.textContent;
    if (!body.includes('PAY-0001')) fail('the payroll journal reference is not in the ledger');
    else report.steps.push('payroll journal in the ledger');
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
      'opened payroll',
      'empty register',
      'two employees on the register',
      'preview separates gross, net and cost',
      'cash out equals employer cost',
      'payroll posted',
      'register agrees with the preview',
      'duplicate period refused',
      'net pay settled',
      'withholding remitted',
      'settled run offers no further settlement',
      'payroll journal in the ledger'
    ];
    const missing = required.filter(s => !report.steps?.includes(s));

    const bad =
      report.errors.length > 0 ||
      missing.length > 0 ||
      report.statusAfterPost !== 'POSTED';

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
