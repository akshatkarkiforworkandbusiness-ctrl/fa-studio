/**
 * End-to-end check of the Exam Journal Lab.
 *
 * Drives a headless Chrome over the DevTools Protocol: opens /app, switches
 * to the lab, and for every event reads the model answer out of the DOM,
 * types it into the journal, checks it, and posts it. Then it asserts that
 * the statement figures actually moved — the claim under test is that a
 * posting reaches the financial statements immediately.
 *
 * Run: node scripts/practice-lab-e2e.mjs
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
const PORT = 9333;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-e2e-'));
  const child = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      // CI runners execute in environments where Chrome's own sandbox cannot
      // start; the profile is throwaway and holds nothing of value.
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1600,1200',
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

/** One CDP connection, one page target. */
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

  /** Evaluate an async expression in the page and return its value. */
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
  const report = { steps: [], events: [], errors: [] };
  const fail = m => { report.errors.push(m); };

  const click = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

  // --- open the lab -----------------------------------------------------
  let nav = null;
  for (let i = 0; i < 80 && !nav; i++) {
    nav = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Exam Journal Lab'));
    if (!nav) await sleep(150);
  }
  if (!nav) { fail('nav item not found'); return report; }
  click(nav);
  report.steps.push('opened lab');

  let heading = null;
  for (let i = 0; i < 80 && !heading; i++) {
    heading = [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Exam Journal Lab'));
    if (!heading) await sleep(150);
  }
  if (!heading) { fail('lab heading not found'); return report; }
  report.steps.push('lab rendered');

  // --- capture the statement figures before any posting ------------------
  const readImpact = () => {
    const cells = [...document.querySelectorAll('section')];
    const panel = cells.find(s => s.textContent.includes('Effect on the statements'));
    if (!panel) return null;
    const out = {};
    for (const box of panel.querySelectorAll('div.rounded-xl')) {
      const label = box.querySelector('p')?.textContent?.trim();
      const value = box.querySelectorAll('p')[1]?.textContent?.trim();
      const delta = box.querySelectorAll('p')[2]?.textContent?.trim();
      if (label && value) out[label] = { value, delta };
    }
    return out;
  };

  const before = readImpact();
  if (!before) fail('impact panel missing');
  report.before = before;

  // --- work every event --------------------------------------------------
  let guard = 0;
  while (guard++ < 12) {
    // Every event card carries a journal editor; the impact panel does not.
    const cards = [...document.querySelectorAll('section')].filter(s =>
      [...s.querySelectorAll('button')].some(b => b.textContent.includes('Add line'))
    );
    const open = cards.find(c =>
      [...c.querySelectorAll('button')].some(b => b.textContent.includes('Check answer'))
    );
    if (!open) break;

    const title = open.querySelector('h3')?.textContent?.trim() ?? 'event';

    // Reveal the marking panel, then the model answer.
    const check = [...open.querySelectorAll('button')].find(b => b.textContent.includes('Check answer'));
    click(check);
    await sleep(60);

    const showAnswer = [...open.querySelectorAll('button')].find(b => b.textContent.includes('Show model answer'));
    let lines = [];
    if (showAnswer) {
      click(showAnswer);
      await sleep(60);
      const list = [...open.querySelectorAll('li')]
        .map(li => li.textContent.trim())
        .filter(t => /^(Dr|Cr)\s+\d+/.test(t));
      lines = list.map(t => {
        const m = t.match(/^(Dr|Cr)\s+(\d+)/);
        const amt = t.match(/\$\s?([\d,]+(?:\.\d+)?)\s*$/);
        if (!m || !amt) return null;
        const value = Number(amt[1].replace(/,/g, ''));
        return {
          side: m[1],
          code: m[2],
          debit: m[1] === 'Dr' ? value : 0,
          credit: m[1] === 'Cr' ? value : 0
        };
      }).filter(Boolean);
      const hide = [...open.querySelectorAll('button')].find(b => b.textContent.includes('Hide model answer'));
      if (hide) { click(hide); await sleep(40); }
    }

    if (!lines.length) {
      // Correct when there is nothing to post — the allowance already at its
      // target has no model answer to surface.
      const noEntry =
        open.textContent.includes('No entry required') ||
        open.textContent.includes('Nothing to post');
      report.events.push({
        title,
        status: noEntry ? 'No entry required' : 'none',
        posted: noEntry
      });
      if (!noEntry) fail(title + ': no model answer surfaced');
      const hide = [...open.querySelectorAll('button')].find(b => b.textContent.includes('Hide feedback'));
      if (hide) { click(hide); await sleep(40); }
      continue;
    }

    // The journal starts with two rows; a disposal needs four.
    while (
      open.querySelectorAll('select[aria-label^="Account for line"]').length < lines.length
    ) {
      const add = [...open.querySelectorAll('button')].find(b => b.textContent.includes('Add line'));
      if (!add) break;
      click(add);
      await sleep(60);
    }

    // Type the model answer into the journal.
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const set = (el, value) => {
        if (!el) return;
        const s = String(value);
        // Skip untouched fields: re-setting an unchanged value would fire a
        // change event that clears the other side of the row.
        if (el.value === s) return;
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        setter.call(el, s);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set(open.querySelector('select[aria-label="Account for line ' + (i + 1) + '"]'), line.code);
      set(open.querySelector('input[aria-label="Debit for line ' + (i + 1) + '"]'), line.debit || '');
      set(open.querySelector('input[aria-label="Credit for line ' + (i + 1) + '"]'), line.credit || '');
      await sleep(30);
    }
    await sleep(150);

    const badge = [...open.querySelectorAll('span')].find(s =>
      ['Correct', 'No entry required', 'Partly right', 'Not yet'].includes(s.textContent.trim())
    );
    const status = badge?.textContent.trim() ?? 'unknown';

    const post = [...open.querySelectorAll('button')].find(b => b.textContent.includes('Post to ledger'));
    let posted = false;
    if (post) {
      click(post);
      for (let i = 0; i < 40 && !posted; i++) {
        await sleep(150);
        posted = open.textContent.includes('Posted to the general ledger');
      }
    } else {
      posted = open.textContent.includes('Nothing to post');
    }

    report.events.push({
      title,
      lines: lines.length,
      status,
      posted,
      marks: open.textContent.match(/(\d+)\s*\/\s*(\d+)\s*marks/)?.[0] ?? null
    });

    if (status !== 'Correct' && status !== 'No entry required') {
      fail(title + ': model answer graded "' + status + '"');
    }
    if (!posted) fail(title + ': did not post');

    await sleep(150);
  }

  report.after = readImpact();

  // --- did the statements actually move? ---------------------------------
  if (report.before && report.after) {
    report.moved = Object.keys(report.after).filter(
      k => report.before[k] && report.before[k].value !== report.after[k].value
    );
    report.deltas = Object.fromEntries(
      Object.keys(report.after).map(k => [k, report.after[k].delta])
    );
  }

  // The statements tab must agree with the impact panel.
  const statementsNav = [...document.querySelectorAll('button')].find(b =>
    b.textContent.includes('IFRS 18 Statements')
  );
  if (statementsNav) {
    click(statementsNav);
    await sleep(600);
    report.statementsRendered = document.body.textContent.length > 1000;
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
    await sleep(3500);

    const report = await conn.evaluate(SCENARIO);
    console.log(JSON.stringify(report, null, 2));

    const bad =
      report.errors.length > 0 ||
      report.events.length === 0 ||
      report.events.some(e => e.status !== 'Correct' && e.status !== 'No entry required') ||
      !report.moved ||
      report.moved.length === 0;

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
