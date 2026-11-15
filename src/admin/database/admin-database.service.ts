import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'node:crypto';
import { SessionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AdminAuthService } from '../auth/admin-auth.service.js';

/** How long the "PIN checked" ticket lasts, and the words typed to clear everything. */
export const TICKET_TTL_MS = 2 * 60 * 1000;
export const RESET_ALL_PHRASE = 'DELETE EVERYTHING';
const CHUNK = 5000;

/** What was (or would be) removed. */
export interface ResetCounts {
  bills: number;
  openSessions: number;
  revenue: number;
  expenses: number;
  payouts: number;
  salaryPayments: number;
  openingClosingBalances: number;
  checklistTicks: number;
  whatsappMessages: number;
  /** Customers whose visits and rewards are set back to zero (their name and number are kept). */
  customersReset: number;
  /** Customers removed completely (clearing everything only). */
  customersDeleted: number;
  offers: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const chunks = <T,>(items: T[]): T[][] => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

/**
 * Clearing data from Admin → Clear database. Every step is guarded:
 *  1. the signed-in admin types their PIN again (limited to 5 wrong tries), which gives a ticket that is good for
 *     two minutes, for one thing only (one named branch, or everything), and for one use;
 *  2. the reset itself needs that ticket, and runs as ONE database transaction (all of it or none of it);
 *  3. a branch reset only ever touches rows that belong to that branch (and the loyalty counts of the customers who
 *     were billed there), so no other branch's bills, money or numbers change;
 *  4. what was removed is written to a log.
 */
@Injectable()
export class AdminDatabaseService {
  private readonly logger = new Logger('DatabaseReset');
  private readonly spent = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AdminAuthService,
    private readonly config: ConfigService,
  ) {}

  // ── Tickets ─────────────────────────────────────────────────────────

  private secret(): string {
    const s = this.config.get<string>('JWT_SECRET') || this.config.get<string>('SUPABASE_SECRET_KEY');
    if (!s) throw new ConflictException('The server has no signing key set up.');
    return s;
  }

  private sign(payload: string): string {
    return crypto.createHmac('sha256', this.secret()).update(`db-reset:${payload}`).digest('base64url');
  }

  /** Checks the admin's PIN and hands back a ticket for one scope ("ALL" or "BRANCH:<id>"). */
  async issueTicket(adminId: string, pin: string, scope: string) {
    if (scope !== 'ALL') {
      const branch = await this.prisma.branch.findUnique({ where: { id: scope }, select: { id: true } });
      if (!branch) throw new NotFoundException('Branch not found.');
    }
    await this.auth.confirmPin(adminId, pin);
    const exp = Date.now() + TICKET_TTL_MS;
    const payload = Buffer.from(JSON.stringify({ a: adminId, s: scope === 'ALL' ? 'ALL' : `BRANCH:${scope}`, e: exp, n: crypto.randomUUID() })).toString('base64url');
    return { ticket: `${payload}.${this.sign(payload)}`, expiresInSeconds: TICKET_TTL_MS / 1000 };
  }

