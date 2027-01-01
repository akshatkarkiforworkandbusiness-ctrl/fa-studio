/**
 * End-to-end check of the learning loop: diagnose → practise.
 *
 * Drives a headless Chrome over the DevTools Protocol. It reads which topics
 * the Journal Lab can actually generate on this chart, sits the ACCA paper,
 * and asserts three things in order:
 *
 *   1. the re-test queue is on screen before the clock starts;
 *   2. submitting produces a diagnosis covering every question on the paper;
 *   3. pressing "Generate a question on this" lands on the lab with that
 *      topic already selected and a journal editor ready.
 *
 * Step 3 is the one nothing else covers — the prescription is a handoff
 * between two sibling views, held in shell state, and a break in it would
 * leave the student on a lab they did not ask for.
 *
 * Run: node scripts/learning-loop-e2e.mjs   (server must be up on :3000)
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
const PORT = 9334;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchChrome() {
  if (!CHROME) {
    throw new Error(
      `No Chrome/Chromium found. Set CHROME_PATH to a Chrome binary.\nTried:\n  ${CHROME_CANDIDATES.join('\n  ')}`
    );
  }
  const profile = mkdtempSync(join(tmpdir(), 'fa-loop-'));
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
  const byText = (sel, text) => [...document.querySelectorAll(sel)].find(e => e.textContent.includes(text));
  const until = async (fn, tries = 80) => { for (let i = 0; i < tries; i++) { const v = fn(); if (v) return v; await sleep(150); } return null; };

  // Diagnosis area label -> the Journal Lab topic it prescribes. This is the
  // contract between the two views; the lab's own <select> proves which of
  // them this chart can actually generate.
  const PRESCRIBE = {
    'Accruals & cut-off': 'ACCRUALS',
    'Inventories': 'INVENTORY',
    'Non-current assets': 'NON_CURRENT_ASSETS',
    'Provisions & contingencies': 'PROVISIONS',
    'Errors, suspense & bank rec': 'ERRORS'
  };

  // --- what can this chart generate? -------------------------------------
  const labNav = await until(() => buttons().find(b => b.textContent.includes('Exam Journal Lab')));
  if (!labNav) { fail('lab nav item not found'); return report; }
  click(labNav);

  const topicSelect = await until(() =>
    [...document.querySelectorAll('select')].find(s => s.closest('label')?.textContent.includes('Topic'))
  );
  if (!topicSelect) { fail('topic select not found in the lab'); return report; }
  const available = [...topicSelect.options].map(o => o.value);
  report.availableTopics = available;
  report.steps.push('read available topics');

  // --- sit the paper ------------------------------------------------------
  const examNav = buttons().find(b => b.textContent.includes('ACCA FA CBE Exam'));
  if (!examNav) { fail('exam nav item not found'); return report; }
  click(examNav);

  const examHeading = await until(() => byText('h2', 'ACCA FA CBE Exam Simulator'));
  if (!examHeading) { fail('exam heading not found'); return report; }
  report.steps.push('opened exam');

  // 1. The queue has to be visible before the clock starts, or it never will be.
  const queueHeading = await until(() =>
    [...document.querySelectorAll('h3')].find(h =>
      h.textContent.includes('review queue') || h.textContent.includes('due for re-test') || h.textContent.includes('Nothing due')
    )
  );
  if (!queueHeading) fail('re-test queue panel missing before the paper starts');
  report.queueHeading = queueHeading ? queueHeading.textContent.trim() : null;
  report.steps.push('queue visible');

  const begin = buttons().find(b => b.textContent.includes('Begin'));
  if (!begin) { fail('begin button missing'); return report; }
  click(begin);
  await sleep(700);

  // Answer the first three questions. Whether they are right does not matter:
  // the diagnosis has to render either way.
  const headers = [...document.querySelectorAll('div')].filter(
    d => d.children.length === 0 && /^Q\d+ ·/.test(d.textContent.trim())
  );
  report.questionsFound = headers.length;
  if (headers.length < 3) { fail('could not find the first three question cards'); return report; }
  for (const h of headers.slice(0, 3)) {
    const opt = [...h.parentElement.querySelectorAll('button')].find(b => /^[A-D]\./.test(b.textContent.trim()));
    if (opt) click(opt);
  }
  await sleep(300);

  const submit = buttons().find(b => b.textContent.includes('Submit & Grade'));
  if (!submit) { fail('submit button missing'); return report; }
  click(submit);

  // 2. The diagnosis, covering the whole paper.
  const diagHeading = await until(() => byText('h3', 'Diagnosis by syllabus area'), 100);
  if (!diagHeading) { fail('diagnosis did not render after submitting'); return report; }
  report.steps.push('diagnosis rendered');

  const badges = [...document.querySelectorAll('li span')].filter(s =>
    ['Secure', 'Needs work', 'Weak'].includes(s.textContent.trim())
  );
  const areaLis = badges.map(b => b.closest('li')).filter(Boolean);
  report.areaCount = areaLis.length;
  if (areaLis.length < 5) fail('expected a verdict badge per area, got ' + areaLis.length);

  const secureShown = !!byText('div', 'areas secure');
  report.secureCounter = secureShown;
  if (!secureShown) fail('secure-area counter missing');

  // 3. Practise: an area the lab can actually serve, prescribed end to end.
  const candidates = [];
  for (const li of areaLis) {
    const label = [...li.querySelectorAll('span')].map(s => s.textContent.trim()).find(t => PRESCRIBE[t]);
    if (!label) continue;
    const btn = [...li.querySelectorAll('button')].find(b => b.textContent.includes('Generate a question on this'));
    const topic = PRESCRIBE[label];
    if (btn && available.includes(topic)) candidates.push({ label, topic, btn });
  }
  if (!candidates.length) { fail('no prescribable area is generatable on this chart'); return report; }
  const pick = candidates[0];
  report.prescribed = pick.topic;
  click(pick.btn);
  report.steps.push('pressed prescribe');

  const labHeading = await until(() => byText('h2', 'Exam Journal Lab'));
  if (!labHeading) { fail('did not navigate to the Journal Lab'); return report; }

  const applied = await until(() =>
    [...document.querySelectorAll('select')].find(s => s.closest('label')?.textContent.includes('Topic'))
  );
  if (!applied) { fail('topic select missing after prescribing'); return report; }
  report.appliedTopic = applied.value;
  if (applied.value !== pick.topic) {
    fail('expected topic ' + pick.topic + ' but the lab opened on ' + applied.value);
  }

  // A selected topic is only useful if a question was actually generated on it.
  const editor = await until(() => byText('button', 'Add line'));
  report.generated = !!editor;
  if (!editor) fail('no journal editor after prescribing a topic');
  report.steps.push('lab generated on prescribed topic');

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
      report.areaCount < 5 ||
      !report.prescribed ||
      report.appliedTopic !== report.prescribed ||
      !report.generated;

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
