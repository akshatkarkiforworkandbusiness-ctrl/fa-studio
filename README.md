# FA Studio — Financial Accounting Cloud Simulation & ACCA FA Prep

A **Next.js (App Router) + TypeScript + Tailwind CSS + Prisma** application that pairs a
multi-company double-entry accounting sandbox with an ACCA FA (September 2026 – June 2027)
IFRS reference hub and CBE exam simulator.

Modelled on modern cloud bookkeeping workflows and the
[ACCA Study Hub](https://www.accaglobal.com/gb/en/student/your-study-options/studyhub.html).

> **Routes:** `/` is the landing page · `/app` is the workspace.

## Key features

- **3 multi-company scenarios** — Meridian Retail Ltd (Retail), CloudPulse SaaS Inc. (B2B SaaS —
  IFRS 15 deferred revenue, IAS 38 software capitalisation) and Atlas Precision Manufacturing Co.
  (IAS 16 heavy plant, IAS 37 warranty provisions). Each has its own chart of accounts, bank feed,
  invoices and asset register.
- **Bank feed auto-matching** — match incoming statement lines against open AR
  invoices / AP bills, plus one-click coding for bank fees, standing orders and interest.
- **Invoicing (AR) & supplier bills (AP)** — automatic sales tax and double-entry posting.
- **Fixed asset register (IAS 16 / IAS 38)** — cost, accumulated depreciation, NBV, straight-line
  vs reducing balance, one-click annual depreciation runs.
- **Live financial statements** — profit or loss with an **IAS 1 ⇄ [IFRS 18](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-18-presentation-and-disclosure-in-financial-statements/)**
  (operating / investing / financing) toggle, statement of financial position, ratio analysis, and an
  **[IAS 7](https://www.ifrs.org/issued-standards/list-of-standards/ias-7-statement-of-cash-flows/)**
  statement of cash flows built from the live journal set — indirect method, with interest paid shown
  as financing and interest received as investing per the IFRS 18 amendments.
- **Internship missions** — each company opens with a manager's brief and six guided close steps,
  each tied to an ACCA chapter, with "back-on-track" journals that post the correct entry and
  explain the reasoning.
- **Work inbox — work that arrives, instead of work you pick** — every other practice surface
  starts with you choosing a topic from a menu, so the standard you need is on screen before you
  have read a word of the question. The inbox hands over source documents instead: read what
  happened, decide *what it is*, then post the entry. The syllabus area stays off the page until
  you have committed — a document states facts and never names the treatment, and the wrong
  classifications offered beside the right one are other real treatments rather than filler.
  Nothing is marked until you press Check, and nothing reaches the ledger until the entry is right.
- **Purchase cycle — order, receive, invoice, three-way match** — the procure-to-pay loop a
  purchase ledger actually runs. Raising an order posts nothing, because a commitment is not a
  transaction; the delivery is recorded against it as it happened, short when it arrived short;
  only then can a supplier bill be posted. The match compares what was **ordered**, what was
  **received** and what was **billed**, line by line, and is re-run server-side on every post — a
  request that skips the browser still cannot get a bill for goods that never arrived past the
  control, and the refusal names the line at fault. The posted bill is struck from what arrived,
  not from what was ordered, so the difference between the two figures is the whole test. Sales
  invoices and supplier bills can then be reversed with **credit and debit notes** that link back
  to the document they undo, bracket their figures the way a ledger does, net off in the tax and
  sub-ledger controls, and never record the original a second time.
- **Payroll — gross, net and cost** — the recurring job every accountant runs, and the one place
  where three figures that are routinely blurred into one are never the same number: what the
  employee **earns**, what they **take home**, and what the business **costs**. Set up the people
  and their pension rates, run a period, and the preview is computed by the *same function the
  server posts with*, from the same year-to-date figures — so the numbers you approve are the
  numbers that reach the ledger. The 2025 withholding rules are the real ones, and the two details
  people get wrong are modelled properly: the Social Security wage base and the Additional Medicare
  threshold are **annual**, so a period's withholding depends on what has already been paid this
  year (someone who crosses $176,100 in November stops accruing in November, not in January), and a
  pre-tax pension contribution reduces income tax but **not** Social Security or Medicare. A period
  can only be posted once. The run then settles in two independent steps — pay the staff, then remit
  what was withheld for them — because paying your employees does not discharge the tax you took
  from them; only after both does every liability the run created read nil, and the cash the
  business finally parts with equals the **employer cost** rather than gross pay.
- **Inventory — IAS 2 cost formulas** — the one area of the syllabus where the same inputs have two
  correct answers. 100 units at $10, then 50 at $12, then 120 issued costs **$1,240 under FIFO** and
  **$1,280 under weighted average**: both are right, they answer different questions, and only one
  of them can reach the ledger. The card values the same history both ways at once, so the
  comparison is the point rather than a toggle, and it shows the layers FIFO actually consumed
  (`100 @ $10.00 + 20 @ $12.00`) so the figure follows from the history instead of appearing out of
  a total. Neither formula invents value — each splits the same receipts between cost of sales and
  closing stock. An issue beyond the stock on hand is refused with the shortage named, because a
  card that runs below zero is describing stock the business does not have. The formula is free to
  choose until something has been valued on the ledger, after which it is an accounting policy:
  changing it would restate every issue already posted (IAS 8). Closing stock is then tested
  against net realisable value and written down through Impairment & Write-Down Expense — a
  write-down takes value off the shelf without taking units off it, and because the card carries
  the loss forward, a second test at the same NRV finds nothing left to charge rather than writing
  the same loss down twice.
- **Supplier statement reconciliation** — the external confirmation that sits on the other side of
  Trade Payables. The supplier's printout and your own day book for the same month are held as two
  independent records, because a total derived from the other would make the exercise vanish: their
  statement says you owe **$10,050**, your books say **$10,350**, and the $300 has to be explained
  item by item. Five candidates are put forward as explanations and only three survive checking
  both lists — a payment both sides have already credited, under two different references, is not a
  difference at all, and an invoice belonging to next period is on neither list. The worksheet moves
  your balance towards theirs and must foot to the penny; accepting an item that is already agreed
  *widens* the gap instead of closing it, so the arithmetic is the marker rather than a verdict the
  screen hands over. **Which list a candidate belongs on never reaches the browser** — working that
  out is the judgement being tested. A reconciliation posts nothing: it says what to fix, and the
  correction is made through the ledger like any other entry.
- **Document review before close** — a batch of six supplier documents arrives with the problems
  that make the job a job: one dated **after the year end** so it is next period's cost, one raised
  above the approval threshold and **never signed off**, and one purchase **keyed twice** under two
  invoice numbers with the same stock code, the same figure and the same day. Each is dispositioned
  — post, defer, return, reject — and the batch is released as one. **Nothing is judged as it is
  chosen**: per-document feedback would reduce reading a date against a year end to trying four
  answers until one is accepted, so a wrong batch posts nothing at all, not even the five it got
  right. The findings then say *what kind* of error slipped through — a cut-off, a missing approval,
  a duplicate — **and never which document carries it**, because finding the date that slipped past
  is the reading the exercise is for. A batch that clears posts its documents to the ledger as
  matched bill-and-journal pairs, so the sub-ledger and Trade Payables move in step, and it locks
  once processed: a decision cannot be quietly undone after the books have moved.
- **Exam Journal Lab** — generates complex exam-style journals and period-end adjustments from a
  seeded pool, so no two questions are alike. The student works the entry against a progressive
  three-rung hint ladder, checks it for partial credit, and posts it to the live ledger — where the
  financial statements recompute immediately. **Model answers are computed by the same tested
  builders the rest of the app uses, never typed in by hand**, and every event is generated against
  the chart of accounts it will post to: `2120` is *Accruals* in one company and *Deferred
  Subscription Revenue* in another, so events are probed by account name as well as code.
- **ACCA FA study hub & CBE simulator** — grounded in the
  [ACCA FA/FFA September 2026 – June 2027 syllabus](https://www.accaglobal.com/content/dam/acca/global/PDF-students/fia/studyguides/fa_ffa_s26_j27_syllabus_and_study_guide.pdf)
  and official IFRS Foundation standards.
- **Learning loop — diagnose → practise → retest** — the paper scores itself by syllabus area
  instead of one lump sum, and every area that is not secure carries its own next step: the IFRS
  note it comes from, plus a Journal Lab question generated on that topic (or the tab where those
  figures live). Before the clock starts, a re-test queue lists every question whose most recent
  answer was wrong, most-missed first. The queue is derived from attempt history rather than a
  separate table, so it drains on its own as the student proves themselves; an area clears once it
  reaches 75%.
- **Working papers** — the artefact a real accountant hands over: the trial balance, and a lead
  schedule behind every line of the statements naming the accounts and trial-balance references it
  is built from. Tickmarks record how each figure was proved — `T` agreed to trial balance, `F`
  footed, `X` cross-referenced — and five tie-outs must pass for the set to be trustworthy.
  Nothing is asserted by hand: every line is recomputed from the ledger and checked against what
  the statement reports, so a mismatch turns up in red rather than quietly agreeing with itself.

## Quick start

```bash
npm install
cp .env.example .env
#    1. paste a Postgres URL into DATABASE_URL — a free Neon database (the same
#       one you later hand to Vercel) or Postgres you run yourself
#    2. append a real AUTH_SECRET — production refuses to start without one
node -e "console.log('AUTH_SECRET=\"' + require('crypto').randomBytes(32).toString('hex') + '\"')" >> .env

npm run db:push     # create the schema
npm run db:seed     # demo student + 3 companies
npm test            # accounting engine unit tests
npm run dev         # http://localhost:3000
```

Demo login (local development only — the account exists only if you seed it with `ENABLE_DEMO_SEED=1 npm run db:seed`; CI and production never create it): `student@fastudio.app` / `fastudio2025`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js dev, production build, production server |
| `npm test` | Unit tests (`node --test`) — accounting engine, period-end, IFRS/IAS, missions, controls, Journal Lab, learning loop, working papers, work inbox, source documents, purchase cycle, payroll, inventory costing, supplier reconciliation, document review, reset coverage, statement sign-off, study mastery states, exam session (307 tests) |
| `npm run lint` | ESLint via `next/core-web-vitals` + `next/typescript` |
| `npm run db:push` / `db:seed` / `db:studio` | Prisma schema, seed data, database GUI |
| `node scripts/smoke.mjs` | Live API contract test — run against a started server |
| `node scripts/reversal-test.mjs` | Reversal / audit-trail test — run against a started server |
| `node scripts/scale-e2e.mjs` | Scale and pagination contract (F-16) — a seeded workspace of tens of thousands of journal lines: the initial payload stays the ledger core with server-computed KPIs, one module request returns only that screen's records, and cursor pages walk without overlap |
| `node scripts/practice-lab-e2e.mjs` | Headless-Chrome test of the Exam Journal Lab — solves and posts every entry, then asserts the statements moved |
| `node scripts/learning-loop-e2e.mjs` | Headless-Chrome test of the learning loop — re-test queue before the paper, by-area diagnosis after it, prescription into the Journal Lab |
| `node scripts/working-papers-e2e.mjs` | Headless-Chrome test of the working papers — tie-outs, trial balance footing, lead schedule lines and tickmarks |
| `node scripts/inbox-e2e.mjs` | Headless-Chrome test of the work inbox — the topic is off the page before the attempt, revealed only after it, and a wrong entry cannot be posted |
| `node scripts/inbox-history-e2e.mjs` | Headless-Chrome test of the inbox attempt history (F-15) — signed in, an item attempted wrongly then corrected and posted, the history strip holding first and final response across a reload, and a new queue adding rows instead of overwriting them |
| `node scripts/purchase-cycle-e2e.mjs` | Headless-Chrome test of the purchase cycle — a short delivery, an over-billed invoice refused and the line named, the block lifting once it is corrected, and the posted bill carrying what arrived rather than what was ordered |
| `node scripts/payroll-e2e.mjs` | Headless-Chrome test of payroll — gross, net and cost staying three different figures, cash out equaling the employer cost, a period refused when posted twice, paying the staff leaving the withholding outstanding, and remittance clearing it |
| `node scripts/inventory-e2e.mjs` | Headless-Chrome test of the stock card — one history valued both ways with neither formula inventing value, the layers FIFO consumed shown on the issue, an over-issue refused with the shortage named, the cost formula locked once stock is valued, and a write-down reducing value without reducing units |
| `node scripts/statement-e2e.mjs` | Headless-Chrome test of the supplier statement reconciliation — both printouts read side by side, the $300 gap stated from the lists rather than typed in, an item both sides have already agreed refused as an explanation, and the worksheet closing to nil |
| `node scripts/review-e2e.mjs` | Headless-Chrome test of document review — six documents read against the stated rules, a batch with one wrong decision refused with the cut-off named and no document named, and the corrected batch processed and locked |

## Architecture

```
src/
  app/
    page.tsx                 landing page (static, no app bundle)
    app/page.tsx             the workspace
    error.tsx                render error boundary
    not-found.tsx            404
    api/                     route handlers (auth, companies, exam, progress)
  components/                AppShell + one component per view
  lib/
    accounting-engine.ts     double-entry ledger, statements, ratios, depreciation
    exam-bank.ts             SERVER-ONLY question bank + marking key
    company-rules.ts         ownership checks, account-code validation, money helpers
    account-codes.ts         control-account registry (no scattered magic numbers)
    rate-limit.ts            fixed-window limiter
    serialize.ts             Decimal → number at the API boundary
prisma/schema.prisma         PostgreSQL in dev and production
```

**Money is stored as `Decimal`** and converted to plain numbers only at the API boundary, so
values round-trip exactly and the client always receives a `number`.

**Every company-scoped route** loads through `loadOwnedCompany()`, which scopes the query to the
authenticated user — a foreign company id returns 404 rather than leaking its existence.

## Accounting integrity

The sandbox refuses to produce wrong numbers rather than silently accepting them:

- **Account codes are validated** against the company's chart of accounts before a journal is
  created. Previously an unknown code was accepted and then dropped by the ledger, leaving the
  trial balance out of balance with no error raised.
- **Bank reconciliation checks amounts.** Matching a $7,200 receipt to a $4,500 bill is rejected —
  it would have overstated cash while marking the wrong document paid. Wrong-direction matches
  (a receipt against a supplier bill) are rejected too.
- **Depreciation is idempotent.** `lastDepYear` is enforced server-side; a repeat POST for the
  same fiscal year returns `409` instead of double-charging.
- **Entries are reversed, never deleted.** `POST /journals/reverse` posts an equal-and-opposite
  contra entry, records the link both ways, and rolls back the linked record (PAID → OPEN,
  RECONCILED → UNMATCHED, accumulated depreciation written back down). The audit trail has no
  holes.

## Security

- **`AUTH_SECRET` is required in production.** Missing, placeholder, or under 32 characters
  raises a clear error on first use instead of silently signing sessions with a known string.
- **Server-side session invalidation.** Cookies carry a `sessionVersion` that is incremented on
  logout, so a stolen token dies with the session rather than surviving its 7-day expiry.
- **Rate limiting** on login (10 / 15 min), register (5 / hour) and exam submission (20 / hour),
  keyed by IP. In-memory and per-process — swap `rate-limit.ts` for Redis behind multiple nodes.
- **Exam answers never reach the browser.** The marking key lives in a server-only module;
  `/api/exam/questions` serves a stripped copy and `/api/exam/submit` grades server-side and
  returns worked solutions only after submission.
- **`scrypt` password hashing** with per-user salt and `timingSafeEqual` comparison; HMAC-SHA256
  signed HTTP-only `SameSite=Lax` cookies.
- **Security headers** — `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, HSTS,
  `Permissions-Policy`.

## Continuous integration

`.github/workflows/ci.yml` runs two parallel jobs on every push to `main` and
on every pull request:

| Job | Steps |
| --- | --- |
| **quality** | `npm ci` → `prisma generate` → `lint` → `tsc --noEmit` → `npm test` |
| **e2e** | `npm ci` → `prisma db push` → `next build` → start the production server → `smoke.mjs` (231 contract checks) → `reversal-test.mjs` (23 audit-trail checks) → `scale-e2e.mjs` (scale & pagination contract: initial payload stays the ledger core, module pages stay pure, cursors do not overlap) → `practice-lab-e2e.mjs` (browser test: solve, post, statements move) → `learning-loop-e2e.mjs` (browser test: queue, diagnosis, prescription) → `working-papers-e2e.mjs` (browser test: tie-outs, trial balance, lead schedule) → `inbox-e2e.mjs` (browser test: topic withheld until attempted, correct entry required to post) → `inbox-history-e2e.mjs` (browser test: attempt history survives a reload, a new queue never overwrites it) → `purchase-cycle-e2e.mjs` (browser test: over-billing refused, match cleared on correction, bill struck at the received value) → `payroll-e2e.mjs` (browser test: three figures kept apart, cash out equals employer cost, duplicate period refused, two-step settlement, ruleset labelled with its jurisdiction and effective period) → `inventory-e2e.mjs` (browser test: one history valued both ways, over-issue refused, formula locked after valuation, write-down without losing units) → `statement-e2e.mjs` (browser test: two lists read side by side, gap stated at -$300, an agreed item refused as an explanation, reconciliation closing to nil) → `review-e2e.mjs` (browser test: a batch refused while one decision is wrong, findings naming the cut-off but never the document, corrected batch processed and locked) |

The e2e job runs against a `postgres:16-alpine` service container — the same
provider as production, so these tests exercise the real `Decimal` and
constraint behaviour rather than a SQLite stand-in.

## Production deployment (Vercel + Neon)

Postgres is used in **every** environment, local development included. Vercel's
filesystem is read-only and ephemeral: a SQLite file there is discarded on each
cold start, so every account and journal entry would silently vanish.

1. **Create a database.** A free [Neon](https://neon.tech) project — copy the
   *pooled* connection string (it ends in `?sslmode=require`). Use the same URL
   locally, and dev and production behave identically.

2. **Create the tables once**, against that URL:

   ```bash
   DATABASE_URL="<neon-pooled-url>" npx prisma db push
   ```

3. **Import the repo into Vercel** and set these environment variables:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | the Neon pooled connection string |
   | `AUTH_SECRET` | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
   | `NEXT_PUBLIC_SITE_URL` | `https://<your-app>.vercel.app` (used for `metadataBase`) |

4. **Deploy.** Vercel detects Next.js and runs `prisma generate && next build`
   from `package.json`. There is deliberately no `vercel.json` — no
   configuration is actually required, and adding one would only duplicate what
   Vercel already infers.

> **Serverless caveat:** the rate limiter in `src/lib/rate-limit.ts` is
> in-memory, so on Vercel its counters reset on every cold start and are not
> shared between instances. It still throttles a burst inside one instance, but
> it is not a global guarantee — swap in Upstash or Redis if you need a hard
> limit.

## Brand assets

- `public/brand/fa-studio-logo.jpg` — high-resolution logo.
- `public/brand/fa-studio-mark.svg` — vector mark, also wired as the favicon.

## Disclaimer

An independent study project. Not affiliated with, endorsed by, or connected to ACCA or the
IFRS Foundation. Standard references link to official sources.
