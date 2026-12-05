import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/auth';
import { MULTI_COMPANY_SCENARIOS, type ScenarioSeed } from '../src/lib/scenarios';

const prisma = new PrismaClient();

export async function provisionUserScenarios(userId: string) {
  for (const s of MULTI_COMPANY_SCENARIOS) {
    const existing = await prisma.companyScenario.findUnique({
      where: { userId_slug: { userId, slug: s.slug } }
    });
    if (existing) {
      await backfillMissingAccounts(existing.id, s);
      continue;
    }

    await prisma.companyScenario.create({
      data: {
        userId,
        slug: s.slug,
        name: s.name,
        industry: s.industry,
        currency: s.currency,
        fiscalYearEnd: s.fiscalYearEnd,
        description: s.description,
        accounts: { create: s.accounts },
        invoices: { create: s.invoices },
        bankTransactions: { create: s.bankTransactions },
        fixedAssets: { create: s.fixedAssets }
      }
    });
  }
}

/**
 * Add any chart-of-accounts entries introduced since the company was seeded.
 *
 * New features post to accounts (the loss allowance, revaluation surplus,
 * suspense) that did not exist when earlier companies were created. Without
 * this, a company seeded before the change would fail every posting with
 * "unknown account code". The additions carry nil opening balances, so the
 * trial balance is unchanged by them.
 */
async function backfillMissingAccounts(companyId: string, scenario: ScenarioSeed) {
  const existing = await prisma.ledgerAccount.findMany({
    where: { companyId },
    select: { code: true }
  });
  const have = new Set(existing.map(a => a.code));
  const missing = scenario.accounts.filter(a => !have.has(a.code));
  if (missing.length === 0) return;

  await prisma.ledgerAccount.createMany({
    data: missing.map(a => ({ companyId, ...a }))
  });
}

async function main() {
  const demoEmail = 'student@fastudio.app';
  let user = await prisma.user.findUnique({ where: { email: demoEmail } });
  if (!user) {
    user = await prisma.user.create({
      data: {
        email: demoEmail,
        name: 'Alex Rivera (ACCA Student)',
        passwordHash: hashPassword('fastudio2025')
      }
    });
  }
  await provisionUserScenarios(user.id);
  console.log('FA Studio seed completed! Demo login: student@fastudio.app / fastudio2025');
}

main()
  .catch(err => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
