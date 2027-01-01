'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard, Briefcase, Landmark, FileText, HardDrive, BookOpen, BarChart3,
  GraduationCap, ClipboardCheck, LogIn, LogOut, Building2, Menu, CalendarClock,
  Receipt, Lightbulb, Link2, NotebookPen, FileCheck2, Inbox, Truck, Users, Boxes,
  FileSpreadsheet, FileWarning
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { AuthModal, type AuthUser } from './AuthModal';
import { DashboardView } from './DashboardView';
import { InternshipMissionView } from './InternshipMissionView';
import { BankFeedView } from './BankFeedView';
import { InvoicesBillsView, type CreateDocPayload, type InvoiceRecord } from './InvoicesBillsView';
import { PurchaseCycleView } from './PurchaseCycleView';
import { PayrollView } from './PayrollView';
import { InventoryView } from './InventoryView';
import { SupplierStatementView } from './SupplierStatementView';
import { DocumentReviewView } from './DocumentReviewView';
import {
  STOCK_SOURCE,
  buildIssueJournal,
  buildReceiptJournal,
  buildWriteDownJournal,
  computeStockCard,
  inventoryWriteDown
} from '@/lib/inventory-costing';
import type { CostingMethod, StockMovementRecord } from '@/lib/inventory-costing';
import {
  PAYROLL_SOURCE,
  buildPayrollJournal,
  buildPayrollPayment,
  buildPayrollRemittance,
  computePayroll,
  summarise,
  yearToDate
} from '@/lib/payroll';
import type { EmployeeRecord, PayrollComputation, PayrollRunRecord } from '@/lib/payroll';
import {
  resolveReview,
  statementsFingerprint,
  validateSignOff,
  type StatementReviewEvidence,
  type StoredStatementReview
} from '@/lib/statement-review';
import {
  fromStored,
  markRead,
  recordAttempt,
  standardsForTopic,
  type AttemptEvidence,
  type MasteryRecord
} from '@/lib/mastery';
import {
  buildThreeWayMatch,
  createPurchaseOrder,
  recordReceipt,
  type BilledLine,
  type PurchaseOrder
} from '@/lib/purchase-cycle';
import { FixedAssetsView, type FixedAssetRecord } from './FixedAssetsView';
import { LedgerWorkbenchView } from './LedgerWorkbenchView';
import { FinancialStatementsView } from './FinancialStatementsView';
import { WorkingPapersView } from './WorkingPapersView';
import { PeriodEndView } from './PeriodEndView';
import { RevenueContractView } from './RevenueContractView';
import { IntangibleAssetsView } from './IntangibleAssetsView';
import { ControlsView } from './ControlsView';
import { StudyExamView } from './StudyExamView';
import { PracticeLabView } from './PracticeLabView';
import { InboxView } from './InboxView';
// Type-only: erased at compile time, so only the label reaches the bundle.
import type { PracticeTopic } from '@/lib/practice-lab';
import {
  computeGeneralLedger, computeFinancialStatements, computeCashFlowStatement,
  calculateAnnualDepreciation,
  type AccountDef, type BankFeedItem, type JournalEntryRecord
} from '@/lib/accounting-engine';
import {
  buildClosingJournal,
  buildDisposalJournal,
  buildRevaluationJournal,
  isYearClosed,
  type JournalDraft
} from '@/lib/period-end';
import { MULTI_COMPANY_SCENARIOS } from '@/lib/scenarios';
import { ACCT } from '@/lib/account-codes';
import { buildDocumentJournal, documentAmounts, documentLabel } from '@/lib/source-documents';
import {
  INTERNSHIP_MISSIONS,
  evaluateMissionSteps,
  stepsForTopic,
  TOPICS,
  type MissionStep,
  type TopicId
} from '@/lib/internship-missions';

interface CompanyWorkspace {
  id: string;
  slug: string;
  name: string;
  industry: string;
  description: string;
  accounts: AccountDef[];
  journals: JournalEntryRecord[];
  invoices: InvoiceRecord[];
  bankTransactions: BankFeedItem[];
  fixedAssets: FixedAssetRecord[];
  purchaseOrders: PurchaseOrder[];
  employees: EmployeeRecord[];
  payrollRuns: PayrollRunRecord[];
  movements: StockMovementRecord[];
  inventoryPolicy: CostingMethod;
  fiscalYearEnd: string;
  /** The payroll ruleset this company runs under (scenario config, F-13). */
  payrollCountry: string;
  payrollTaxYear: number;
  payrollProfile: string;
  /** The statements sign-off as the server last resolved it (guest: held here). */
  statementReview: StoredStatementReview | null;
  /**
   * Dashboard counts computed on the server (F-16): the rows behind them
   * arrive per screen now, but the badges have to be right on first paint.
   */
  kpis: { unmatchedBankCount: number; openInvoicesCount: number };
}

/**
 * The subledgers that ship after the first payload (F-16): one request per
 * screen, each returning only that screen's records.
 */
type LazyModule = 'invoices' | 'bankTransactions' | 'fixedAssets' | 'purchaseOrders' | 'movements';

/** What each screen reads beyond the ledger core. */
const LAZY_BY_TAB: Record<string, LazyModule[]> = {
  'bank-feed': ['invoices'],
  invoices: ['invoices'],
  controls: ['invoices'],
  purchasing: ['purchaseOrders'],
  inventory: ['movements'],
  assets: ['fixedAssets']
};

/**
 * The mission badge reads the bank feed and the asset register from every
 * screen, so those two load for the company as a whole rather than waiting
 * for their tabs to open.
 */
const MISSION_MODULES: LazyModule[] = ['bankTransactions', 'fixedAssets'];

function buildGuestWorkspaces(): CompanyWorkspace[] {
  return MULTI_COMPANY_SCENARIOS.map((s, idx) => ({
    id: `guest-${idx + 1}`,
    slug: s.slug,
    name: s.name,
    industry: s.industry,
    description: s.description,
    accounts: s.accounts,
    journals: [],
    invoices: s.invoices.map((inv, i) => ({ ...inv, id: `inv-${idx}-${i}` })),
    bankTransactions: s.bankTransactions.map((tx, i) => ({ ...tx, id: `btx-${idx}-${i}` })),
    fixedAssets: s.fixedAssets.map((fa, i) => ({ ...fa, id: `fa-${idx}-${i}`, lastDepYear: null })),
    // The opening stock layers: the guest balance sheet says $14,200 of
    // stock, so the card has to say it too, and no issue can take value
    // out of what the ledger already holds. A receipt does not lock the
    // cost formula — only an issue or a write-down does — so the first
    // choice the student makes is still theirs to make.
    movements: s.movements.map((m, i) => ({ ...m, id: `mov-${idx}-${i}` })),
    // No scenario seeds an order. Purchasing is something the user does,
    // not something a company is shown already having done — and starting
    // empty means the first order they raise is theirs to follow through.
    purchaseOrders: [],
    // Payroll starts empty for the same reason purchasing does: the register
    // is something the student sets up, and starting with staff already
    // entered would hide the step where the rates are chosen.
    employees: [],
    payrollRuns: [],
    inventoryPolicy: 'FIFO',
    fiscalYearEnd: s.fiscalYearEnd,
    payrollCountry: s.payroll.country,
    payrollTaxYear: s.payroll.taxYear,
    payrollProfile: s.payroll.profile,
    kpis: {
      unmatchedBankCount: s.bankTransactions.filter(t => t.status === 'UNMATCHED').length,
      openInvoicesCount: s.invoices.filter(i => i.status === 'OPEN').length
    },
    statementReview: null
  }));
}

/**
 * Bank reconciliation settles invoices and bills against a bank line.
 *
 * A credit note is never settled by a bank line — it is applied against the
 * document it reverses — so it must not reach the matcher, which would
 * otherwise offer to "receive" a receipt for a note nobody ever owed.
 */
type SettleableDoc = InvoiceRecord & { type: 'INVOICE' | 'BILL' };

function settleable(docs: InvoiceRecord[]): SettleableDoc[] {
  return docs.filter(
    (d): d is SettleableDoc => d.type === 'INVOICE' || d.type === 'BILL'
  );
}

