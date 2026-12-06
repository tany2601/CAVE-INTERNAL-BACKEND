import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { buildPayroll } from './payroll.js';
import { AdminPayrollService } from './admin-payroll.service.js';

const staff = (over: any = {}) => ({
  id: 'u1', name: 'Ajmal', branchId: 'b1', branch: 'CAVE Karkala', role: 'STYLIST', photoUrl: null, commissionAtMonthEnd: true, monthlySalary: 20000,
  commissionModel: 'FLAT_PERCENTAGE', flatCommissionPercentage: 10, commissionSlabs: [], ...over,
});
const bill = (total: number, tip: number, cgst = 0, id = 'u1') => ({ stylistId: id, totalAmount: total, tipAmount: tip, gstServicesCgst: cgst, gstServicesSgst: cgst, gstProductsCgst: 0, gstProductsSgst: 0 });

describe('commission base', () => {
  it('a ₹500 service billed at ₹525 (GST on top): 10% commission is on ₹500, not ₹525', () => {
    const { rows } = buildPayroll({ staff: [staff()], sessions: [bill(525, 0, 12.5)], advances: [], salaryPayments: [], payouts: [] });
    expect(rows[0]).toMatchObject({ sales: 500, commissionEarned: 50 });
  });

  it('the tip and the GST never count: ₹300 bill with GST inside and a ₹50 tip', () => {
    // 350 paid = 285.72 taxable + 7.14 + 7.14 GST + 50 tip
    const { rows } = buildPayroll({ staff: [staff()], sessions: [bill(350, 50, 7.14)], advances: [], salaryPayments: [], payouts: [] });
    expect(rows[0]).toMatchObject({ sales: 285.72, commissionEarned: 28.57, tipsEarned: 50 });
  });
});

describe('payroll for a month', () => {
  const input = {
    staff: [staff(), staff({ id: 'u2', name: 'Bilal', monthlySalary: 15000, commissionModel: 'MONTHLY_TARGET', flatCommissionPercentage: null, commissionSlabs: [{ minRevenue: 10000, commissionPercentage: 5, slabOrder: 1 }, { minRevenue: 30000, commissionPercentage: 8, slabOrder: 2 }] })],
    sessions: [bill(30000, 100), bill(21000, 0, 0, 'u2'), bill(11000, 40, 0, 'u2')],
    advances: [{ employeeId: 'u1', amount: 2000 }, { employeeId: 'u1', amount: 500.5 }],
    salaryPayments: [{ userId: 'u1', amount: 10000 }],
    payouts: [
      { userId: 'u1', kind: 'COMMISSION' as const, amount: 1000, paymentMode: 'CASH' as const, via: null },
      { userId: 'u1', kind: 'TIP_WITHDRAWAL' as const, amount: 100, paymentMode: 'GPAY' as const, via: null },
    ],
  };
  const { rows, totals } = buildPayroll(input);
  const a = rows[0];
  const b = rows[1];

  it('shows salary, advances, commission, tips and what is left to pay, with and without commission', () => {
    // Ajmal: sales 29900 (30000 − 100 tip), 10% = 2990 earned, 1000 already handed over → 1990 due
    expect(a).toMatchObject({ sales: 29900, commissionEarned: 2990, commissionPaid: 1000, commissionDue: 1990, tipsEarned: 100, tipsPaid: 100, tipsBalance: 0 });
    // 20000 − 2500.50 advances − 10000 salary paid
    expect(a.toPayWithoutCommission).toBe(7499.5);
    expect(a.toPayWithCommission).toBe(9489.5);
  });

  it('a target slab is the one the whole month reached', () => {
    // Bilal: 21000 + 10960 = 31960 sales → the 8% slab
    expect(b).toMatchObject({ sales: 31960, commissionEarned: 2556.8, commissionDue: 2556.8, tipsEarned: 40, tipsBalance: 40 });
    expect(b.toPayWithCommission).toBe(15000 + 2556.8);
  });

  it('totals are exact sums', () => {
    expect(totals.commissionDue).toBe(1990 + 2556.8);
    expect(totals.toPayWithCommission).toBe(9489.5 + 17556.8);
    expect(totals.toPayWithoutCommission).toBe(7499.5 + 15000);
  });

  it('nobody with no sales has commission, and over-paid commission never goes negative', () => {
    const r = buildPayroll({ staff: [staff()], sessions: [], advances: [], salaryPayments: [], payouts: [{ userId: 'u1', kind: 'COMMISSION', amount: 500, paymentMode: 'CASH', via: null }] }).rows[0];
    expect(r).toMatchObject({ commissionEarned: 0, commissionPaid: 500, commissionDue: 0 });
  });
});