  /** The ticket must be this admin's, for this scope, unexpired, genuine, and not used before. */
  private useTicket(adminId: string, scope: string, ticket: string) {
    const [payload, signature] = (ticket ?? '').split('.');
    // 400, not 401: a 401 makes the app think the sign-in expired and sign the admin out.
    const bad = () => new BadRequestException('Please enter your PIN again to continue.');
    if (!payload || !signature) throw bad();
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) throw bad();
    let data: { a: string; s: string; e: number; n: string };
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw bad();
    }
    if (data.a !== adminId || data.s !== scope || data.e < Date.now() || this.spent.has(data.n)) throw bad();
    this.spent.set(data.n, data.e);
    for (const [nonce, until] of this.spent) if (until < Date.now()) this.spent.delete(nonce);
  }

  // ── What would be removed ───────────────────────────────────────────

  async preview(scope: string) {
    if (scope === 'ALL') {
      const [bills, openSessions, revenue, expenses, payouts, salaryPayments, balances, checklist, messages, customers, offers] = await Promise.all([
        this.prisma.session.count({ where: { status: SessionStatus.COMPLETED } }),
        this.prisma.session.count({ where: { status: SessionStatus.ACTIVE } }),
        this.revenueOf({}),
        this.prisma.branchTransaction.count(),
        this.prisma.staffPayout.count(),
        this.prisma.salaryPayment.count(),
        this.prisma.dailyBalance.count(),
        this.prisma.checklistCompletion.count(),
        this.prisma.whatsappMessage.count(),
        this.prisma.customer.count(),
        this.prisma.whatsappOffer.count(),
      ]);
      return { scope: 'ALL', branchName: null, nextInvoice: null, counts: { bills, openSessions, revenue, expenses, payouts, salaryPayments, openingClosingBalances: balances, checklistTicks: checklist, whatsappMessages: messages, customersReset: 0, customersDeleted: customers, offers } as ResetCounts };
    }
    const branch = await this.prisma.branch.findUnique({ where: { id: scope }, select: { id: true, name: true, invoicePrefix: true } });
    if (!branch) throw new NotFoundException('Branch not found.');
    const where = { branchId: scope };
    const sessionIds = (await this.prisma.session.findMany({ where, select: { id: true, customerId: true } }));
    const [bills, openSessions, revenue, expenses, payouts, salaryPayments, balances, checklist, counters] = await Promise.all([
      this.prisma.session.count({ where: { ...where, status: SessionStatus.COMPLETED } }),
      this.prisma.session.count({ where: { ...where, status: SessionStatus.ACTIVE } }),
      this.revenueOf(where),
      this.prisma.branchTransaction.count({ where }),
      this.prisma.staffPayout.count({ where }),
      this.prisma.salaryPayment.count({ where }),
      this.prisma.dailyBalance.count({ where }),
      this.prisma.checklistCompletion.count({ where }),
      this.prisma.branchInvoiceCounter.findMany({ where, select: { fy: true, last: true } }),
    ]);
    let messages = 0;
    for (const ids of chunks(sessionIds.map((s) => s.id))) messages += await this.prisma.whatsappMessage.count({ where: { sessionId: { in: ids } } });
    const customers = new Set(sessionIds.map((s) => s.customerId).filter((x): x is string => !!x));
    const issued = counters.reduce((a, c) => a + c.last, 0);
    return {
      scope,
      branchName: branch.name,
      nextInvoice: { prefix: branch.invoicePrefix, issuedSoFar: issued },
      counts: { bills, openSessions, revenue, expenses, payouts, salaryPayments, openingClosingBalances: balances, checklistTicks: checklist, whatsappMessages: messages, customersReset: customers.size, customersDeleted: 0, offers: 0 } as ResetCounts,
    };
  }

  private async revenueOf(where: { branchId?: string }): Promise<number> {
    const r = await this.prisma.session.aggregate({ where: { ...where, status: SessionStatus.COMPLETED }, _sum: { totalAmount: true, tipAmount: true } });
    return round2(Number(r._sum.totalAmount ?? 0) - Number(r._sum.tipAmount ?? 0));
  }

  // ── Clearing one branch ─────────────────────────────────────────────

  async resetBranch(adminId: string, ticket: string, branchId: string) {
    const branch = await this.prisma.branch.findUnique({ where: { id: branchId }, select: { id: true, name: true } });
    if (!branch) throw new NotFoundException('Branch not found.');
    this.useTicket(adminId, `BRANCH:${branchId}`, ticket);
    const where = { branchId };
    const before = await this.preview(branchId);

    const deleted = await this.prisma.$transaction(
      async (tx) => {
        const sessions = await tx.session.findMany({ where, select: { id: true, customerId: true } });
        const customerIds = [...new Set(sessions.map((s) => s.customerId).filter((x): x is string => !!x))];

        // 1. Everything that belongs to this branch only.
        let messages = 0;
        for (const ids of chunks(sessions.map((s) => s.id))) messages += (await tx.whatsappMessage.deleteMany({ where: { sessionId: { in: ids } } })).count;
        await tx.session.deleteMany({ where }); // takes the bill lines with it
        const expenses = (await tx.branchTransaction.deleteMany({ where })).count;
        const payouts = (await tx.staffPayout.deleteMany({ where })).count;
        const salaryPayments = (await tx.salaryPayment.deleteMany({ where })).count;
        const balances = (await tx.dailyBalance.deleteMany({ where })).count;
        const checklist = (await tx.checklistCompletion.deleteMany({ where })).count;
        // 2. This branch's invoice numbers start again from 1.
        await tx.branchInvoiceCounter.deleteMany({ where });

        // 3. Customers keep their name and number. Their visits and free-visit progress are worked out again from the
        //    bills they still have at OTHER branches (none, for a customer who only came here), so loyalty elsewhere
        //    is not touched.
        let reset = 0;
        for (const ids of chunks(customerIds)) {
          const left = await tx.session.groupBy({
            by: ['customerId'],
            where: { customerId: { in: ids }, status: SessionStatus.COMPLETED, isLoyaltyCounted: true },
            _count: { _all: true },
          });
          const remaining = new Map(left.map((r) => [r.customerId as string, r._count._all]));
          const none = ids.filter((id) => !remaining.has(id));
          if (none.length) await tx.customer.updateMany({ where: { id: { in: none } }, data: { qualifyingCompletedSessionsCount: 0, rewardEarned: false } });
          for (const [id, count] of remaining) {
            await tx.customer.update({ where: { id }, data: { qualifyingCompletedSessionsCount: count, rewardEarned: count > 0 && count % 6 === 0 } });
          }
          reset += ids.length;
        }
        const counts: ResetCounts = {
          bills: before.counts.bills,
          openSessions: before.counts.openSessions,
          revenue: before.counts.revenue,
          expenses,
          payouts,
          salaryPayments,
          openingClosingBalances: balances,
          checklistTicks: checklist,
          whatsappMessages: messages,
          customersReset: reset,
          customersDeleted: 0,
          offers: 0,
        };
        await tx.databaseResetLog.create({ data: { adminId, scope: 'BRANCH', branchId, branchName: branch.name, deleted: counts as never } });
        return counts;
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    this.logger.warn(`Admin ${adminId} cleared the data of branch ${branch.name} (${branchId}): ${JSON.stringify(deleted)}`);
    return { message: `${branch.name} was cleared. Its numbers start again from zero.`, deleted };
  }

  // ── Clearing everything ─────────────────────────────────────────────

  /**
   * Removes every bill, expense, payout, balance, checklist tick, WhatsApp message and offer log, and every customer.
   * Kept: the branches, staff and their PINs, the menu and prices, products, checklist tasks, discounts, GST and all
   * other settings, the admin login, and the WhatsApp "do not message" list (so someone who said STOP is never
   * messaged again).
   */
  async resetAll(adminId: string, ticket: string, phrase: string) {
    if ((phrase ?? '').trim().toUpperCase() !== RESET_ALL_PHRASE) {
      throw new BadRequestException(`Type ${RESET_ALL_PHRASE} to confirm.`);
    }
    this.useTicket(adminId, 'ALL', ticket);
    const before = await this.preview('ALL');
    const deleted = await this.prisma.$transaction(
      async (tx) => {
        const messages = (await tx.whatsappMessage.deleteMany({})).count;
        const offers = (await tx.whatsappOffer.deleteMany({})).count;
        await tx.session.deleteMany({});
        const expenses = (await tx.branchTransaction.deleteMany({})).count;
        const payouts = (await tx.staffPayout.deleteMany({})).count;
        const salaryPayments = (await tx.salaryPayment.deleteMany({})).count;
        const balances = (await tx.dailyBalance.deleteMany({})).count;
        const checklist = (await tx.checklistCompletion.deleteMany({})).count;
        await tx.branchInvoiceCounter.deleteMany({});
        const customers = (await tx.customer.deleteMany({})).count;
        const counts: ResetCounts = {
          bills: before.counts.bills,
          openSessions: before.counts.openSessions,
          revenue: before.counts.revenue,
          expenses,
          payouts,
          salaryPayments,
          openingClosingBalances: balances,
          checklistTicks: checklist,
          whatsappMessages: messages,
          customersReset: 0,
          customersDeleted: customers,
          offers,
        };
        await tx.databaseResetLog.create({ data: { adminId, scope: 'ALL', deleted: counts as never } });
        return counts;
      },
      { timeout: 300_000, maxWait: 10_000 },
    );
    this.logger.warn(`Admin ${adminId} cleared the WHOLE database: ${JSON.stringify(deleted)}`);
    return { message: 'The whole database was cleared. Every branch starts again from zero.', deleted };
  }

  async log() {
    const rows = await this.prisma.databaseResetLog.findMany({ orderBy: { at: 'desc' }, take: 20 });
    return { data: rows.map((r) => ({ id: r.id, at: r.at, scope: r.scope, branchName: r.branchName, deleted: r.deleted })) };
  }
}
