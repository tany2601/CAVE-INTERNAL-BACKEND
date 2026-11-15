import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AdminDatabaseService, RESET_ALL_PHRASE } from './admin-database.service.js';

const config = { get: (k: string) => (k === 'JWT_SECRET' ? 'test-secret-test-secret-test-secret-1234' : undefined) } as any;

describe('clearing data: the PIN ticket', () => {
  let prisma: any;
  let auth: any;
  let service: AdminDatabaseService;
  const emptyTx = () => ({
    session: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }), groupBy: vi.fn().mockResolvedValue([]), count: vi.fn() },
    whatsappMessage: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    whatsappOffer: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    branchTransaction: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    staffPayout: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    salaryPayment: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    dailyBalance: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    checklistCompletion: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    branchInvoiceCounter: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    customer: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), updateMany: vi.fn(), update: vi.fn() },
    databaseResetLog: { create: vi.fn() },
  });
  let tx: ReturnType<typeof emptyTx>;

  beforeEach(() => {
    tx = emptyTx();
    const count = vi.fn().mockResolvedValue(0);
    prisma = {
      branch: { findUnique: vi.fn(async ({ where }: any) => (where.id === 'b1' || where.id === 'b2' ? { id: where.id, name: `Branch ${where.id}`, invoicePrefix: 'KAR' } : null)) },
      session: { count, aggregate: vi.fn().mockResolvedValue({ _sum: {} }), findMany: vi.fn().mockResolvedValue([]) },
      branchTransaction: { count }, staffPayout: { count }, salaryPayment: { count }, dailyBalance: { count }, checklistCompletion: { count },
      whatsappMessage: { count }, whatsappOffer: { count }, customer: { count },
      branchInvoiceCounter: { findMany: vi.fn().mockResolvedValue([]) },
      databaseResetLog: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    auth = { confirmPin: vi.fn().mockResolvedValue(undefined) };
    service = new AdminDatabaseService(prisma, auth, config);
  });

  it('is only given after the PIN is checked, and a wrong PIN gives nothing', async () => {
    auth.confirmPin.mockRejectedValue(new BadRequestException('That PIN is not correct.'));
    await expect(service.issueTicket('a1', '000000', 'b1')).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('is refused for a branch that does not exist', async () => {
    await expect(service.issueTicket('a1', '202600', 'nope')).rejects.toThrow(NotFoundException);
  });

  it('clears nothing without a genuine ticket', async () => {
    for (const ticket of ['', 'abc', 'abc.def', 'x.y.z']) {
      await expect(service.resetBranch('a1', ticket, 'b1'), ticket).rejects.toThrow(BadRequestException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('works once only', async () => {
    const { ticket } = await service.issueTicket('a1', '202600', 'b1');
    await service.resetBranch('a1', ticket, 'b1');
    await expect(service.resetBranch('a1', ticket, 'b1')).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('is good for one branch only: it cannot clear another, or everything', async () => {
    const { ticket } = await service.issueTicket('a1', '202600', 'b1');
    await expect(service.resetBranch('a1', ticket, 'b2')).rejects.toThrow(BadRequestException);
    await expect(service.resetAll('a1', ticket, RESET_ALL_PHRASE)).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('is good for one admin only', async () => {
    const { ticket } = await service.issueTicket('a1', '202600', 'b1');
    await expect(service.resetBranch('someone-else', ticket, 'b1')).rejects.toThrow(BadRequestException);
  });

  it('cannot be altered or made up', async () => {
    const { ticket } = await service.issueTicket('a1', '202600', 'b1');
    const [payload, sig] = ticket.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), s: 'ALL' })).toString('base64url');
    await expect(service.resetAll('a1', `${forged}.${sig}`, RESET_ALL_PHRASE)).rejects.toThrow(BadRequestException);
    const other = new AdminDatabaseService(prisma, auth, { get: () => 'a-different-secret-a-different-secret-1234' } as any);
    await expect(other.resetBranch('a1', ticket, 'b1')).rejects.toThrow(BadRequestException);
  });

  it('runs out after two minutes', async () => {
    const { ticket } = await service.issueTicket('a1', '202600', 'b1');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 2 * 60 * 1000 + 1000);
    await expect(service.resetBranch('a1', ticket, 'b1')).rejects.toThrow(BadRequestException);
    vi.useRealTimers();
  });

  it('clearing everything also needs the words typed', async () => {
    const { ticket } = await service.issueTicket('a1', '202600', 'ALL');
    await expect(service.resetAll('a1', ticket, 'yes')).rejects.toThrow(BadRequestException);
    // the ticket was not used up by the wrong words
    await expect(service.resetAll('a1', ticket, 'delete everything')).resolves.toMatchObject({ message: expect.stringContaining('whole database') });
  });
});

describe('clearing one branch only touches that branch', () => {
  it('every delete is limited to the branch, and the customers are only worked out again', async () => {
    const tx: any = {
      session: { findMany: vi.fn().mockResolvedValue([{ id: 's1', customerId: 'c1' }, { id: 's2', customerId: 'c2' }, { id: 's3', customerId: null }]), deleteMany: vi.fn().mockResolvedValue({ count: 3 }), groupBy: vi.fn().mockResolvedValue([{ customerId: 'c2', _count: { _all: 6 } }]) },
      whatsappMessage: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
      branchTransaction: { deleteMany: vi.fn().mockResolvedValue({ count: 4 }) },
      staffPayout: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
      salaryPayment: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      dailyBalance: { deleteMany: vi.fn().mockResolvedValue({ count: 5 }) },
      checklistCompletion: { deleteMany: vi.fn().mockResolvedValue({ count: 7 }) },
      branchInvoiceCounter: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
      customer: { deleteMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
      databaseResetLog: { create: vi.fn() },
    };
    const count = vi.fn().mockResolvedValue(0);
    const prisma: any = {
      branch: { findUnique: vi.fn().mockResolvedValue({ id: 'b1', name: 'CAVE BTM', invoicePrefix: 'BTM' }) },
      session: { count, aggregate: vi.fn().mockResolvedValue({ _sum: { totalAmount: 1000, tipAmount: 50 } }), findMany: vi.fn().mockResolvedValue([{ id: 's1', customerId: 'c1' }]) },
      branchTransaction: { count }, staffPayout: { count }, salaryPayment: { count }, dailyBalance: { count }, checklistCompletion: { count }, whatsappMessage: { count },
      branchInvoiceCounter: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const service = new AdminDatabaseService(prisma, { confirmPin: vi.fn() } as any, config);
    const { ticket } = await service.issueTicket('a1', '202600', 'b1');
    const res = await service.resetBranch('a1', ticket, 'b1');

    const scoped = { where: { branchId: 'b1' } };
    for (const model of ['session', 'branchTransaction', 'staffPayout', 'salaryPayment', 'dailyBalance', 'checklistCompletion', 'branchInvoiceCounter']) {
      expect(tx[model].deleteMany, model).toHaveBeenCalledWith(scoped);
    }
    expect(tx.whatsappMessage.deleteMany).toHaveBeenCalledWith({ where: { sessionId: { in: ['s1', 's2', 's3'] } } }); // only this branch's bills
    expect(tx.customer.deleteMany).not.toHaveBeenCalled(); // no customer is ever deleted by a branch reset
    // c1 had nothing left anywhere else: back to zero. c2 still has 6 completed visits elsewhere: kept (and earns the free haircut).
    expect(tx.customer.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['c1'] } }, data: { qualifyingCompletedSessionsCount: 0, rewardEarned: false } });
    expect(tx.customer.update).toHaveBeenCalledWith({ where: { id: 'c2' }, data: { qualifyingCompletedSessionsCount: 6, rewardEarned: true } });
    expect(tx.session.groupBy.mock.calls[0][0].where).toMatchObject({ customerId: { in: ['c1', 'c2'] }, isLoyaltyCounted: true }); // counted from the bills that remain
    expect(tx.databaseResetLog.create).toHaveBeenCalled();
    expect(res.deleted).toMatchObject({ expenses: 4, payouts: 1, openingClosingBalances: 5, whatsappMessages: 2, customersReset: 2, customersDeleted: 0 });
  });
});
