/**
 * End-to-end check of the Working Papers view.
 *
 * Drives a headless Chrome over the DevTools Protocol: opens /app, switches
 * to the working papers, and asserts the artefact actually holds together in
 * the running app — every tie-out passing, the trial balance footing, both
 * lead schedules rendering a line per statement line with tickmarks, and the
 * retained-earnings cross-reference present.
 *
 * The unit tests prove the arithmetic; this proves the view that a student
 * reads is the one those tests are about.
 *
 * Run: node scripts/working-papers-e2e.mjs   (server must be up on :3000)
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
const PORT = 9335;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-wp-'));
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
  const num = s => Number(String(s).replace(/[^0-9.-]/g, ''));

  // --- open the working papers ------------------------------------------
  const nav = await until(() => buttons().find(b => b.textContent.includes('Working Papers')));
  if (!nav) { fail('Working Papers nav item not found'); return report; }
  click(nav);

  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Working Papers')));
  if (!heading) { fail('Working Papers heading not found'); return report; }
  report.steps.push('opened working papers');

  // --- 1. every tie-out must pass ---------------------------------------
  const passed = await until(() =>
    [...document.querySelectorAll('span')].find(s => /^\d+ \/ \d+ passed$/.test(s.textContent.trim()))
  );
  if (!passed) { fail('tie-out tally not rendered'); return report; }
  report.tally = passed.textContent.trim();
  if (!/^5 \/ 5 passed$/.test(report.tally)) fail('tie-outs failing: ' + report.tally);

  // A failed check renders rose with an X; there must be none.
  const failedCards = [...document.querySelectorAll('div')].filter(d =>
    d.className.includes('border-rose-300') && d.className.includes('bg-rose-50')
  );
  report.failedChecks = failedCards.length;
  if (failedCards.length > 0) fail(failedCards.length + ' tie-out card(s) rendered as failed');

  // The tickmark legend has to be there, or the ticks mean nothing.
  report.legend = [...document.querySelectorAll('span')].some(s => s.textContent.includes('Agreed to trial balance'));
  if (!report.legend) fail('tickmark legend missing');
  report.steps.push('tie-outs pass');

  // --- 2. the trial balance foots ---------------------------------------
  const footer = await until(() => document.querySelector('tfoot tr'));
  if (!footer) { fail('trial balance footer missing'); return report; }
  const cells = [...footer.querySelectorAll('td')].map(td => td.textContent.trim());
  report.tbTotals = { dr: cells[cells.length - 2], cr: cells[cells.length - 1] };
  if (num(report.tbTotals.dr) !== num(report.tbTotals.cr)) {
    fail('trial balance does not foot: ' + JSON.stringify(report.tbTotals));
  }
  const tbRows = document.querySelectorAll('tbody tr').length;
  report.tbRows = tbRows;
  if (tbRows < 10) fail('trial balance has only ' + tbRows + ' rows');
  report.steps.push('trial balance foots');

  // --- 3. both lead schedules -------------------------------------------
  const readSchedule = async label => {
    const tab = buttons().find(b => b.textContent.includes(label));
    if (!tab) { fail('tab not found: ' + label); return null; }
    click(tab);
    const h3 = await until(() => [...document.querySelectorAll('h3')].find(x => x.textContent.includes('lead schedule')));
    if (!h3) { fail('lead schedule header not found for ' + label); return null; }
    const panel = h3.parentElement.parentElement;
    // Only the schedule's own rows: each row nests its account list, so a
    // descendant query would pick those up too and count every account as a
    // line of the schedule.
    const outer = [...panel.children].find(el => el.tagName === 'UL');
    const rows = outer ? [...outer.children] : [];
    return rows.map(li => {
      const ref = li.querySelector('span')?.textContent?.trim() ?? '';
      const ticks = [...li.querySelectorAll('span')].map(s => s.textContent.trim()).filter(t => ['T', 'F', 'X'].includes(t));
      return { ref, label: li.textContent.trim().slice(0, 60), ticks };
    });
  };

  const pl = await readSchedule('Profit or loss');
  if (pl) {
    report.plLines = pl.length;
    if (pl.length < 10) fail('profit or loss lead schedule has only ' + pl.length + ' lines');
    if (pl.some(r => r.ticks.length === 0)) fail('a profit or loss line carries no tickmark');
    report.plRefs = pl.map(r => r.ref).slice(0, 6);
  }

  const sf = await readSchedule('Financial position');
  if (sf) {
    report.sfLines = sf.length;
    if (sf.length < 10) fail('financial position lead schedule has only ' + sf.length + ' lines');
    if (sf.some(r => r.ticks.length === 0)) fail('a financial position line carries no tickmark');

    // The line that teaches the most: equity moves because of the P&L.
    const retained = await until(() =>
      [...document.querySelectorAll('li')].find(li => li.textContent.includes('Retained earnings c/f'))
    );
    if (!retained) fail('retained earnings c/f line missing');
    else {
      const ticks = [...retained.querySelectorAll('span')].map(s => s.textContent.trim());
      report.retainedTicks = ticks.filter(t => ['T', 'F', 'X'].includes(t));
      if (!report.retainedTicks.includes('X')) fail('retained earnings c/f is not cross-referenced');
      if (report.retainedTicks.includes('T')) fail('retained earnings c/f must not claim TB agreement');
      // It must visibly pull in profit for the period.
      if (!retained.textContent.includes('PL.12')) fail('retained earnings does not reference profit for the period');
    }
  }
  report.steps.push('lead schedules render');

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
    await sleep(3500);

    const report = await conn.evaluate(SCENARIO);
    console.log(JSON.stringify(report, null, 2));

    const bad =
      report.errors.length > 0 ||
      report.tally !== '5 / 5 passed' ||
      (report.plLines ?? 0) < 10 ||
      (report.sfLines ?? 0) < 10;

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
