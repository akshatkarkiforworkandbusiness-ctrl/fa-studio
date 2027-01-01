/**
 * Scale and pagination contract (F-16).
 *
 * Seeds a workspace with tens of thousands of journal lines and thousands
 * of documents, then proves the three things the audit asked for:
 *
 *   1. the browser's initial payload stays the ledger core — subledger
 *      rows are not on it — and answers well inside a responsive budget;
 *   2. one module request returns only that screen's records, never the
 *      rest of the workspace;
 *   3. cursor pagination walks a large module without overlap.
 *
 * Run: node scripts/scale-e2e.mjs   (server must be up on :3000)
 */
import { PrismaClient } from '@prisma/client';

const BASE = 'http://localhost:3000';
let failures = 0;

function check(label, actual, expected) {
  const ok = String(actual) === String(expected);
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} -> ${actual}${ok ? '' : ` (expected ${expected})`}`);
}

const JOURNALS = 6000; // 18,000 journal lines — "tens of thousands"
const DOCS = 5000; // subledger rows the initial payload must not carry
const BATCH = 2000; // keep every INSERT under Postgres' bind-parameter cap

async function createManyChunked(model, data) {
  for (let i = 0; i < data.length; i += BATCH) {
    await model.createMany({ data: data.slice(i, i + BATCH) });
  }
}

async function main() {
  const prisma = new PrismaClient();
  let email = null;
  try {
    email = `scale-${Date.now()}@example.com`;
    const reg = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Scale Test', email, password: 'password123' })
    });
    check('register', reg.status, 201);
    const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
    const H = { Cookie: cookie };

    const { companies } = await (await fetch(`${BASE}/api/companies`, { headers: H })).json();
    const cid = companies[0].id;

    // Bulk rows carry explicit ids so both tables fill in a handful of
    // batched inserts rather than one round trip per journal.
    const entries = [];
    const lines = [];
    for (let i = 0; i < JOURNALS; i++) {
      const jid = `scale-j-${i}`;
      entries.push({
        id: jid,
        companyId: cid,
        reference: `SCALE-${i}`,
        date: '2025-06-15',
        description: 'Scale-test posting',
        sourceType: 'MANUAL'
      });
      lines.push({ journalEntryId: jid, accountCode: '1200', debit: 100, credit: 0 });
      lines.push({ journalEntryId: jid, accountCode: '4100', debit: 0, credit: 60 });
      lines.push({ journalEntryId: jid, accountCode: '4110', debit: 0, credit: 40 });
    }
    const docs = [];
    for (let i = 0; i < DOCS; i++) {
      docs.push({
        id: `scale-inv-${i}`,
        companyId: cid,
        type: 'INVOICE',
        number: `SC-INV-${i}`,
        counterparty: `Scale Customer ${i % 50}`,
        issueDate: '2025-06-01',
        dueDate: '2025-07-01',
        netAmount: 100,
        taxRate: 0,
        taxAmount: 0,
        totalAmount: 100,
        accountCode: '4100',
        status: i % 2 === 0 ? 'OPEN' : 'PAID'
      });
    }

    console.log(`seeding ${JOURNALS} journals / ${JOURNALS * 3} lines and ${DOCS} documents...`);
    const tSeed = Date.now();
    await createManyChunked(prisma.journalEntry, entries);
    await createManyChunked(prisma.journalLine, lines);
    await createManyChunked(prisma.invoiceOrBill, docs);
    console.log(`seeded in ${Date.now() - tSeed}ms`);

    // ---- 1. the initial payload is the ledger core, not the subledgers
    const t0 = Date.now();
    const coreRes = await fetch(`${BASE}/api/companies?view=core`, { headers: H });
    const coreMs = Date.now() - t0;
    const coreText = await coreRes.text();
    const coreBytes = Buffer.byteLength(coreText);
    const core = JSON.parse(coreText);

    const t1 = Date.now();
    const fullRes = await fetch(`${BASE}/api/companies`, { headers: H });
    const fullMs = Date.now() - t1;
    const fullBytes = Buffer.byteLength(await fullRes.text());

    check('core status', coreRes.status, 200);
    const c0 = core.companies[0];
    check('core keeps the whole ledger', c0.journals.length >= JOURNALS, 'true');
    check('core leaves subledgers out', c0.invoices === undefined && c0.movements === undefined, 'true');
    check('core carries dashboard kpis', typeof c0.kpis.unmatchedBankCount, 'number');
    check('core smaller than full payload', coreBytes < fullBytes, 'true');
    check('core within size budget', coreBytes < 8 * 1024 * 1024, 'true');
    check('core within time budget', coreMs < 10000, 'true');
    console.log(`  core ${coreBytes} bytes / ${coreMs}ms — full ${fullBytes} bytes / ${fullMs}ms`);

    // ---- 2. one module request returns only that screen's records
    const modRes = await fetch(`${BASE}/api/companies/${cid}/modules?name=invoices&limit=50`, { headers: H });
    const mod = await modRes.json();
    check('module status', modRes.status, 200);
    check('module page size', mod.items.length, 50);
    check('module reports more pages', mod.hasMore, 'true');
    check('module has a cursor', mod.nextCursor ? 'string' : 'missing', 'string');
    check(
      'module carries that screen only',
      mod.items[0]?.number !== undefined && mod.journals === undefined && mod.movements === undefined,
      'true'
    );
    check('module money serialised', typeof mod.items[0]?.totalAmount, 'number');

    // ---- 3. the cursor walks the module without overlap
    const page2Res = await fetch(
      `${BASE}/api/companies/${cid}/modules?name=invoices&limit=50&cursor=${encodeURIComponent(mod.nextCursor)}`,
      { headers: H }
    );
    const page2 = await page2Res.json();
    const page1Ids = new Set(mod.items.map(i => i.id));
    const overlap = page2.items.filter(i => page1Ids.has(i.id)).length;
    check('page 2 size', page2.items.length, 50);
    check('pages do not overlap', overlap, 0);

    // The journal history pages the same way — the audit named both
    // histories, and entries carry their lines with them.
    const jRes = await fetch(`${BASE}/api/companies/${cid}/modules?name=journals&limit=10`, { headers: H });
    const jPage = await jRes.json();
    check('journal page size', jPage.items.length, 10);
    check('journal page carries lines', Array.isArray(jPage.items[0]?.lines), 'true');
    check('journal page has a cursor', typeof jPage.nextCursor, 'string');

    // ---- refusals: unknown names are not guessed at, strangers do not read
    const bad = await fetch(`${BASE}/api/companies/${cid}/modules?name=employees`, { headers: H });
    check('unknown module refused', bad.status, 400);
    const anon = await fetch(`${BASE}/api/companies/${cid}/modules?name=invoices`);
    check('anonymous module read refused', anon.status, 401);
  } finally {
    if (email) {
      const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
      if (user) {
        // Journals, lines and documents cascade from the companies; the
        // user row goes last so nothing orphans.
        await prisma.companyScenario.deleteMany({ where: { userId: user.id } });
        await prisma.user.delete({ where: { id: user.id } });
      }
    }
    await prisma.$disconnect();
  }

  console.log(failures === 0 ? '\nAll scale checks passed.' : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
