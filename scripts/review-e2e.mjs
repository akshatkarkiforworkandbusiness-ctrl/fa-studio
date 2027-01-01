/**
 * End-to-end check of document review — the batch of messy supplier
 * documents that has to be dispositioned before period-end close.
 *
 * The unit tests prove the rules resolve the traps; this proves the
 * running app works the batch the way the job is actually done:
 *
 *   open the batch -> read the six documents against the stated rules ->
 *   find the one dated after the year end, the one with no sign-off and
 *   the purchase keyed twice -> submit the batch -> watch it refused,
 *   with the cut-off named and no document named -> correct the one that
 *   slipped -> release the batch and see it processed and locked.
 *
 * Two properties matter more than the rest: a batch that is wrong posts
 * nothing at all, and the findings say what kind of error slipped through
 * without saying which document carries it — finding the date is the
 * reading the exercise is for.
 *
 * Run: node scripts/review-e2e.mjs   (server must be up on :3000)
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
const PORT = 9341;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-review-'));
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

/**
 * The whole browser-side scenario, run inside the page.
 *
 * No backticks anywhere inside this literal: it is a String.raw template,
 * and one would end it early. Concatenation instead.
 */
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

  const text = s => ($(s)?.textContent ?? '').replace(/\s+/g, ' ').trim();

  const nav = await tap(() => buttons().find(b => b.textContent.includes('Document Review')));
  if (!nav) { fail('Document Review nav item not found'); return report; }

  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Document review')));
  if (!heading) { fail('document review heading not found'); return report; }
  report.steps.push('opened document review');

  const loaded = await until(() => $('[data-testid="doc-list"]'));
  if (!loaded) { fail('document batch never rendered'); return report; }

  // The card testids are doc-HW-4401 and so on. A prefix selector would
  // also match doc-list, doc-progress, doc-submit and the rest, so the
  // batch would look like thirteen documents instead of six.
  const cards = $$('[data-testid]').filter(el => /^doc-HW-\d+$/.test(el.getAttribute('data-testid') || ''));
  if (cards.length === 6) report.steps.push('six documents offered');
  else fail('expected 6 documents, got ' + cards.length);

  const progress = text('[data-testid="doc-progress"]');
  if (progress.includes('0 of 6 decided')) report.steps.push('batch starts with nothing decided');
  else fail('progress reads: ' + progress);

  // The missing sign-off is written on the document itself — that is the
  // whole of what has to be noticed about it.
  if ($('[data-testid="approval-HW-4404"]')) report.steps.push('unsigned document flagged');
  else fail('approval badge missing');

  const submitBtn = $('[data-testid="doc-submit"]');
  if (submitBtn && submitBtn.disabled) report.steps.push('submit blocked while undecided');
  else fail('submit was not blocked while undecided');

  const decide = async (ref, choice) => {
    const btn = await tap(() => $('[data-testid="disposition-' + choice + '-' + ref + '"]'));
    if (!btn) fail('could not set ' + choice + ' on ' + ref);
    return !!btn;
  };

  // Worked wrongly on purpose: the document dated 4 January posted as if
  // it belonged to this period, which is the cut-off question.
  const plan = [
    ['HW-4401', 'POST'], ['HW-4402', 'POST'], ['HW-4403', 'POST'],
    ['HW-4404', 'RETURN'], ['HW-4405', 'POST'], ['HW-4406', 'REJECT']
  ];
  for (const pair of plan) await decide(pair[0], pair[1]);

  const decided = await until(() => {
    const t = text('[data-testid="doc-progress"]');
    return t.includes('6 of 6 decided') ? t : null;
  });
  if (decided) report.steps.push('all six decided');
  else fail('decisions never recorded: ' + text('[data-testid="doc-progress"]'));

  const submit1 = await tap(() => $('[data-testid="doc-submit"]:not([disabled])'));
  if (!submit1) { fail('submit never enabled once decided'); return report; }

  const findings = await until(() => $('[data-testid="doc-findings"]'));
  if (!findings) { fail('wrong batch produced no findings'); return report; }
  const found = (findings.textContent || '').replace(/\s+/g, ' ');

  if (found.includes('dated after the year end')) report.steps.push('findings name the cut-off');
  else fail('findings read: ' + found);

  // Named by error, never by document — otherwise the date is read for them.
  if (/HW-440|2026-01-04/.test(found)) fail('findings named the document: ' + found);
  else report.steps.push('findings name no document');

  if (!$('[data-testid="doc-processed"]')) report.steps.push('wrong batch not processed');
  else fail('a wrong batch was processed');

  // Correct the one that slipped, then release it.
  const fix = await tap(() => $('[data-testid="disposition-DEFER-HW-4403"]'));
  if (!fix) { fail('could not correct HW-4403'); return report; }

  const submit2 = await tap(() => $('[data-testid="doc-submit"]:not([disabled])'));
  if (!submit2) { fail('submit never re-enabled after the correction'); return report; }

  const processed = await until(() => $('[data-testid="doc-processed"]'));
  if (processed) report.steps.push('batch processed');
  else fail('batch never processed');

  const cleared = await until(() => !$('[data-testid="doc-findings"]'));
  if (cleared) report.steps.push('findings cleared once correct');
  else fail('findings remained after a correct batch');

  if (text('[data-testid="doc-notice"]').includes('processed')) report.steps.push('processing confirmed');
  else fail('no processing confirmation: ' + text('[data-testid="doc-notice"]'));

  const locked = $('[data-testid="disposition-POST-HW-4401"]');
  if (locked && locked.disabled) report.steps.push('processed batch is locked');
  else fail('decisions remained editable after processing');

  // Once the ledger has moved, the batch that moved it is fixed.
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
      'opened document review',
      'six documents offered',
      'batch starts with nothing decided',
      'unsigned document flagged',
      'submit blocked while undecided',
      'all six decided',
      'findings name the cut-off',
      'findings name no document',
      'wrong batch not processed',
      'batch processed',
      'findings cleared once correct',
      'processing confirmed',
      'processed batch is locked'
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
