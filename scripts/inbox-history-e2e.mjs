/**
 * End-to-end check of the Work Inbox attempt history (F-15).
 *
 * inbox-e2e.mjs proves the attempt itself — topic withheld, wrong entry
 * unpostable. This proves the record of it outlives the session that made
 * it. Attempt history lives on the account, so unlike every other browser
 * test here this one signs in first (on the app's origin, so the session
 * cookie lands in the browser profile), then drives:
 *
 *   attempt an item incorrectly -> correct it from the model answer ->
 *   post it -> the history strip lists both tries and the posted link ->
 *   reload -> first response and final response are both still there ->
 *   press "New queue" -> the new queue starts clean ->
 *   reload again -> the old queue's history comes back untouched.
 *
 * The last two are the regression the audit asked for: generating a new
 * queue must add rows, never overwrite the previous sitting's record.
 *
 * Run: node scripts/inbox-history-e2e.mjs   (server must be up on :3000)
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
const PORT = 9342;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-inboxhist-'));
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

/**
 * Sign in on the app's origin so the session cookie is stored for this
 * profile. A fixed email keeps repeated local runs off the register
 * rate-limit: the second run's register fails (or is limited) and login
 * picks it up instead. CI gets a fresh database, so it registers.
 */
const AUTH_EXPR = `
(async () => {
  const email = 'inbox-history@test.local';
  const password = 'history-pass-1';
  const reg = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Inbox History', email, password })
  }).catch(() => null);
  if (reg && reg.ok) return 'registered';
  const login = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  }).catch(() => null);
  if (login && login.ok) return 'logged-in';
  return 'failed register=' + (reg ? reg.status : 'net') + ' login=' + (login ? login.status : 'net');
})()
`;

/** Shared opening: reach the Work Inbox and make sure documents are there. */
const OPEN_INBOX = `
  const nav = await until(() => buttons().find(b => b.textContent.includes('Work Inbox')));
  if (!nav) { fail('Work Inbox nav item not found'); return report; }
  click(nav);
  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Work inbox')));
  if (!heading) { fail('inbox heading not found'); return report; }
  const queue = await until(() => $$('[data-testid="inbox-queue-item"]'));
  if (!queue) { fail('inbox queue rendered nothing'); return report; }
  report.queueSize = queue.length;
  if (queue.length < 3) fail('queue holds only ' + queue.length + ' documents');
`;

const HELPERS = `
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const report = { steps: [], errors: [] };
  const fail = m => { report.errors.push(m); };
  const click = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const buttons = () => [...document.querySelectorAll('button')];
  const until = async (fn, tries = 80) => { for (let i = 0; i < tries; i++) { const v = fn(); if (v) return v; await sleep(150); } return null; };
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  // React owns these inputs; assigning .value directly is invisible to it.
  const setVal = (el, v) => {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
`;

/** Phase A: attempt wrongly, correct it, post it, read the history strip. */
const SCENARIO_ATTEMPT = String.raw`
(async () => {
${HELPERS}
${OPEN_INBOX}

  // --- attempt 1: classify, then a balanced entry that is wrong ---------
  const radios = await until(() => $$('[data-testid="inbox-classification"] input[type="radio"]'));
  if (!radios || radios.length < 2) { fail('fewer than two classifications offered'); return report; }
  click(radios[0]);
  await sleep(120);

  const accountSelects = () => $$('select[aria-label^="Account for line"]');
  const selects = await until(() => accountSelects());
  if (!selects || selects.length < 2) { fail('journal editor has no rows'); return report; }
  const codes = [...selects[0].options].map(o => o.value).filter(Boolean);
  if (codes.length < 2) fail('chart offers fewer than two accounts');
  setVal(selects[0], codes[0]);
  setVal($$('input[aria-label^="Debit for line"]')[0], '4321.09');
  setVal(selects[1], codes[1]);
  setVal($$('input[aria-label^="Credit for line"]')[0], '4321.09');
  await sleep(200);

  const checkBtn = await until(() => $('[data-testid="inbox-check"]'));
  if (!checkBtn) { fail('check button missing'); return report; }
  if (checkBtn.disabled) fail('check button disabled with a full classification and entry');
  click(checkBtn);
  const reveal = await until(() => $('[data-testid="inbox-reveal"]'));
  if (!reveal) { fail('nothing was revealed after the attempt'); return report; }
  if ($('[data-testid="inbox-post"]')) fail('a wrong entry offered a post button');
  report.steps.push('attempt 1 checked');

  // --- correct it from the model answer, then post -----------------------
  const showAnswer = buttons().find(b => b.textContent.includes('Show model answer'));
  if (!showAnswer) { fail('model answer not offered after a failed attempt'); return report; }
  click(showAnswer);
  const label = await until(() => [...document.querySelectorAll('p')].find(p => p.textContent.trim() === 'Model answer'));
  if (!label) { fail('model answer did not open'); return report; }
  const lines = [...label.parentElement.querySelectorAll('li')].map(li => {
    const t = li.textContent.trim();
    const side = t.startsWith('Dr') ? 'debit' : 'credit';
    const code = (t.match(/^(?:Dr|Cr)\s+(\S+)/) || [])[1] ?? '';
    const amounts = t.match(/\$[\d,]+(?:\.\d+)?/g) || [];
    const amount = amounts.length ? amounts[amounts.length - 1].replace(/[$,]/g, '') : '';
    return { side, code, amount };
  });
  if (lines.length < 2) { fail('model answer listed too few lines'); return report; }

  while (accountSelects().length < lines.length) {
    const add = buttons().find(b => b.textContent.includes('Add line'));
    if (!add) break;
    click(add);
    await sleep(120);
  }
  const finalSelects = accountSelects();
  const debits = $$('input[aria-label^="Debit for line"]');
  const credits = $$('input[aria-label^="Credit for line"]');
  for (let i = 0; i < finalSelects.length; i++) {
    const line = lines[i];
    if (!line) {
      setVal(finalSelects[i], '');
      setVal(debits[i], '');
      setVal(credits[i], '');
      continue;
    }
    setVal(finalSelects[i], line.code);
    setVal(debits[i], line.side === 'debit' ? line.amount : '');
    setVal(credits[i], line.side === 'credit' ? line.amount : '');
  }
  await sleep(250);

  const checkAgain = await until(() => $('[data-testid="inbox-check"]'));
  if (!checkAgain) { fail('check button disappeared'); return report; }
  if (checkAgain.disabled) fail('check disabled after correcting the entry');
  click(checkAgain);
  const postBtn = await until(() => $('[data-testid="inbox-post"]'));
  if (!postBtn) { fail('a correct entry never offered a post button'); return report; }
  click(postBtn);
  const confirmation = await until(() => {
    const main = $('main') ?? document;
    return [...main.querySelectorAll('p')].find(p => p.textContent.includes('Posted to the general ledger'));
  });
  if (!confirmation) { fail('posting produced no confirmation'); return report; }
  report.steps.push('posted to the ledger');

  // --- the record: first try and final try both readable -----------------
  const strip = await until(() => $('[data-testid="inbox-history"]'), 120);
  if (!strip) { fail('attempt history strip missing after posting'); return report; }
  const text = strip.textContent;
  if (!text.includes('#1') || !text.includes('#2')) fail('history does not list both attempts');
  if (!text.includes('posted INBX-')) fail('posted link missing from history');
  if (!text.includes('Correct')) fail('final response missing from history');
  if (!text.includes('Not yet') && !text.includes('Partly right')) fail('first response missing from history');
  report.steps.push('history shows first and final');

  return report;
})()
`;