describe('paying a month: salary and commission together', () => {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const prevMonth = (() => { const d = new Date(`${today.slice(0, 8)}01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();

  const make = (over: any = {}) => {
    const created: any = { salary: [], payout: [] };
    const prisma: any = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', name: 'Ajmal', isActive: true, branchId: 'b1', role: { name: 'STYLIST' } }),
        findMany: vi.fn().mockResolvedValue([{ ...staff(), branch: { name: 'CAVE Karkala', commissionAtMonthEnd: true }, role: { name: 'STYLIST' }, commissionSlabs: [] }]),
      },
      session: { findMany: vi.fn().mockResolvedValue([bill(10000, 0)]) }, // 10% → 1000 earned
      branchTransaction: { findMany: vi.fn().mockResolvedValue([]) },
      salaryPayment: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn(async ({ data }: any) => { created.salary.push(data); return { ...data, amount: data.amount }; }) },
      staffPayout: { findMany: vi.fn().mockResolvedValue(over.paid ?? []), create: vi.fn(async ({ data }: any) => { created.payout.push(data); return { ...data, amount: data.amount }; }) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    return { service: new AdminPayrollService(prisma), created, prisma };
  };

  it('records the salary part and the commission part together, for that month', async () => {
    const { service, created } = make();
    const r = await service.payMonth({ userId: 'u1', month: prevMonth, salaryAmount: 18000, commissionAmount: 1000, via: 'BANK_TRANSFER' } as any);
    expect(r).toMatchObject({ salary: 18000, commission: 1000, total: 19000 });
    expect(created.salary[0]).toMatchObject({ amount: 18000, via: 'BANK_TRANSFER', forMonth: prevMonth });
    expect(created.payout[0]).toMatchObject({ kind: 'COMMISSION', amount: 1000, via: 'BANK_TRANSFER', paymentMode: 'GPAY', branchId: 'b1' });
    // the commission belongs to the last day of that month
    expect(created.payout[0].forDate.toISOString().slice(0, 7)).toBe(prevMonth);
  });

  it('cannot pay more commission than is due, and nothing is recorded when it is refused', async () => {
    const { service, created } = make({ paid: [{ userId: 'u1', kind: 'COMMISSION', amount: 600, paymentMode: 'CASH', via: null }] });
    await expect(service.payMonth({ userId: 'u1', month: prevMonth, salaryAmount: 18000, commissionAmount: 500, via: 'CASH' } as any)).rejects.toThrow(/Only ₹400/);
    expect(created.salary).toEqual([]);
    expect(created.payout).toEqual([]);
  });

  it('commission for a month cannot be paid before the month is over, but salary can', async () => {
    const { service, created } = make();
    await expect(service.payMonth({ userId: 'u1', month: today.slice(0, 7), commissionAmount: 100, via: 'CASH' } as any)).rejects.toBeInstanceOf(ConflictException);
    await service.payMonth({ userId: 'u1', month: today.slice(0, 7), salaryAmount: 5000, via: 'CASH' } as any);
    expect(created.salary).toHaveLength(1);
    expect(created.payout).toHaveLength(0);
  });

  it('needs an amount, a real person, and a month that has started', async () => {
    const { service, prisma } = make();
    await expect(service.payMonth({ userId: 'u1', month: prevMonth, via: 'CASH' } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.payMonth({ userId: 'u1', month: '2999-01', salaryAmount: 1, via: 'CASH' } as any)).rejects.toThrow(/not started/);
    prisma.user.findUnique.mockResolvedValue({ id: 'a1', isActive: true, branchId: null, role: { name: 'ADMIN' } });
    await expect(service.payMonth({ userId: 'a1', month: prevMonth, salaryAmount: 1, via: 'CASH' } as any)).rejects.toThrow(/invalid/i);
  });
});

describe('how commission is paid is chosen for each branch', () => {
  const branches = [
    { id: 'b1', name: 'CAVE Karkala', commissionAtMonthEnd: false },
    { id: 'b2', name: 'CAVE BTM Layout', commissionAtMonthEnd: false },
  ];
  const make = () => {
    const prisma: any = {
      branch: {
        findMany: vi.fn(async () => branches.map((b) => ({ ...b }))),
        findUnique: vi.fn(async ({ where }: any) => branches.find((b) => b.id === where.id) ?? null),
        update: vi.fn(async ({ where, data }: any) => { Object.assign(branches.find((b) => b.id === where.id)!, data); }),
      },
    };
    return { service: new AdminPayrollService(prisma), prisma };
  };

  it('changing one branch leaves the other alone', async () => {
    const { service, prisma } = make();
    const r = await service.saveSettings('b2', true);
    expect(prisma.branch.update).toHaveBeenCalledWith({ where: { id: 'b2' }, data: { commissionAtMonthEnd: true } });
    expect(r.branches.map((b) => [b.name, b.commissionAtMonthEnd])).toEqual([['CAVE Karkala', false], ['CAVE BTM Layout', true]]);
  });

  it('an unknown branch is refused', async () => {
    const { service } = make();
    await expect(service.saveSettings('nope', true)).rejects.toThrow(/Branch not found/);
  });

  it('each payroll row carries its own branch\'s choice', () => {
    const { rows } = buildPayroll({ staff: [staff({ commissionAtMonthEnd: false }), staff({ id: 'u2', name: 'Bilal', commissionAtMonthEnd: true })], sessions: [], advances: [], salaryPayments: [], payouts: [] });
    expect(rows.map((r) => r.commissionAtMonthEnd)).toEqual([false, true]);
  });
});