export function AppShell() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('internship');
  /**
   * Topic the exam diagnosis asked the Journal Lab to open. Held at the shell
   * because the two views are siblings: the diagnosis fires the request, then
   * navigation mounts the lab, which consumes it and clears it.
   */
  const [practiceTopicReq, setPracticeTopicReq] = useState<PracticeTopic | null>(null);
  const [companies, setCompanies] = useState<CompanyWorkspace[]>(() => buildGuestWorkspaces());
  const [activeCompanyId, setActiveCompanyId] = useState<string>('guest-1');
  const [topicProgress, setTopicProgress] = useState<Record<string, MasteryRecord>>({});
  const [toast, setToast] = useState<string | null>(null);

  function notify(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  }

  function navigateTab(tab: string) {
    setActiveTab(tab);
    setMobileOpen(false);
    // Opening the pack is recorded as opened, never as reviewed: the
    // mission step moves only when a sign-off is submitted.
    if (tab === 'statements') void markStatementsViewed();
  }

  function applyStatementReview(record: StoredStatementReview) {
    setCompanies(prev =>
      prev.map(c => (c.id === activeCompanyId ? { ...c, statementReview: record } : c))
    );
  }

  /** The tab was opened. Three states exist; this is the first of them. */
  async function markStatementsViewed() {
    // Already opened, drafted or signed — looking again changes nothing,
    // and it certainly never signs anything off.
    if (activeCompany.statementReview) return;

    if (user) {
      try {
        const res = await fetch(`/api/companies/${activeCompany.id}/statement-review`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'view' })
        });
        if (res.ok) {
          applyStatementReview((await res.json()) as StoredStatementReview);
          return;
        }
      } catch {
        // The tab still opens without the record; the next sign-off persists it.
      }
    }
    applyStatementReview({
      status: 'VIEWED',
      checks: null,
      ratioAnswer: null,
      riskNote: null,
      fingerprint: null,
      signedOffAt: null,
      reviewer: null
    });
  }

  /**
   * Submit the review. A draft keeps whatever was typed; a sign-off has
   * to pass the evidence check, then it fingerprints the pack it is
   * describing and names who signed. The server validates again — the
   * guest sandbox has no server, so the same function runs here either
   * way and the two can never disagree about what counts.
   */
  async function submitStatementReview(
    mode: 'draft' | 'sign-off',
    evidence: StatementReviewEvidence
  ): Promise<{ ok: boolean; errors?: string[] }> {
    if (mode === 'sign-off') {
      const errors = validateSignOff(evidence);
      if (errors.length) return { ok: false, errors };
    }

    if (user) {
      try {
        const res = await fetch(`/api/companies/${activeCompany.id}/statement-review`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: mode, evidence })
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          return {
            ok: false,
            errors: body?.errors ?? [body?.error ?? 'The sign-off could not be saved.']
          };
        }
        applyStatementReview(body as StoredStatementReview);
        notify(mode === 'sign-off' ? 'Statements signed off.' : 'Draft saved.');
        return { ok: true };
      } catch {
        return { ok: false, errors: ['Could not reach the server — nothing was saved.'] };
      }
    }

    // Guest sandbox: the same record, held in this tab, because the whole
    // workspace lives in this tab. The fingerprint is taken here from the
    // pack on screen — the only pack a guest has.
    const record: StoredStatementReview =
      mode === 'sign-off'
        ? {
            status: 'SIGNED_OFF',
            checks: evidence.checks,
            ratioAnswer: evidence.ratioAnswer,
            riskNote: evidence.riskNote,
            fingerprint: statementsFingerprint(statements, cashFlow),
            signedOffAt: new Date().toISOString(),
            reviewer: 'Guest Sandbox'
          }
        : {
            status: 'DRAFTED',
            checks: evidence.checks,
            ratioAnswer: evidence.ratioAnswer,
            riskNote: evidence.riskNote,
            fingerprint: null,
            signedOffAt: null,
            reviewer: null
          };
    applyStatementReview(record);
    notify(mode === 'sign-off' ? 'Statements signed off.' : 'Draft saved.');
    return { ok: true };
  }

  async function syncFromServer() {
    try {
      const meRes = await fetch('/api/auth/me');
      const meData = await meRes.json();
      if (meData.user) {
        setUser(meData.user);
        // The core payload (F-16) carries the ledger and the metadata but
        // not the subledgers — those arrive per screen from the module
        // endpoint. Modules already on screen are kept until their refetch
        // lands, so a post-and-sync never blanks a view, and the
        // loaded-set is cleared so every module the next render needs is
        // fetched fresh — including after a reset wiped the rows.
        const [compRes, progRes] = await Promise.all([fetch('/api/companies?view=core'), fetch('/api/progress')]);
        if (compRes.ok) {
          const cData = await compRes.json();
          if (cData.companies?.length) {
            loadedModulesRef.current.clear();
            setCompanies((prev: CompanyWorkspace[]) => cData.companies.map((c: CompanyWorkspace) => {
              const old = prev.find(p => p.id === c.id);
              return {
                ...c,
                invoices: c.invoices ?? old?.invoices ?? [],
                bankTransactions: c.bankTransactions ?? old?.bankTransactions ?? [],
                fixedAssets: c.fixedAssets ?? old?.fixedAssets ?? [],
                purchaseOrders: c.purchaseOrders ?? old?.purchaseOrders ?? [],
                movements: c.movements ?? old?.movements ?? []
              };
            }));
            setActiveCompanyId(prev => (cData.companies.some((c: CompanyWorkspace) => c.id === prev) ? prev : cData.companies[0].id));
            setDataVersion(v => v + 1);
          }
        }
        if (progRes.ok) {
          const pData = await progRes.json();
          const map: Record<string, MasteryRecord> = {};
          for (const item of pData.progress || []) {
            const record = fromStored(item);
            if (record) map[item.topicCode] = record;
          }
          setTopicProgress(map);
        }
      }
    } catch {
      /* Offline/Guest fallback works seamlessly */
    }
  }

  useEffect(() => {
    syncFromServer();
  }, []);

  const activeCompany = companies.find(c => c.id === activeCompanyId) || companies[0];
  // The payroll ruleset this workspace computes under (F-13): lifted off
  // the company once so the preview and the worksheet read the same
  // configuration object instead of three parallel literals.
  const payrollJurisdiction = useMemo(
    () => ({
      country: activeCompany.payrollCountry,
      taxYear: activeCompany.payrollTaxYear,
      profile: activeCompany.payrollProfile
    }),
    [activeCompany]
  );
  const ledger = useMemo(() => computeGeneralLedger(activeCompany.accounts, activeCompany.journals), [activeCompany]);
  const closed = useMemo(() => isYearClosed(activeCompany.journals), [activeCompany.journals]);

  // The statements report performance *for the period*, so they are struck
  // from the ledger before closing: a closed year would otherwise show nil
  // profit and a nil cash flow. The workbench ledger above stays complete so
  // the post-closing trial balance is visible where it belongs.
  const reportingLedger = useMemo(
    () => computeGeneralLedger(activeCompany.accounts, activeCompany.journals, { excludeClosing: true }),
    [activeCompany]
  );
  const statements = useMemo(() => computeFinancialStatements(reportingLedger), [reportingLedger]);
  const cashFlow = useMemo(
    () => computeCashFlowStatement(reportingLedger, activeCompany.journals, statements),
    [reportingLedger, activeCompany.journals, statements]
  );
  // The sign-off resolved against the pack on screen right now: it holds
  // only while the numbers it describes are still the numbers there.
  const review = useMemo(
    () => resolveReview(activeCompany.statementReview, statements, cashFlow),
    [activeCompany.statementReview, statements, cashFlow]
  );

  // F-16 — subledgers load per screen rather than in the first payload.
  // The badge above reads the bank feed and the asset register, so those
  // two are fetched for the company as a whole; everything else arrives
  // when its tab first opens. A sync (post, reset, login) clears the
  // loaded-set, so the refetch after a write always sees committed rows,
  // and a response that was already in flight when the sync landed is
  // dropped rather than applied over fresher state.
  const loadedModulesRef = useRef<Set<string>>(new Set());
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    if (!user || !activeCompany) return;
    const companyId = activeCompany.id;
    const needed = new Set<LazyModule>(MISSION_MODULES);
    for (const m of LAZY_BY_TAB[activeTab] ?? []) needed.add(m);

    let cancelled = false;
    Promise.all(
      [...needed].map(async name => {
        const key = `${companyId}:${name}`;
        if (loadedModulesRef.current.has(key)) return;
        try {
          const res = await fetch(`/api/companies/${companyId}/modules?name=${name}`);
          if (!res.ok) return;
          const data = await res.json();
          if (cancelled) return;
          loadedModulesRef.current.add(key);
          setCompanies(prev => prev.map(c => (c.id === companyId ? { ...c, [name]: data.items } : c)));
        } catch {
          /* transient: the next sync or tab change retries it */
        }
      })
    );

    return () => {
      cancelled = true;
    };
  }, [user, activeCompany, activeTab, dataVersion]);

  const activeMission = INTERNSHIP_MISSIONS[activeCompany.slug] || INTERNSHIP_MISSIONS['meridian-retail'];
  // Which specialisation the student is working through. Held here rather than
  // inside the view so the nav badge and the evaluator can never disagree.
  const [missionTopic, setMissionTopic] = useState<TopicId>('MONTH_END_CLOSE');
  const missionSteps = useMemo(
    () => stepsForTopic(activeCompany.slug, missionTopic),
    [activeCompany.slug, missionTopic]
  );
  const missionStepStatus = useMemo(
    () =>
      evaluateMissionSteps(
        {
          slug: activeCompany.slug,
          accounts: activeCompany.accounts,
          journals: activeCompany.journals,
          bankTransactions: activeCompany.bankTransactions,
          invoices: activeCompany.invoices,
          fixedAssets: activeCompany.fixedAssets,
          statements,
          statementsReviewed: review.status === 'SIGNED_OFF'
        },
        missionTopic
      ),
    [activeCompany, statements, review, missionTopic]
  );
  const completedCloseSteps = Object.values(missionStepStatus).filter(Boolean).length;
  const totalMissionSteps = missionSteps.length;

  async function handleReconcileBank(payload: { bankTxId: string; mode: 'MATCH_DOC' | 'CREATE_TX'; docId?: string; accountCode?: string }) {
    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/bank-feed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        await syncFromServer();
        notify('Bank feed line reconciled & posted to General Ledger.');
        return;
      }
      // A rejected reconciliation must stop here: falling through applied it
      // locally anyway, so a posting the server had refused still reached the
      // books on screen.
      const data = await res.json().catch(() => null);
      const message = data?.error || 'The bank line could not be reconciled.';
      notify(message);
      throw new Error(message);
    }
    if (closed) throw new Error(closedError);
    setCompanies(prev => prev.map(c => {
      if (c.id !== activeCompany.id) return c;
      const tx = c.bankTransactions.find(t => t.id === payload.bankTxId);
      if (!tx) return c;
      const absAmt = Math.abs(tx.amount);
      const isInflow = tx.amount > 0;
      let counterAcc = payload.accountCode || (isInflow ? '4100' : '5500');
      const nextInvoices = c.invoices.map(inv => {
        if (payload.mode === 'MATCH_DOC' && inv.id === payload.docId) {
          counterAcc = inv.type === 'INVOICE' ? '1210' : '2100';
          return { ...inv, status: 'PAID' as const };
        }
        return inv;
      });
      const newJournal: JournalEntryRecord = {
        id: `jrn-${Date.now()}`,
        reference: tx.reference,
        date: tx.date,
        description: `Bank Feed Reconciled: ${tx.description}`,
        sourceType: 'BANK_FEED',
        lines: isInflow
          ? [{ accountCode: '1200', debit: absAmt, credit: 0 }, { accountCode: counterAcc, debit: 0, credit: absAmt }]
          : [{ accountCode: counterAcc, debit: absAmt, credit: 0 }, { accountCode: '1200', debit: 0, credit: absAmt }]
      };
      return {
        ...c,
        invoices: nextInvoices,
        journals: [newJournal, ...c.journals],
        bankTransactions: c.bankTransactions.map(t => t.id === tx.id ? { ...t, status: 'RECONCILED' } : t)
      };
    }));
    notify('Bank feed line reconciled & posted to General Ledger.');
  }

  async function handleCreateDoc(payload: CreateDocPayload) {
    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/invoices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        await syncFromServer();
        notify(`${documentLabel(payload.type)} ${payload.number} posted to the GL.`);
        return;
      }
      const data = await res.json().catch(() => null);
      const message = data?.error || 'The document could not be saved.';
      notify(message);
      throw new Error(message);
    }
    if (closed) throw new Error(closedError);

    // One builder for both paths. The guest sandbox used to rebuild these
    // lines from hard-coded account codes while the API route computed its
    // own — they agreed by coincidence, and a credit note would have been a
    // third copy of the same entry.
    const amounts = documentAmounts(payload.netAmount, payload.taxRate);
    const newDoc: InvoiceRecord = {
      ...payload,
      id: `doc-${Date.now()}`,
      netAmount: amounts.netAmount,
      taxAmount: amounts.taxAmount,
      totalAmount: amounts.totalAmount,
      status: 'OPEN'
    };
    // Input tax on a supplier bill is not recoverable under US sales tax,
    // unlike VAT, so it is capitalised into the expense rather than debited
    // back to the payable. A credit note runs the sales entry backwards and
    // a debit note the purchase entry, which is what makes an invoice and
    // its note cancel to nil on the ledger.
    const lines = buildDocumentJournal(payload.type, amounts, payload.accountCode);
    const newJournal: JournalEntryRecord = {
      id: `jrn-${Date.now()}`,
      reference: payload.number,
      date: payload.issueDate,
      description:
        `${documentLabel(payload.type)} — ${payload.counterparty}` +
        (payload.againstNumber ? ` (against ${payload.againstNumber})` : ''),
      sourceType: payload.type,
      lines
    };
    setCompanies(prev => prev.map(c => c.id === activeCompany.id ? { ...c, invoices: [newDoc, ...c.invoices], journals: [newJournal, ...c.journals] } : c));
    notify(`${documentLabel(payload.type)} ${payload.number} posted to the GL.`);
  }

  /** Shared transport for the three purchase-cycle steps. */
  async function callPurchaseApi(payload: Record<string, unknown>) {
    const res = await fetch(`/api/companies/${activeCompany.id}/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      await syncFromServer();
      return;
    }
    const data = await res.json().catch(() => null);
    const message = data?.error || 'That step could not be saved.';
    notify(message);
    throw new Error(message);
  }

  async function handleCreateOrder(input: {
    number: string;
    supplier: string;
    issueDate: string;
    lines: Array<{ description: string; quantity: number; unitPrice: number }>;
  }) {
    if (user) {
      await callPurchaseApi({ action: 'create', ...input });
      notify(`Purchase order ${input.number} raised — nothing posted to the GL yet.`);
      return;
    }
    if (closed) throw new Error(closedError);
    // An order posts nothing. Nothing has been bought, received or
    // invoiced, so there is no liability to record — the journal arrives
    // with the bill, after the three-way match has passed.
    const order = createPurchaseOrder({ id: `po-${Date.now()}`, ...input });
    setCompanies(prev => prev.map(c => c.id === activeCompany.id
      ? { ...c, purchaseOrders: [order, ...c.purchaseOrders] }
      : c));
    notify(`Purchase order ${input.number} raised — nothing posted to the GL yet.`);
  }

  async function handleReceiveGoods(orderId: string, input: {
    grnNumber: string;
    grnDate: string;
    quantities: number[];
  }) {
    if (user) {
      await callPurchaseApi({ action: 'receive', orderId, ...input });
      notify(`Goods received note ${input.grnNumber} recorded against the order.`);
      return;
    }
    if (closed) throw new Error(closedError);
    setCompanies(prev => prev.map(c => c.id === activeCompany.id
      ? {
          ...c,
          purchaseOrders: c.purchaseOrders.map(o =>
            o.id === orderId
              ? recordReceipt(o, input.quantities, { grnNumber: input.grnNumber, grnDate: input.grnDate })
              : o
          )
        }
      : c));
    notify(`Goods received note ${input.grnNumber} recorded against the order.`);
  }

  async function handlePostBill(orderId: string, input: {
    invoiceNumber: string;
    issueDate: string;
    dueDate: string;
    billed: BilledLine[];
    taxRate: number;
    accountCode: string;
  }) {
    if (user) {
      await callPurchaseApi({ action: 'post', orderId, ...input });
      notify(`Three-way match passed — bill ${input.invoiceNumber} posted to the GL.`);
      return;
    }
    if (closed) throw new Error(closedError);

    const order = activeCompany.purchaseOrders.find(o => o.id === orderId);
    if (!order) throw new Error('Purchase order not found.');
    // The guest path runs the same match the API enforces, so a sandbox
    // user cannot post the bill the server would have refused.
    const match = buildThreeWayMatch(order, input.billed);
    if (!match.postable) throw new Error(match.findings.join(' '));

    const amounts = documentAmounts(match.billedTotal, input.taxRate);
    const newDoc: InvoiceRecord = {
      id: `doc-${Date.now()}`,
      type: 'BILL',
      number: input.invoiceNumber,
      counterparty: order.supplier,
      issueDate: input.issueDate,
      dueDate: input.dueDate,
      netAmount: amounts.netAmount,
      taxRate: input.taxRate,
      taxAmount: amounts.taxAmount,
      totalAmount: amounts.totalAmount,
      accountCode: input.accountCode,
      status: 'OPEN'
    };
    const lines = buildDocumentJournal('BILL', amounts, input.accountCode);
    const newJournal: JournalEntryRecord = {
      id: `jrn-${Date.now()}`,
      reference: input.invoiceNumber,
      date: input.issueDate,
      description: `${documentLabel('BILL')} — ${order.supplier} (against ${order.number})`,
      sourceType: 'BILL',
      lines
    };
    setCompanies(prev => prev.map(c => c.id === activeCompany.id
      ? {
          ...c,
          invoices: [newDoc, ...c.invoices],
          journals: [newJournal, ...c.journals],
          purchaseOrders: c.purchaseOrders.map(o =>
            o.id === orderId ? { ...o, status: 'POSTED' as const, invoiceNumber: input.invoiceNumber } : o
          )
        }
      : c));
    notify(`Three-way match passed — bill ${input.invoiceNumber} posted to the GL.`);
  }

  /** Shared transport for the payroll cycle's five steps. */
  async function callPayrollApi(payload: Record<string, unknown>) {
    const res = await fetch(`/api/companies/${activeCompany.id}/payroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      await syncFromServer();
      return;
    }
    const data = await res.json().catch(() => null);
    const message = data?.error || 'That payroll step could not be saved.';
    notify(message);
    throw new Error(message);
  }

  async function handleSaveEmployee(input: {
    id?: string;
    name: string;
    role: string;
    annualSalary: number;
    pensionPct: number;
    employerPensionPct: number;
  }) {
    const verb = input.id ? 'updated' : 'added to';
    if (user) {
      await callPayrollApi({ action: 'save-employee', ...input });
      notify(`${input.name} ${verb} the payroll register.`);
      return;
    }
    // Only the rate is editable after the fact: payslips already issued keep
    // the figures they were struck at, so a rise next month cannot restate
    // last month. Deleting follows the same rule — the snapshot survives.
    const saved: EmployeeRecord = {
      id: input.id ?? `emp-${Date.now()}`,
      name: input.name,
      role: input.role,
      annualSalary: input.annualSalary,
      pensionPct: input.pensionPct,
      employerPensionPct: input.employerPensionPct
    };
    setCompanies(prev => prev.map(c => c.id === activeCompany.id
      ? {
          ...c,
          employees: input.id
            ? c.employees.map(e => (e.id === input.id ? saved : e))
            : [...c.employees, saved]
        }
      : c));
    notify(`${input.name} ${verb} the payroll register.`);
  }

  async function handleDeleteEmployee(id: string) {
    if (user) {
      await callPayrollApi({ action: 'delete-employee', id });
      notify('Removed from the register. Issued payslips keep their figures.');
      return;
    }
    const gone = activeCompany.employees.find(e => e.id === id);
    setCompanies(prev => prev.map(c => c.id === activeCompany.id
      ? { ...c, employees: c.employees.filter(e => e.id !== id) }
      : c));
    notify(`${gone?.name ?? 'Employee'} removed from the register. Issued payslips keep their figures.`);
  }

  async function handlePostRun(input: {
    periodStart: string;
    periodEnd: string;
    payDate: string;
    periodsPerYear: number;
  }) {
    if (user) {
      await callPayrollApi({ action: 'post', ...input });
      notify(`Payroll for the period ending ${input.periodEnd} posted to the GL.`);
      return;
    }
    if (closed) throw new Error(closedError);
    if (activeCompany.employees.length === 0) {
      throw new Error('Add at least one employee before running payroll.');
    }
    // The guest path applies the period guard the API enforces, so the
    // sandbox cannot post the run the server would have refused: paying a
    // period twice doubles the expense for that month.
    const clash = activeCompany.payrollRuns.find(r => r.periodEnd === input.periodEnd);
    if (clash) {
      throw new Error(
        `Payroll for the period ending ${input.periodEnd} has already been posted as ${clash.number}.`
      );
    }

    const computation = computePayroll({
      employees: activeCompany.employees,
      ...input,
      jurisdiction: payrollJurisdiction,
      ytd: yearToDate(activeCompany.payrollRuns, activeCompany.fiscalYearEnd)
    });

    const number = `PAY-${String(activeCompany.payrollRuns.length + 1).padStart(4, '0')}`;
    const newRun: PayrollRunRecord = {
      id: `pay-${Date.now()}`,
      number,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      payDate: input.payDate,
      periodsPerYear: input.periodsPerYear,
      paidDate: null,
      remittedDate: null,
      journalRef: number,
      lines: computation.lines
    };
    const newJournal: JournalEntryRecord = {
      id: `jrn-${Date.now()}`,
      reference: number,
      date: input.periodEnd,
      description: `Payroll — ${input.periodStart} to ${input.periodEnd} (${computation.lines.length} employees)`,
      sourceType: PAYROLL_SOURCE,
      lines: buildPayrollJournal(computation)
    };
    setCompanies(prev => prev.map(c => c.id === activeCompany.id
      ? { ...c, payrollRuns: [newRun, ...c.payrollRuns], journals: [newJournal, ...c.journals] }
      : c));
    notify(
      `Payroll ${number} posted — ${computation.totals.grossPay.toFixed(2)} gross, ` +
      `${computation.totals.netPay.toFixed(2)} net, ${computation.totals.employerCost.toFixed(2)} cost.`
    );
  }

  async function handleSettle(runId: string, kind: 'pay' | 'remit', date: string) {
    if (user) {
      await callPayrollApi({ action: kind, runId, date });
      notify(kind === 'pay'
        ? 'Net pay settled — the withheld tax and contributions are still outstanding.'
        : 'Withholding remitted — every liability on this run is cleared.');
      return;
    }
    if (closed) throw new Error(closedError);

    const run = activeCompany.payrollRuns.find(r => r.id === runId);
    if (!run) throw new Error('Payroll run not found.');
    if (kind === 'pay' && run.paidDate) {
      throw new Error(`Net pay for ${run.number} was already settled on ${run.paidDate}.`);
    }
    if (kind === 'remit' && run.remittedDate) {
      throw new Error(`Withholding for ${run.number} was already remitted on ${run.remittedDate}.`);
    }

    // Struck from the stored lines rather than recomputed from the current
    // rates: a pay rise between posting and payment must not change what is
    // being paid out.
    const computation: PayrollComputation = {
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      payDate: run.payDate,
      periodsPerYear: run.periodsPerYear,
      lines: run.lines,
      totals: summarise(run.lines)
    };
    const lines = kind === 'pay' ? buildPayrollPayment(computation) : buildPayrollRemittance(computation);
    const newJournal: JournalEntryRecord = {
      id: `jrn-${Date.now()}`,
      reference: run.number,
      date,
      description: kind === 'pay'
        ? `Payroll settlement — ${run.number} (net pay)`
        : `Payroll remittance — ${run.number} (withheld tax and contributions)`,
      sourceType: PAYROLL_SOURCE,
      lines
    };

    setCompanies(prev => prev.map(c => c.id === activeCompany.id
      ? {
          ...c,
          payrollRuns: c.payrollRuns.map(r => (r.id === runId
            ? (kind === 'pay' ? { ...r, paidDate: date } : { ...r, remittedDate: date })
            : r)),
          journals: [newJournal, ...c.journals]
        }
      : c));
    notify(kind === 'pay'
      ? 'Net pay settled — the withheld tax and contributions are still outstanding.'
      : 'Withholding remitted — every liability on this run is cleared.');
  }

  /** Shared transport for the stock card's three steps. */
  async function callInventoryApi(payload: Record<string, unknown>) {
    const res = await fetch(`/api/companies/${activeCompany.id}/inventory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      await syncFromServer();
      return;
    }
    const data = await res.json().catch(() => null);
    const message = data?.error || 'That stock movement could not be recorded.';
    notify(message);
    throw new Error(message);
  }

  async function handleSetPolicy(method: CostingMethod) {
    if (user) {
      await callInventoryApi({ action: 'set-policy', method });
      notify(`Cost formula set to ${method === 'FIFO' ? 'FIFO' : 'weighted average'}.`);
      return;
    }
    // Receipts do not depend on the formula — a receipt costs what the
    // supplier charged — so the choice stays open until something has
    // actually been valued on the ledger under it.
    const locked = activeCompany.movements.some(m => m.type === 'ISSUE' || m.type === 'WRITE_DOWN');
    if (locked && method !== activeCompany.inventoryPolicy) {
      throw new Error(
        'Stock has already been valued on the ledger, so the cost formula cannot be changed. ' +
          'Switching now would restate every issue already posted (IAS 8).'
      );
    }
    setCompanies(prev => prev.map(c => (c.id === activeCompany.id ? { ...c, inventoryPolicy: method } : c)));
    notify(`Cost formula set to ${method === 'FIFO' ? 'FIFO' : 'weighted average'}.`);
  }

  async function handleRecordMovement(input: {
    date: string;
    type: 'RECEIPT' | 'ISSUE';
    reference: string;
    quantity: number;
    unitCost?: number;
  }) {
    if (user) {
      await callInventoryApi({ action: 'record', ...input });
      notify(
        input.type === 'RECEIPT'
          ? `${input.reference} received into stores.`
          : `${input.reference} issued — the cost has left the balance sheet.`
      );
      return;
    }
    if (closed) throw new Error(closedError);

    const policy = activeCompany.inventoryPolicy;
    const candidate: StockMovementRecord = {
      id: `mov-${Date.now()}`,
      date: input.date,
      type: input.type,
      reference: input.reference,
      quantity: input.quantity,
      unitCost: input.type === 'RECEIPT' ? input.unitCost ?? 0 : 0,
      cost: 0
    };

    // Valued against the whole history before anything is written, by the
    // same function the server posts with — an issue that cannot be
    // satisfied from stock on hand is refused here, with the shortage
    // named, rather than posted and found later in a negative balance.
    const valuation = computeStockCard([...activeCompany.movements, candidate], policy);
    if (!valuation.postable) throw new Error(valuation.findings.join(' '));

    const row = valuation.rows[valuation.rows.length - 1];
    const lines = input.type === 'RECEIPT' ? buildReceiptJournal(candidate) : buildIssueJournal(row.value);
    if (lines.length === 0) throw new Error('That movement has no value to post.');

    const position = activeCompany.movements.reduce((max, m) => Math.max(max, (m.position ?? 0) + 1), 0);
    const journalRef = `STK-${String(position + 1).padStart(4, '0')}`;
    const saved: StockMovementRecord = {
      ...candidate,
      position,
      method: input.type === 'ISSUE' ? policy : null,
      cost: input.type === 'ISSUE' ? row.value : 0,
      journalRef
    };
    const newJournal: JournalEntryRecord = {
      id: `jrn-${Date.now()}`,
      reference: journalRef,
      date: input.date,
      description:
        input.type === 'RECEIPT'
          ? `Stock received — ${input.reference} (${input.quantity} units @ $${(input.unitCost ?? 0).toFixed(2)})`
          : `Stock issued — ${input.reference} (${input.quantity} units, ${policy})`,
      sourceType: STOCK_SOURCE,
      lines
    };

    setCompanies(prev => prev.map(c => (c.id === activeCompany.id
      ? { ...c, movements: [...c.movements, saved], journals: [newJournal, ...c.journals] }
      : c)));
    notify(
      input.type === 'RECEIPT'
        ? `${input.reference} received into stores.`
        : `${input.reference} issued — the cost has left the balance sheet.`
    );
  }

  async function handleWriteDown(input: { date: string; reference: string; nrv: number }) {
    if (user) {
      await callInventoryApi({ action: 'write-down', ...input });
      notify('Stock written down to net realisable value.');
      return;
    }
    if (closed) throw new Error(closedError);
    if (activeCompany.movements.length === 0) {
      throw new Error('Record stock movements before testing net realisable value.');
    }

    const valuation = computeStockCard(activeCompany.movements, activeCompany.inventoryPolicy);
    if (!valuation.postable) throw new Error(valuation.findings.join(' '));

    // Measured against the carrying amount the card now shows, which has
    // any earlier write-down already taken out of it — so a second test at
    // the same NRV finds nothing left to charge rather than writing the
    // loss down twice.
    const amount = inventoryWriteDown(valuation.closingValue, input.nrv);
    if (amount <= 0) {
      throw new Error(
        `Closing stock of $${valuation.closingValue.toFixed(2)} is at or below the net realisable value of ` +
          `$${input.nrv.toFixed(2)}. IAS 2 measures at the lower of the two, so there is nothing to write down.`
      );
    }

    const position = activeCompany.movements.reduce((max, m) => Math.max(max, (m.position ?? 0) + 1), 0);
    const journalRef = `STK-${String(position + 1).padStart(4, '0')}`;
    const saved: StockMovementRecord = {
      id: `mov-${Date.now()}`,
      date: input.date,
      type: 'WRITE_DOWN',
      reference: input.reference,
      // No units leave the shelf — only the value does.
      quantity: 0,
      unitCost: 0,
      position,
      method: null,
      cost: amount,
      journalRef
    };
    const newJournal: JournalEntryRecord = {
      id: `jrn-${Date.now()}`,
      reference: journalRef,
      date: input.date,
      description: `Inventory written down to NRV — ${input.reference} ($${amount.toFixed(2)})`,
      sourceType: STOCK_SOURCE,
      lines: buildWriteDownJournal(amount)
    };

    setCompanies(prev => prev.map(c => (c.id === activeCompany.id
      ? { ...c, movements: [...c.movements, saved], journals: [newJournal, ...c.journals] }
      : c)));
    notify(`Written down by $${amount.toFixed(2)} — the loss is in this period.`);
  }

  async function handleRunDepreciation(assetId: string) {
    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId, fiscalYear: 2025 })
      });
      if (res.ok) {
        await syncFromServer();
        notify('IAS 16 annual depreciation posted to General Ledger.');
        return;
      }
      const depData = await res.json().catch(() => null);
      throw new Error(depData?.error || 'Depreciation could not be posted.');
    }
    if (closed) throw new Error(closedError);
    setCompanies(prev => prev.map(c => {
      if (c.id !== activeCompany.id) return c;
      const asset = c.fixedAssets.find(a => a.id === assetId);
      if (!asset) return c;
      const charge = calculateAnnualDepreciation(asset);
      if (charge <= 0) return c;
      const newJournal: JournalEntryRecord = {
        id: `jrn-${Date.now()}`,
        reference: `DEP-${asset.assetTag}`,
        date: '2025-12-31',
        description: `IAS 16 Depreciation — ${asset.name}`,
        sourceType: 'DEPRECIATION',
        lines: [{ accountCode: '5400', debit: charge, credit: 0 }, { accountCode: asset.accumAccount, debit: 0, credit: charge }]
      };
      return {
        ...c,
        journals: [newJournal, ...c.journals],
        fixedAssets: c.fixedAssets.map(a => a.id === assetId ? { ...a, accumulatedDep: a.accumulatedDep + charge, lastDepYear: 2025 } : a)
      };
    }));
    notify('IAS 16 annual depreciation posted to General Ledger.');
  }

  const fyLabel = `FY ${activeCompany.fiscalYearEnd.slice(0, 4)}`;
  const closedError = `${fyLabel} is closed. Reverse CLOSE-${activeCompany.fiscalYearEnd} from Journals & Ledger to reopen it.`;

  /** Turn a locally built draft into a guest journal record. */
  function toJournalRecord(draft: JournalDraft): JournalEntryRecord {
    return { id: `jrn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ...draft };
  }

  /**
   * Post the year-end closing entry and lock the year.
   *
   * A signed-in company posts through the API, which builds the entry from
   * the ledger it holds — a browser cannot choose the amount written into
   * retained earnings. The guest sandbox runs the same builder locally.
   */
  async function handleCloseYear() {
    if (closed) throw new Error(`${fyLabel} has already been closed.`);

    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/close`, { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'The year could not be closed.');
      }
      await syncFromServer();
      notify(`${fyLabel} closed — postings are now locked.`);
      return;
    }

    const draft = buildClosingJournal(ledger, activeCompany.fiscalYearEnd);
    if (!draft) throw new Error('There are no income or expense balances to close.');
    setCompanies(prev =>
      prev.map(c => (c.id === activeCompany.id ? { ...c, journals: [toJournalRecord(draft), ...c.journals] } : c))
    );
    notify(`${fyLabel} closed — postings are now locked.`);
  }

  /** Derecognise an asset on disposal (IAS 16.67–71). */
  async function handleDisposeAsset(input: { assetId: string; date: string; proceeds: number }) {
    const asset = activeCompany.fixedAssets.find(a => a.id === input.assetId);
    if (!asset) throw new Error('Fixed asset not found.');
    if (asset.disposalDate) throw new Error(`${asset.assetTag} was already disposed of on ${asset.disposalDate}.`);
    if (closed) throw new Error(closedError);

    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/assets/dispose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      });
      if (res.ok) {
        await syncFromServer();
        notify(`${asset.assetTag} disposed — proceeds posted to the bank.`);
        return;
      }
      const data = await res.json().catch(() => null);
      throw new Error(data?.error || 'The asset could not be disposed of.');
    }

    const disposal = buildDisposalJournal({
      cost: asset.cost,
      accumulatedDep: asset.accumulatedDep,
      proceeds: input.proceeds,
      costAccount: asset.costAccount,
      accumAccount: asset.accumAccount,
      gainLossAccount: ACCT.DISPOSAL_GAIN_LOSS,
      cashAccount: ACCT.CASH
    });

    setCompanies(prev =>
      prev.map(c => {
        if (c.id !== activeCompany.id) return c;
        return {
          ...c,
          fixedAssets: c.fixedAssets.map(a =>
            a.id === input.assetId
              ? { ...a, cost: 0, accumulatedDep: 0, disposalDate: input.date, disposalProceeds: input.proceeds }
              : a
          ),
          journals: [
            toJournalRecord({
              reference: `DISP-${asset.assetTag}`.slice(0, 40),
              date: input.date,
              description:
                `Disposal of ${asset.name} — proceeds ${input.proceeds.toFixed(2)}, ` +
                (disposal.gainOrLoss >= 0 ? 'gain' : 'loss') +
                ` ${Math.abs(disposal.gainOrLoss).toFixed(2)}`,
              sourceType: 'DISPOSAL',
              lines: disposal.lines
            }),
            ...c.journals
          ]
        };
      })
    );
    notify(`${asset.assetTag} disposed — proceeds posted to the bank.`);
  }

  /** Restate an asset to fair value (IAS 16.35(b)). */
  async function handleRevalueAsset(input: { assetId: string; date: string; fairValue: number }) {
    const asset = activeCompany.fixedAssets.find(a => a.id === input.assetId);
    if (!asset) throw new Error('Fixed asset not found.');
    if (asset.disposalDate) throw new Error(`${asset.assetTag} has been disposed of and cannot be revalued.`);
    if (closed) throw new Error(closedError);

    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/assets/revalue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      });
      if (res.ok) {
        await syncFromServer();
        notify(`${asset.assetTag} revalued — surplus or loss posted.`);
        return;
      }
      const data = await res.json().catch(() => null);
      throw new Error(data?.error || 'The asset could not be revalued.');
    }

    const revaluation = buildRevaluationJournal({
      cost: asset.cost,
      accumulatedDep: asset.accumulatedDep,
      fairValue: input.fairValue,
      costAccount: asset.costAccount,
      accumAccount: asset.accumAccount,
      surplusAccount: ACCT.REVALUATION_SURPLUS,
      lossAccount: ACCT.DISPOSAL_GAIN_LOSS
    });
    if (revaluation.lines.length < 2) {
      throw new Error('Net book value already equals fair value — nothing to revalue.');
    }

    setCompanies(prev =>
      prev.map(c => {
        if (c.id !== activeCompany.id) return c;
        return {
          ...c,
          fixedAssets: c.fixedAssets.map(a =>
            a.id === input.assetId ? { ...a, cost: input.fairValue, accumulatedDep: 0 } : a
          ),
          journals: [
            toJournalRecord({
              reference: `REVAL-${asset.assetTag}`.slice(0, 40),
              date: input.date,
              description:
                `Revaluation of ${asset.name} from carrying amount ` +
                `${revaluation.previousCarryingAmount.toFixed(2)} to fair value ` +
                `${input.fairValue.toFixed(2)}`,
              sourceType: 'REVALUATION',
              lines: revaluation.lines
            }),
            ...c.journals
          ]
        };
      })
    );
    notify(`${asset.assetTag} revalued — surplus or loss posted.`);
  }

  async function handlePostJournal(payload: { reference: string; date: string; description: string; lines: Array<{ accountCode: string; debit: number; credit: number }> }) {
    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/journals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        await syncFromServer();
        notify('Journal posted to General Ledger.');
        return;
      }
      // A rejected posting must stop here. Falling through to the guest path
      // applied it locally anyway, so a journal the server had refused —
      // unbalanced, unknown account, closed year — still reached the books.
      const data = await res.json().catch(() => null);
      throw new Error(data?.error || 'The journal was rejected.');
    }
    if (closed) throw new Error(closedError);
    const newJ: JournalEntryRecord = { ...payload, id: `jrn-${Date.now()}`, sourceType: 'MANUAL' };
    setCompanies(prev => prev.map(c => c.id === activeCompany.id ? { ...c, journals: [newJ, ...c.journals] } : c));
    notify('Journal posted to General Ledger.');
  }

  async function handleReverseJournal(journalId: string) {
    const original = activeCompany.journals.find(j => j.id === journalId);
    if (!original) return;

    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/journals/reverse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ journalId })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        notify(data?.error || 'Could not reverse that entry.');
        return;
      }
      await syncFromServer();
      notify('Reversed — contra entry posted to the General Ledger.');
      return;
    }

    // Guest mode mirrors the server: keep the original, add a contra entry,
    // and roll back whatever the original did to its linked record.
    const reversalId = `guest-rev-${journalId}`;
    const reversal = {
      id: reversalId,
      reference: `REV-${original.reference}`.slice(0, 40),
      date: original.date,
      description: `Reversal of ${original.reference} — ${original.description}`,
      sourceType: 'REVERSAL',
      reversalOf: original.id,
      reversedBy: null as string | null,
      lines: original.lines.map(l => ({
        accountCode: l.accountCode,
        debit: l.credit,
        credit: l.debit
      }))
    };

    const charge = original.lines
      .filter(l => l.accountCode === ACCT.DEPRECIATION_EXPENSE)
      .reduce((sum, l) => sum + Number(l.debit || 0), 0);

    setCompanies(prev =>
      prev.map(c => {
        if (c.id !== activeCompany.id) return c;
        return {
          ...c,
          journals: [
            { ...original, reversedBy: reversalId },
            reversal,
            ...c.journals.filter(j => j.id !== original.id)
          ],
          invoices: c.invoices.map(inv =>
            (original.sourceType === 'INVOICE' || original.sourceType === 'BILL') &&
            inv.number === original.reference &&
            inv.status === 'PAID'
              ? { ...inv, status: 'OPEN' as const }
              : inv
          ),
          bankTransactions: c.bankTransactions.map(tx =>
            original.sourceType === 'BANK_FEED' &&
            tx.reference === original.reference &&
            tx.status === 'RECONCILED'
              ? { ...tx, status: 'UNMATCHED' as const, matchedDocId: null, matchedAccount: null }
              : tx
          ),
          fixedAssets: c.fixedAssets.map(a =>
            original.sourceType === 'DEPRECIATION' &&
            original.reference === `DEP-${a.assetTag}`
              ? {
                  ...a,
                  accumulatedDep: Math.max(0, a.accumulatedDep - charge),
                  lastDepYear:
                    a.lastDepYear === Number(original.date.slice(0, 4)) ? null : a.lastDepYear
                }
              : a
          )
        };
      })
    );
    notify('Reversed — contra entry posted to the General Ledger.');
  }

  async function handleApplyBackOnTrack(step: MissionStep) {
    if (!step.backOnTrackJournal) return;
    await handlePostJournal(step.backOnTrackJournal);
    notify(`Back-on-Track applied: ${step.backOnTrackJournal.reference} posted!`);
  }

  async function handleResetCompany() {
    if (user) {
      const res = await fetch(`/api/companies/${activeCompany.id}/reset`, { method: 'POST' });
      if (res.ok) {
        // The refetch brings the workspace back with the review cleared —
        // the reset deleted it server-side, and the payload says so.
        await syncFromServer();
        notify(`${activeCompany.name} reset to clean pre-close baseline.`);
        return;
      }
    }
    const seedIdx = MULTI_COMPANY_SCENARIOS.findIndex(s => s.slug === activeCompany.slug);
    const seed = MULTI_COMPANY_SCENARIOS[seedIdx >= 0 ? seedIdx : 0];
    setCompanies(prev => prev.map(c => c.id === activeCompany.id ? {
      ...c,
      journals: [],
      invoices: seed.invoices.map((inv, i) => ({ ...inv, id: `inv-reset-${Date.now()}-${i}` })),
      bankTransactions: seed.bankTransactions.map((tx, i) => ({ ...tx, id: `btx-reset-${Date.now()}-${i}` })),
      fixedAssets: seed.fixedAssets.map((fa, i) => ({ ...fa, id: `fa-reset-${Date.now()}-${i}`, lastDepYear: null })),
      // Purchasing, payroll and staff are things the student does, not
      // things a company is shown already having done — a fresh workspace
      // starts without them, so a reset has to put them back to empty.
      // Keeping them was worse than not resetting: their journals had just
      // been cleared, so every order and run pointed at an entry that no
      // longer existed.
      purchaseOrders: [],
      employees: [],
      payrollRuns: [],
      // The stock card goes back to its opening layers rather than to
      // empty: the account 1220 opening debit survives a reset, so a card
      // with nothing on it would restart the company out of step with its
      // own ledger. The learner's own movements are cleared with the rest.
      movements: seed.movements.map((m, i) => ({ ...m, id: `mov-reset-${Date.now()}-${i}` })),
      // An issue locks the cost formula (IAS 8); a reset clears every issue
      // and write-down, so nothing has been valued under a policy yet and
      // it returns to the scenario default too.
      inventoryPolicy: 'FIFO',
      // The sign-off described a pack that clearing the journals has just
      // taken away, so it starts over with the workspace.
      statementReview: null
    } : c));
    notify(`${activeCompany.name} reset to clean pre-close baseline.`);
  }

  /**
   * "Mark Studied" records Read and nothing more than Read. It is the one
   * move a student can make without evidence, and it deliberately cannot
   * reach Mastered: reading a card is not recall or application (LEARN-01).
   */
  async function handleMarkRead(code: string) {
    setTopicProgress(prev => ({ ...prev, [code]: markRead(prev[code] ?? null) }));
    if (user) {
      try {
        await fetch('/api/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'read', topicCode: code })
        });
      } catch {
        /* the badge on screen still reflects the work done here */
      }
    }
  }

  /**
   * One graded, posted Journal Lab problem — the only thing that moves a
   * topic past Read. Attribution and thresholding run through `mastery.ts`
   * on both sides, so the badge the lab implies and the badge the hub
   * shows are computed by the same code.
   */
  async function handlePracticeAttempt(evidence: AttemptEvidence) {
    const codes = standardsForTopic(evidence.topic);
    if (!codes.length) return;
    setTopicProgress(prev => {
      const next = { ...prev };
      for (const code of codes) next[code] = recordAttempt(next[code] ?? null, evidence);
      return next;
    });
    if (user) {
      try {
        await fetch('/api/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'attempt', ...evidence })
        });
      } catch {
        /* local evidence stands until the next sync */
      }
    }
  }

  async function handleSubmitExam(
    answersA: Record<string, number>,
    answersB: Record<string, string>,
    paperIds: string[]
  ) {
    // Always graded server-side. The previous fallback graded in the browser,
    // which meant a failed request silently produced a locally-forged score.
    // `paperIds` tells a server with no attempt row (guest) which paper was
    // actually sat; a signed-in attempt grades the paper the server drew.
    const res = await fetch('/api/exam/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answersA, answersB, paperIds })
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new Error(data?.error || 'Could not submit the exam. Please try again.');
    }
    return await res.json();
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setCompanies(buildGuestWorkspaces());
    setActiveCompanyId('guest-1');
    notify('Signed out — switched to Guest Sandbox.');
  }

  const navItems = [
    { id: 'internship', label: 'Internship & Close', icon: Briefcase, badge: `${completedCloseSteps}/${totalMissionSteps}` },
    { id: 'dashboard', label: 'Command Dashboard', icon: LayoutDashboard },
    { id: 'inbox', label: 'Work Inbox', icon: Inbox },
    { id: 'review', label: 'Document Review', icon: FileWarning },
    { id: 'bank-feed', label: 'Bank Feed Match', icon: Landmark },
    { id: 'invoices', label: 'Invoices & Bills', icon: FileText },
    { id: 'purchasing', label: 'Purchase Cycle', icon: Truck },
    { id: 'statement', label: 'Supplier Statement', icon: FileSpreadsheet },
    { id: 'inventory', label: 'Inventory (IAS 2)', icon: Boxes },
    { id: 'payroll', label: 'Payroll', icon: Users },
    { id: 'assets', label: 'Fixed Assets (IAS 16)', icon: HardDrive },
    { id: 'period-end', label: 'Period-End Close', icon: CalendarClock },
    { id: 'revenue', label: 'IFRS 15 Revenue', icon: Receipt },
    { id: 'intangibles', label: 'IAS 38 Intangibles', icon: Lightbulb },
    { id: 'ledger', label: 'Journals & Ledger', icon: BookOpen },
    { id: 'practice', label: 'Exam Journal Lab', icon: NotebookPen },
    { id: 'statements', label: 'IFRS 18 Statements', icon: BarChart3 },
    { id: 'working-papers', label: 'Working Papers', icon: FileCheck2 },
    { id: 'controls', label: 'Controls & Suspense', icon: Link2 },
    { id: 'study', label: 'IFRS Study Hub', icon: GraduationCap },
    { id: 'exam', label: 'ACCA FA CBE Exam', icon: ClipboardCheck }
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Keyboard users jump straight past the nav chrome. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-slate-900 focus:text-white focus:rounded-lg focus:text-sm focus:font-semibold"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between shadow-xs print:hidden">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileOpen(!mobileOpen)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            aria-controls="primary-nav"
            className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100"
          >
            <Menu className="w-5 h-5" aria-hidden="true" />
          </button>
          <BrandLogo />
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <div className="flex items-center gap-1.5 bg-slate-100 rounded-xl px-2.5 py-1.5 border border-slate-200">
            <Building2 className="w-3.5 h-3.5 text-brand-700 shrink-0" aria-hidden="true" />
            <label htmlFor="company-switcher" className="sr-only">
              Switch active company
            </label>
            <select
              id="company-switcher"
              value={activeCompany.id}
              onChange={e => setActiveCompanyId(e.target.value)}
              className="bg-transparent text-xs font-semibold text-slate-800 focus:outline-none pr-1"
            >
              {companies.map(c => (
                <option key={c.id} value={c.id}>{c.name} ({c.industry})</option>
              ))}
            </select>
          </div>

          {user ? (
            <div className="flex items-center gap-2">
              <span className="hidden md:inline text-xs font-semibold text-slate-700">{user.name}</span>
              <button type="button" onClick={handleLogout} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100">
                <LogOut className="w-3.5 h-3.5" /> Sign Out
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setAuthOpen(true)} className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold">
              <LogIn className="w-3.5 h-3.5" /> Student Login
            </button>
          )}
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        <aside
          id="primary-nav"
          aria-label="Primary"
          className={`${mobileOpen ? 'fixed inset-y-0 left-0 z-40 pt-16' : 'hidden'} lg:flex lg:static w-64 bg-white border-r border-slate-200 flex-col justify-between py-4 print:hidden`}
        >
          <nav className="space-y-0.5 px-2" aria-label="Sections">
            {navItems.map(item => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm transition-colors ${active ? 'bg-brand-50 text-brand-800 font-semibold' : 'text-slate-600 hover:bg-slate-50'}`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </span>
                  {item.badge && (
                    <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full tabular-nums ${totalMissionSteps > 0 && completedCloseSteps === totalMissionSteps ? 'bg-emerald-100 text-emerald-800' : 'bg-brand-100 text-brand-800'}`}>
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="px-4 pt-4 border-t border-slate-100">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
              <div className="font-bold text-slate-800 mb-0.5">{user ? 'Cloud Sync Active' : 'Guest Sandbox Mode'}</div>
              {user ? 'Your close progress, ledgers & CBE scores sync to Prisma DB.' : 'Sign in to persist your 3 internship missions & exam history.'}
            </div>
          </div>
        </aside>

        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full">
          {toast && (
            <div
              role="status"
              aria-live="polite"
              className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-3 rounded-xl shadow-lg print:hidden"
            >
              {toast}
            </div>
          )}

          {activeTab === 'internship' && (
            <InternshipMissionView
              mission={activeMission}
              steps={missionSteps}
              topic={missionTopic}
              topics={TOPICS}
              onSelectTopic={setMissionTopic}
              companyName={activeCompany.name}
              studentName={user ? user.name : 'FA Studio Student'}
              stepStatus={missionStepStatus}
              onNavigate={navigateTab}
              onApplyBackOnTrack={handleApplyBackOnTrack}
              onResetCompany={handleResetCompany}
            />
          )}
          {activeTab === 'dashboard' && (
            <DashboardView
              companyName={activeCompany.name}
              industry={activeCompany.industry}
              description={activeCompany.description}
              statements={statements}
              unmatchedBankCount={activeCompany.kpis.unmatchedBankCount}
              openInvoicesCount={activeCompany.kpis.openInvoicesCount}
              onNavigate={navigateTab}
            />
          )}
          {activeTab === 'inbox' && (
            <InboxView
              companyId={activeCompany.id}
              accounts={activeCompany.accounts}
              ledger={ledger}
              fiscalYearEnd={activeCompany.fiscalYearEnd}
              companyName={activeCompany.name}
              onPostJournal={handlePostJournal}
            />
          )}
          {activeTab === 'bank-feed' && (
            <BankFeedView
              bankTransactions={activeCompany.bankTransactions}
              invoices={settleable(activeCompany.invoices)}
              accounts={activeCompany.accounts}
              onReconcile={handleReconcileBank}
            />
          )}
          {activeTab === 'invoices' && (
            <InvoicesBillsView
              invoices={activeCompany.invoices}
              accounts={activeCompany.accounts}
              onCreateDoc={handleCreateDoc}
            />
          )}
          {activeTab === 'purchasing' && (
            <PurchaseCycleView
              purchaseOrders={activeCompany.purchaseOrders}
              accounts={activeCompany.accounts}
              onCreateOrder={handleCreateOrder}
              onRecordReceipt={handleReceiveGoods}
              onPostBill={handlePostBill}
            />
          )}
          {activeTab === 'payroll' && (
            <PayrollView
              employees={activeCompany.employees}
              runs={activeCompany.payrollRuns}
              fiscalYearEnd={activeCompany.fiscalYearEnd}
              jurisdiction={payrollJurisdiction}
              onSaveEmployee={handleSaveEmployee}
              onDeleteEmployee={handleDeleteEmployee}
              onPostRun={handlePostRun}
              onSettle={handleSettle}
            />
          )}
          {activeTab === 'statement' && (
            <SupplierStatementView companyId={activeCompany.id} slug={activeCompany.slug} />
          )}
          {activeTab === 'review' && (
            <DocumentReviewView
              companyId={activeCompany.id}
              slug={activeCompany.slug}
              fiscalYearEnd={activeCompany.fiscalYearEnd}
            />
          )}
          {activeTab === 'inventory' && (
            <InventoryView
              movements={activeCompany.movements}
              policy={activeCompany.inventoryPolicy}
              fiscalYearEnd={activeCompany.fiscalYearEnd}
              onSetPolicy={handleSetPolicy}
              onRecord={handleRecordMovement}
              onWriteDown={handleWriteDown}
            />
          )}
          {activeTab === 'assets' && (
            <FixedAssetsView
              assets={activeCompany.fixedAssets}
              onRunDepreciation={handleRunDepreciation}
              onDispose={handleDisposeAsset}
              onRevalue={handleRevalueAsset}
            />
          )}
          {activeTab === 'period-end' && (
            <PeriodEndView
              accounts={activeCompany.accounts}
              ledger={ledger}
              statements={statements}
              fiscalYearEnd={activeCompany.fiscalYearEnd}
              closed={closed}
              onPostJournal={handlePostJournal}
              onCloseYear={handleCloseYear}
            />
          )}
          {activeTab === 'revenue' && (
            <RevenueContractView
              accounts={activeCompany.accounts}
              onPostJournal={handlePostJournal}
            />
          )}
          {activeTab === 'intangibles' && (
            <IntangibleAssetsView
              accounts={activeCompany.accounts}
              onPostJournal={handlePostJournal}
            />
          )}
          {activeTab === 'ledger' && (
            <LedgerWorkbenchView
              accounts={activeCompany.accounts}
              ledger={ledger}
              journals={activeCompany.journals}
              onPostJournal={handlePostJournal}
              onReverseJournal={handleReverseJournal}
            />
          )}
          {activeTab === 'practice' && (
            <PracticeLabView
              accounts={activeCompany.accounts}
              ledger={ledger}
              statements={statements}
              fiscalYearEnd={activeCompany.fiscalYearEnd}
              companyName={activeCompany.name}
              onPostJournal={handlePostJournal}
              requestedTopic={practiceTopicReq}
              onTopicConsumed={() => setPracticeTopicReq(null)}
              onAttempt={handlePracticeAttempt}
            />
          )}
          {activeTab === 'controls' && (
            <ControlsView
              accounts={activeCompany.accounts}
              ledger={ledger}
              invoices={activeCompany.invoices}
              journals={activeCompany.journals}
            />
          )}
          {activeTab === 'statements' && (
            <FinancialStatementsView
              companyName={activeCompany.name}
              fiscalYearEnd={activeCompany.fiscalYearEnd}
              statements={statements}
              cashFlow={cashFlow}
              review={review}
              onSubmit={submitStatementReview}
            />
          )}
          {activeTab === 'working-papers' && (
            <WorkingPapersView
              companyName={activeCompany.name}
              ledger={reportingLedger}
              statements={statements}
            />
          )}
          {(activeTab === 'study' || activeTab === 'exam') && (
            <StudyExamView
              mode={activeTab}
              topicProgress={topicProgress}
              onMarkRead={handleMarkRead}
              onSubmitExam={handleSubmitExam}
              onPracticeTopic={topic => {
                setPracticeTopicReq(topic);
                setActiveTab('practice');
              }}
              onGoToTab={tab => setActiveTab(tab)}
            />
          )}
        </main>
      </div>

      <footer className="border-t border-slate-200 bg-white px-6 py-4">
        <p className="text-[11px] leading-relaxed text-slate-500 max-w-4xl">
          An independent study project. Not affiliated with, endorsed by, or connected to ACCA
          or the IFRS Foundation. Standard references link to official sources.
        </p>
      </footer>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={u => {
          setUser(u);
          syncFromServer();
          notify(`Welcome back, ${u.name}!`);
        }}
      />
    </div>
  );
}