/** Phase B: reload — the history is still there; a new queue starts clean. */
const SCENARIO_RELOAD = String.raw`
(async () => {
${HELPERS}
${OPEN_INBOX}

  const strip = await until(() => $('[data-testid="inbox-history"]'), 120);
  if (!strip) { fail('attempt history missing after a reload'); return report; }
  const text = strip.textContent;
  if (!text.includes('#1') || !text.includes('#2')) fail('first and final response not both available after reload');
  if (!text.includes('posted INBX-')) fail('posted link lost on reload');
  if (!text.includes('Correct')) fail('final response lost on reload');
  report.steps.push('history survived reload');

  const postedTag = await until(() =>
    $$('[data-testid="inbox-queue-item"]').find(li => li.textContent.includes('POSTED'))
  );
  if (!postedTag) fail('the reloaded queue does not mark the document as posted');

  // A new queue must start clean on screen — and must not take the old
  // sitting's record with it anywhere else.
  const newQueue = buttons().find(b => b.textContent.includes('New queue'));
  if (!newQueue) { fail('New queue button missing'); return report; }
  click(newQueue);
  await sleep(700);
  if ($('[data-testid="inbox-history"]')) fail('the new queue still shows the old document history');
  report.steps.push('new queue starts clean');

  return report;
})()
`;

/** Phase C: back to the first queue after the new one — history intact. */
const SCENARIO_AFTER_NEW_QUEUE = String.raw`
(async () => {
${HELPERS}
${OPEN_INBOX}

  // The reload restored the first queue (seed resets with the page). Its
  // history must come back exactly as it was: a new queue adds rows, it
  // never overwrites them.
  const strip = await until(() => $('[data-testid="inbox-history"]'), 120);
  if (!strip) { fail('history not restored after the new queue and a reload'); return report; }
  const text = strip.textContent;
  if (!text.includes('#1') || !text.includes('#2')) fail('a new queue overwrote the attempt history');
  if (!text.includes('posted INBX-')) fail('a new queue erased the posted link');
  if (!text.includes('Correct')) fail('the final response was lost');
  report.steps.push('history not overwritten by new queue');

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

    // Sign in first, on the app's origin, so the cookie lands here.
    await conn.send('Page.navigate', { url: `${BASE}/app` });
    await sleep(3500);
    const auth = await conn.evaluate(AUTH_EXPR);
    console.log('auth:', auth);
    if (String(auth).startsWith('failed')) {
      console.log('\nRESULT: FAIL');
      process.exitCode = 1;
      return;
    }

    await conn.send('Page.navigate', { url: `${BASE}/app` });
    await sleep(4500);
    const attempt = await conn.evaluate(SCENARIO_ATTEMPT);
    console.log('attempt:', JSON.stringify(attempt, null, 2));

    await conn.send('Page.navigate', { url: `${BASE}/app` });
    await sleep(4500);
    const reloaded = await conn.evaluate(SCENARIO_RELOAD);
    console.log('reloaded:', JSON.stringify(reloaded, null, 2));

    await conn.send('Page.navigate', { url: `${BASE}/app` });
    await sleep(4500);
    const afterNewQueue = await conn.evaluate(SCENARIO_AFTER_NEW_QUEUE);
    console.log('after new queue:', JSON.stringify(afterNewQueue, null, 2));

    const bad =
      (attempt.errors ?? []).length > 0 ||
      (reloaded.errors ?? []).length > 0 ||
      (afterNewQueue.errors ?? []).length > 0 ||
      (attempt.queueSize ?? 0) < 3 ||
      !attempt.steps?.includes('posted to the ledger') ||
      !attempt.steps?.includes('history shows first and final') ||
      !reloaded.steps?.includes('history survived reload') ||
      !reloaded.steps?.includes('new queue starts clean') ||
      !afterNewQueue.steps?.includes('history not overwritten by new queue');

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
