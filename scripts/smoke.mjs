/**
 * API contract checks against a running server.
 * Run: node scripts/smoke.mjs   (server must be up on :3000)
 *
 * Every expectation below FAILS the process if it is not met, so CI can
 * actually gate on this step rather than just printing statuses.
 */
const BASE = 'http://localhost:3000';
let failures = 0;

function check(label, actual, expected) {
  const ok = String(actual) === String(expected);
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} -> ${actual}${ok ? '' : ` (expected ${expected})`}`);
}

async function main() {
  const email = `node-${Date.now()}@example.com`;

  const reg = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Node Verify', email, password: 'password123' })
  });
  check('register', reg.status, 201);

  const setCookie = reg.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  check('cookie Secure', setCookie.includes('Secure'), 'true');
  check('cookie HttpOnly', setCookie.includes('HttpOnly'), 'true');

  const H = { Cookie: cookie };

  const coRes = await fetch(`${BASE}/api/companies`, { headers: H });
  const { companies } = await coRes.json();
  const c = companies[0];
  check('companies', coRes.status, 200);
  check('company seeded', !!c?.accounts?.length, 'true');

  // Prisma Decimal must serialise to a plain number, not a string.
  const amt = c.bankTransactions[0].amount;
  const opening = c.accounts[0].openingDr;
  check('bank.amount is number', typeof amt, 'number');
  check('openingDr is number', typeof opening, 'number');

  const cid = c.id;
  const post = (path, body) => fetch(`${BASE}/api/companies/${cid}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...H }, body: JSON.stringify(body)
  }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));

  // 1. Journals must reject account codes that are not on the chart.
  const ghost = await post('/journals', { reference: 'G', date: '2025-12-31', description: 'x',
    lines: [{ accountCode: '9999-NOPE', debit: 500, credit: 0 }, { accountCode: '2120', debit: 0, credit: 500 }] });
  check('ghost account rejected', ghost.status, 400);

  // 2. A bank line must not settle against a document of a different amount.
  const tx = c.bankTransactions.find(t => t.amount > 0);
  const doc = c.invoices.find(d => Math.abs(Math.abs(d.totalAmount) - Math.abs(tx.amount)) >= 0.005);
  if (tx && doc) {
    const mm = await post('/bank-feed', { bankTxId: tx.id, mode: 'MATCH_DOC', docId: doc.id });
    check('amount mismatch rejected', mm.status, 400);
  } else {
    check('amount mismatch pair present', false, true);
  }

  // 3. Depreciation can only be charged once per asset per year.
  const a = c.fixedAssets[0].id;
  const d1 = await post('/assets', { assetId: a, fiscalYear: 2025 });
  const d2 = await post('/assets', { assetId: a, fiscalYear: 2025 });
  check('dep #1', d1.status, 200);
  check('dep #2 rejected', d2.status, 409);

  // 4. A correct-amount match still works, and the SAME line cannot be
  //    reconciled twice afterwards (it is already RECONCILED).
  const txOk = c.bankTransactions.find(t => t.amount > 0);
  const docOk = c.invoices.find(d => d.type === 'INVOICE' && Math.abs(Math.abs(d.totalAmount) - Math.abs(txOk.amount)) < 0.005);
  if (txOk && docOk) {
    const ok = await post('/bank-feed', { bankTxId: txOk.id, mode: 'MATCH_DOC', docId: docOk.id });
    check('valid match', ok.status, 200);

    const again = await post('/bank-feed', { bankTxId: txOk.id, mode: 'MATCH_DOC', docId: docOk.id });
    check('second reconcile rejected', again.status, 409);
  } else {
    check('exact bank/doc pair present', false, true);
  }

  // 5. Exam answers must never reach the browser.
  const pq = await (await fetch(`${BASE}/api/exam/questions`)).json();
  const leaks = ['answer', 'expected', 'explanation', 'working'].filter(k => JSON.stringify(pq).includes(`"${k}"`));
  check('exam leak check', leaks.length ? `LEAK ${leaks}` : 'clean', 'clean');

  const sub = await (await fetch(`${BASE}/api/exam/submit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answersA: { Q1: 1 }, answersB: {} })
  })).json();
  check('exam submit solutions', !!sub.solutions, 'true');

  // 6. Logging out invalidates the session cookie.
  await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: H });
  const after = await fetch(`${BASE}/api/companies`, { headers: H });
  check('after logout', after.status, 401);

  console.log(failures === 0 ? '\nAll smoke checks passed.' : `\n${failures} smoke check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
