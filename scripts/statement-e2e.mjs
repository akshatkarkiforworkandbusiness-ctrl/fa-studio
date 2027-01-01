/**
 * End-to-end check of the supplier statement reconciliation.
 *
 * The unit tests prove the arithmetic foots and that the traps cannot be
 * absorbed; this proves the running app drives a real reconciliation the
 * way the job is actually done:
 *
 *   open the statement -> read both printouts side by side -> find the
 *   $300 gap between their $10,050 and your $10,350 -> put forward the
 *   payment the supplier has already credited and watch the worksheet
 *   refuse to foot -> rule it out -> work the three genuine items ->
 *   watch the difference close to nil and the reconciliation badge appear.
 *
 * Two properties matter more than the rest: the two balances are read off
 * the lists rather than typed in, and a candidate that is already agreed
 * by both sides cannot be absorbed — accepting it widens the gap instead
 * of closing it.
 *
 * Run: node scripts/statement-e2e.mjs   (server must be up on :3000)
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
const PORT = 9340;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-statement-'));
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
  child.kill();
  // Take the child down before throwing: its handle keeps the event
  // loop alive, so the harness would hang instead of failing the step.
  try {
    child.kill('SIGKILL');
  } catch {
    /* already gone */
  }
  throw new Error('Chrome DevTools endpoint never came up.');
}

async function connect() {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('No page target.');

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

  const cash = s => Number(String(s).replace(/[^0-9.]/g, ''));
  const text = s => ($(s)?.textContent ?? '').replace(/\s+/g, ' ').trim();

  const nav = await tap(() => buttons().find(b => b.textContent.includes('Supplier Statement')));
  if (!nav) { fail('Supplier Statement nav item not found'); return report; }

  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Supplier statement reconciliation')));
  if (!heading) { fail('reconciliation heading not found'); return report; }
  report.steps.push('opened the supplier statement');

  const loaded = await until(() => $('[data-testid="statement-lines"]'));
  if (!loaded) { fail('statement list never rendered'); return report; }

  const sRows = $$('[data-testid="statement-lines-row"]').length;
  const lRows = $$('[data-testid="ledger-lines-row"]').length;
  if (sRows === 4) report.steps.push("their four lines");
  else fail('expected 4 statement lines, got ' + sRows);
  if (lRows === 3) report.steps.push('our three lines');
  else fail('expected 3 ledger lines, got ' + lRows);

  // The container is data-testid="candidate-list", which the prefix would
  // also match — five rows, not six.
  const candidates = $$('[data-testid^="candidate-"]:not([data-testid="candidate-list"])').length;
  if (candidates === 5) report.steps.push('five candidates offered');
  else fail('expected 5 candidates, got ' + candidates);

  // The two balances come off the lists, not out of a form.
  const theirTotal = cash(text('[data-testid="statement-total"]'));
  const ourTotal = cash(text('[data-testid="ledger-total"]'));
  if (theirTotal === 10050) report.steps.push('their balance reads $10,050');
  else fail('statement total was ' + theirTotal);
  if (ourTotal === 10350) report.steps.push('our balance reads $10,350');
  else fail('ledger total was ' + ourTotal);

  const openDiff = text('[data-testid="recon-difference"]');
  if (openDiff.indexOf('-') > -1 && cash(openDiff) === 300) report.steps.push('the gap opens at -$300.00');
  else fail('opening difference was ' + openDiff);

  const notYet = $('[data-testid="recon-reconciled"]');
  if (!notYet) report.steps.push('not reconciled before any review');
  else fail('reconciled badge showing before any review');

  // Accept the payment both sides have already agreed: it must widen the
  // gap rather than close it.
  const trap = await tap(() => $('[data-testid="add-CP-55"]'));
  if (!trap) fail('could not accept CP-55');
  const afterTrap = await until(() => $('[data-testid="recon-findings"]'));
  const trapDiff = text('[data-testid="recon-difference"]');
  if (afterTrap && cash(trapDiff) === 650 && trapDiff.indexOf('-') > -1) report.steps.push('accepting an agreed item widens the gap');
  else fail('trap difference was ' + trapDiff + ' / findings ' + !!afterTrap);
  if (!$('[data-testid="recon-reconciled"]')) report.steps.push('still not reconciled with the trap in');
  else fail('reconciled with the trap accepted');

  // Rule it out, then the other trap, then work the three real items.
  await tap(() => $('[data-testid="rule-out-CP-55"]'));
  await tap(() => $('[data-testid="rule-out-INV-998"]'));
  await tap(() => $('[data-testid="add-INV-101"]'));
  await tap(() => $('[data-testid="deduct-CN-12"]'));
  const last = await tap(() => $('[data-testid="deduct-INV-200"]'));
  if (!last) { fail('could not deduct INV-200'); return report; }

  const badge = await until(() => $('[data-testid="recon-reconciled"]'), 60);
  if (badge) report.steps.push('reconciliation badge appears');
  else fail('never reconciled');

  const finalDiff = text('[data-testid="recon-difference"]');
  if (finalDiff === '$0.00') report.steps.push('difference closes to nil');
  else fail('final difference was ' + finalDiff);

  const adjusted = cash(text('[data-testid="adjusted-balance"]'));
  if (adjusted === 10050) report.steps.push("adjusted balance meets theirs");
  else fail('adjusted balance was ' + adjusted);

  const progress = text('[data-testid="recon-progress"]');
  if (progress.indexOf('5 of 5') > -1 && progress.indexOf('2 ruled out') > -1) report.steps.push('all five reviewed, two ruled out');
  else fail('progress was ' + progress);

  const worksheetRows = $$('[data-testid="worksheet-row"]').length;
  if (worksheetRows === 3) report.steps.push('worksheet carries the three adjustments');
  else fail('expected 3 worksheet rows, got ' + worksheetRows);

  // A reconciliation is a work paper: it explains the gap, it does not post.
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
      'opened the supplier statement',
      'their four lines',
      'our three lines',
      'five candidates offered',
      'their balance reads $10,050',
      'our balance reads $10,350',
      'the gap opens at -$300.00',
      'not reconciled before any review',
      'accepting an agreed item widens the gap',
      'still not reconciled with the trap in',
      'reconciliation badge appears',
      'difference closes to nil',
      'adjusted balance meets theirs',
      'all five reviewed, two ruled out',
      'worksheet carries the three adjustments'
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
