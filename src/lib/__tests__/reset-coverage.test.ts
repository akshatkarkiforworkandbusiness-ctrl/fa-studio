import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Reset has to know about every table the scenario owns.
 *
 * Purchasing, payroll, staff and the stock card were added long after the
 * reset was written, and nothing told it: it cleared the four tables that
 * existed at the time and left the rest behind, so a reset handed back
 * orders and runs whose journals had just been deleted.
 *
 * This reads the schema rather than trusting the route's intentions, so a
 * table added tomorrow fails here until somebody has decided what reset
 * should do with it — which is the decision, not the deletion, that was
 * going missing.
 */

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

const schema = read('prisma', 'schema.prisma');
const resetRoute = read('src', 'app', 'api', 'companies', '[id]', 'reset', 'route.ts');
const appShell = read('src', 'components', 'AppShell.tsx');

/** Models carrying their own companyId: rows the scenario owns outright. */
function scenarioOwnedModels(): string[] {
  return schema
    .split(/^model /m)
    .slice(1)
    .map(chunk => ({ name: chunk.split(/[\s{]/)[0], body: chunk }))
    // The field declaration, not the relation line that also names it.
    .filter(m => /^\s+companyId\s+String/m.test(m.body))
    .map(m => m.name);
}

// Prisma exposes models in camelCase on the client; the schema names them
// in PascalCase. Normalise both sides so the comparison is about which
// table, not about how it is spelled.
const deleted = [...resetRoute.matchAll(/prisma\.(\w+)\.deleteMany/g)].map(m => m[1].toLowerCase());

// The chart of accounts is not operational data: it is what the workspace
// is, and rebuilding it would mean re-striking every opening balance.
// Anything else added here is a table reset has quietly stopped clearing.
const NOT_OPERATIONAL = ['ledgeraccount'];

test('the server reset clears every table the scenario owns', () => {
  const missing = scenarioOwnedModels().filter(
    name => !deleted.includes(name.toLowerCase()) && !NOT_OPERATIONAL.includes(name.toLowerCase())
  );
  assert.deepEqual(missing, [], `reset does not clear: ${missing.join(', ')}`);
});

test('the allowlist is the chart and nothing else', () => {
  const owned = scenarioOwnedModels();
  assert.ok(owned.some(name => name.toLowerCase() === 'ledgeraccount'), 'the chart should be scenario-owned');
  assert.equal(NOT_OPERATIONAL.length, 1, 'adding to the allowlist is a decision, not a fix');
});

test('the guest reset clears the same collections as the server', () => {
  const start = appShell.indexOf('async function handleResetCompany');
  assert.notEqual(start, -1, 'handleResetCompany not found');
  const next = appShell.indexOf('\n  async function ', start + 10);
  const body = appShell.slice(start, next === -1 ? start + 3000 : next);

  for (const field of [
    'purchaseOrders: []',
    'employees: []',
    'payrollRuns: []',
    // The opening layers come back with the reset: clearing them would
    // leave the guest card behind the guest ledger's opening debit, which
    // is the very mismatch this whole finding is about.
    'seed.movements.map',
    "inventoryPolicy: 'FIFO'",
    // The sign-off went with the journals it described.
    'statementReview: null'
  ]) {
    assert.ok(body.includes(field), `guest reset does not restore ${field}`);
  }
});
