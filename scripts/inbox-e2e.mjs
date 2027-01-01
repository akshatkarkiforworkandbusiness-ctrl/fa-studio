/**
 * End-to-end check of the Work Inbox.
 *
 * The unit tests prove that a document never names its treatment; this
 * proves the running app actually withholds it. It drives a headless Chrome
 * over the DevTools Protocol through the whole loop:
 *
 *   open the queue -> read a document with the syllabus area hidden ->
 *   classify it and post a balanced-but-wrong entry -> the area is revealed
 *   only now -> the entry is still wrong, so nothing can be posted ->
 *   open the model answer, redo the entry properly -> the post appears ->
 *   post it and the confirmation lands.
 *
 * Two properties are worth more than the rest: the topic label is absent
 * from the page *before* the attempt, and the Post button is absent until
 * the entry is actually right.
 *
 * Run: node scripts/inbox-e2e.mjs   (server must be up on :3000)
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
const PORT = 9336;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-inbox-'));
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

  // React owns these inputs; assigning .value directly is invisible to it.
  const setVal = (el, v) => {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const TOPIC_LABELS = [
    'Accruals & prepayments', 'Receivables & ECL', 'Inventory at NRV', 'Provisions',
    'Non-current assets', 'Revenue recognition', 'Errors & suspense'
  ];
  const seenLabels = text => TOPIC_LABELS.filter(l => text.includes(l));

  // --- open the inbox ----------------------------------------------------
  const nav = await until(() => buttons().find(b => b.textContent.includes('Work Inbox')));
  if (!nav) { fail('Work Inbox nav item not found'); return report; }
  click(nav);

  const heading = await until(() => [...document.querySelectorAll('h2')].find(h => h.textContent.includes('Work inbox')));
  if (!heading) { fail('inbox heading not found'); return report; }
  report.steps.push('opened inbox');

  // --- 1. a queue of documents arrived -----------------------------------
  const queue = await until(() => $$('[data-testid="inbox-queue-item"]'));
  if (!queue) { fail('inbox queue rendered nothing'); return report; }
  report.queueSize = queue.length;
  if (queue.length < 3) fail('queue holds only ' + queue.length + ' documents');

  const doc = await until(() => $('[data-testid="inbox-document"]'));
  if (!doc) { fail('source document panel missing'); return report; }
  if (!doc.textContent.trim().length) fail('document panel is empty');
  report.docRef = (doc.querySelector('span')?.textContent ?? '').trim();
  report.steps.push('queue and document render');

  // --- 2. the syllabus area is not on the page yet -----------------------
  // Scoped to what is actually being asked — the document, the choices and
  // the queue. The journal editor is deliberately excluded: it lists the
  // whole chart of accounts, and an account named "Provisions" is reference
  // material a bookkeeper has open, not a hint about this document.
  const questionText = () => [
    ($('[data-testid="inbox-document"]')?.textContent ?? ''),
    ($('[data-testid="inbox-classification"]')?.textContent ?? ''),
    ($('aside')?.textContent ?? '')
  ].join(' \n ');

  const before = questionText();
  const leaked = seenLabels(before);
  report.leakedBeforeAttempt = leaked;
  if (leaked.length) fail('topic label visible before any attempt: ' + leaked.join(', '));
  if (/record the /i.test($('[data-testid="inbox-document"]')?.textContent ?? '')) {
    fail('the document gives an instruction, not a fact');
  }
  report.steps.push('topic withheld before attempt');

  // --- 3. classify, then enter a balanced entry that is wrong ------------
  const radios = await until(() => $$('[data-testid="inbox-classification"] input[type="radio"]'));
  if (!radios || radios.length < 2) { fail('fewer than two classifications offered'); return report; }
  report.choices = radios.length;
  click(radios[0]);
  await sleep(120);
  if (!radios[0].checked) fail('classification did not register');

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

  // --- 4. only now does the topic appear ---------------------------------
  const reveal = await until(() => $('[data-testid="inbox-reveal"]'));
  if (!reveal) { fail('nothing was revealed after the attempt'); return report; }
  const after = questionText() + ' \n ' + ($('[data-testid="inbox-reveal"]')?.textContent ?? '');
  const shown = seenLabels(after);
  report.revealedTopic = shown;
  if (!shown.length) fail('attempt revealed no syllabus area');
  report.steps.push('topic revealed on attempt');

  // --- 5. a wrong entry cannot be posted ---------------------------------
  if ($('[data-testid="inbox-post"]')) fail('a wrong entry offered a post button');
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
  report.modelLines = lines.length;
  if (!lines.length) fail('model answer listed no lines');
  report.steps.push('model answer opened');

  // --- 6. redo it properly and post --------------------------------------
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
      // Extra rows must drop out of the answer, or the entry gains a line.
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
  report.steps.push('correct entry accepted');

  click(postBtn);
  const confirmation = await until(() => {
    const main = $('main') ?? document;
    return [...main.querySelectorAll('p')].find(p => p.textContent.includes('Posted to the general ledger'));
  });
  if (!confirmation) { fail('posting produced no confirmation'); return report; }
  report.steps.push('posted to the ledger');

  const postedTag = await until(() =>
    $$('[data-testid="inbox-queue-item"]').find(li => li.textContent.includes('POSTED'))
  );
  if (!postedTag) fail('the queue does not mark the document as posted');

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

    const bad =
      report.errors.length > 0 ||
      (report.queueSize ?? 0) < 3 ||
      (report.revealedTopic ?? []).length === 0 ||
      (report.modelLines ?? 0) < 2 ||
      !report.steps?.includes('posted to the ledger');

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
