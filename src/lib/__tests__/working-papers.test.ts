import test from 'node:test';
import assert from 'node:assert/strict';

import { MULTI_COMPANY_SCENARIOS } from '../scenarios';
import { computeFinancialStatements, computeGeneralLedger } from '../accounting-engine';
import type { JournalEntryRecord } from '../accounting-engine';
import { buildTrialBalance, buildWorkingPapers } from '../working-papers';
import type { LeadLine, WorkingPapers } from '../working-papers';

/** The reporting view: statements are struck with closing entries excluded. */
const papersFor = (slug: string, journals: JournalEntryRecord[] = []): WorkingPapers => {
  const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug);
  assert.ok(seed, `unknown scenario ${slug}`);
  const ledger = computeGeneralLedger(seed.accounts, journals, { excludeClosing: true });
  return buildWorkingPapers(ledger, computeFinancialStatements(ledger));
};

const SLUGS = MULTI_COMPANY_SCENARIOS.map(s => s.slug);

/**
 * Journals built only from accounts every chart carries — 1200 (asset),
 * 4000 (revenue), 5100 (salaries) and 2100 (trade payables) are on all
 * three, so the same movement can be posted against any of them.
 */
const movement: JournalEntryRecord[] = [
  {
    id: 'j1',
    reference: 'SI-001',
    date: '2025-06-30',
    description: 'Credit sale',
    sourceType: 'SALES',
    lines: [
      { accountCode: '1200', debit: 1000, credit: 0 },
      { accountCode: '4000', debit: 0, credit: 1000 }
    ]
  },
  {
    id: 'j2',
    reference: 'JE-002',
    date: '2025-07-15',
    description: 'Salaries accrued',
    sourceType: 'JOURNAL',
    lines: [
      { accountCode: '5100', debit: 400, credit: 0 },
      { accountCode: '2100', debit: 0, credit: 400 }
    ]
  }
];

test('every scenario produces working papers that tie out', () => {
  for (const slug of SLUGS) {
    const wp = papersFor(slug);
    const failed = wp.checks.filter(c => !c.ok);
    assert.deepEqual(
      failed.map(c => `${c.ref} ${c.label}: ${c.detail}`),
      [],
      `${slug} failed its tie-outs`
    );
    assert.equal(wp.unclaimed.length, 0, `${slug} has unclaimed accounts`);
  }
});

test('working papers still tie after real journals are posted', () => {
  for (const slug of SLUGS) {
    const wp = papersFor(slug, movement);
    const failed = wp.checks.filter(c => !c.ok);
    assert.deepEqual(failed.map(c => `${c.ref} ${c.label}: ${c.detail}`), [], slug);
    assert.equal(wp.unclaimed.length, 0, `${slug} left an account unclaimed after posting`);

    // The movement must actually show up — otherwise the checks above pass
    // on a ledger nothing happened to.
    const sale = wp.lines.find(l => l.ref === 'PL.1');
    assert.ok(sale, `${slug} has no revenue line`);
    assert.ok(
      sale.accounts.some(a => a.code === '4000' && a.amount >= 1000),
      `${slug}: the posted sale did not reach the revenue lead line`
    );
  }
});

test('no lead line ever disagrees with the statement it documents', () => {
  for (const slug of SLUGS) {
    const wp = papersFor(slug, movement);
    for (const line of wp.lines) {
      assert.ok(
        Math.abs(line.working - line.reported) < 0.005,
        `${slug} ${line.ref} ${line.label}: working ${line.working} vs reported ${line.reported}`
      );
    }
  }
});

test('every line is tickmarked and every reference resolves', () => {
  for (const slug of SLUGS) {
    const wp = papersFor(slug, movement);
    const tbRefs = new Set(wp.trialBalance.rows.map(r => r.ref));
    const lineRefs = new Set(wp.lines.map(l => l.ref));

    for (const line of wp.lines) {
      assert.ok(line.ticks.length > 0, `${slug} ${line.ref} carries no tickmark`);

      for (const tb of line.tbRefs) {
        assert.ok(tbRefs.has(tb), `${slug} ${line.ref} points at missing ${tb}`);
      }
      for (const f of line.footing) {
        assert.ok(lineRefs.has(f.ref), `${slug} ${line.ref} foots missing ${f.ref}`);
        assert.ok(f.sign === 1 || f.sign === -1, `${slug} ${line.ref} has a bad sign on ${f.ref}`);
      }
      // An account line and a subtotal are different kinds of proof.
      assert.ok(
        line.accounts.length > 0 || line.footing.length > 0,
        `${slug} ${line.ref} has neither accounts nor footing to stand on`
      );
    }
  }
});

test('retained earnings cross-references profit rather than the trial balance', () => {
  // The single most instructive line in a set of working papers: equity moves
  // because of the P&L, and nothing on the TB says so.
  for (const slug of SLUGS) {
    const wp = papersFor(slug, movement);
    const retained = wp.lines.find(l => l.label === 'Retained earnings c/f');
    assert.ok(retained, `${slug} has no retained earnings c/f line`);

    assert.ok(
      retained.footing.some(f => f.ref === 'PL.12' && f.sign === 1),
      `${slug}: retained earnings does not pick up profit for the period`
    );
    assert.ok(retained.ticks.includes('X'), `${slug}: the cross-reference is not tickmarked X`);
    assert.ok(!retained.ticks.includes('T'), `${slug}: a subtotal must not claim agreement to the TB`);
    assert.equal(retained.accounts.length, 0, `${slug}: c/f is derived, not a TB account`);
  }
});

test('trial balance rows cover every account and foot to nil net', () => {
  for (const slug of SLUGS) {
    const seed = MULTI_COMPANY_SCENARIOS.find(s => s.slug === slug);
    assert.ok(seed, `unknown scenario ${slug}`);
    const ledger = computeGeneralLedger(seed.accounts, [], { excludeClosing: true });
    const tb = buildTrialBalance(ledger);

    assert.equal(tb.rows.length, seed.accounts.length, `${slug}: a TB row is missing`);
    assert.equal(new Set(tb.rows.map(r => r.code)).size, tb.rows.length, `${slug}: duplicate row`);
    assert.ok(tb.balanced, `${slug}: Dr ${tb.totalDr} != Cr ${tb.totalCr}`);

    // Every row carries a cross-reference the lead schedule can point at.
    assert.equal(new Set(tb.rows.map(r => r.ref)).size, tb.rows.length, `${slug}: duplicate TB ref`);
  }
});

test('the lead schedule documents both statements, not just one', () => {
  const wp = papersFor('meridian-retail', movement);
  const refs: Record<string, Set<string>> = {};
  for (const line of wp.lines) {
    refs[line.statement] ??= new Set();
    refs[line.statement].add(line.ref);
  }
  assert.ok((refs['P&L']?.size ?? 0) >= 10, 'profit or loss is under-documented');
  assert.ok((refs['SOFP']?.size ?? 0) >= 10, 'statement of financial position is under-documented');

  // Subtotals must foot to their own components, and the top of each
  // statement must be one of them.
  const total = (l: LeadLine) => l.footing.reduce((s, f) => {
    const c = wp.lines.find(x => x.ref === f.ref);
    return s + (c ? f.sign * c.reported : 0);
  }, 0);
  const assets = wp.lines.find(l => l.label === 'Total assets');
  const el = wp.lines.find(l => l.label === 'Total equity and liabilities');
  assert.ok(assets && el);
  assert.ok(Math.abs(total(assets) - assets.reported) < 0.005, 'total assets does not foot');
  assert.ok(Math.abs(total(el) - el.reported) < 0.005, 'equity + liabilities does not foot');
});
