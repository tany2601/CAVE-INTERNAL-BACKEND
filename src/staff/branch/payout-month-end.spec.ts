import { describe, it, expect, vi } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { BranchOpsService } from './branch.service.js';

describe('commission on the spot is blocked when it is paid at month end', () => {
  it('refuses a commission payout (409) and writes nothing; tips can still be withdrawn', async () => {
    const prisma: any = {
      appSetting: { findUnique: vi.fn().mockResolvedValue({ value: { commissionAtMonthEnd: true } }) },
      branch: { findUnique: vi.fn().mockResolvedValue({ id: 'b1', name: 'B', isActive: true }) },
      user: { findUnique: vi.fn().mockResolvedValue({ id: 'u1', isActive: true, branchId: 'b1' }), findMany: vi.fn().mockResolvedValue([{ id: 'u1', name: 'A', commissionSlabs: [], commissionModel: null, dailyRevenueTarget: 0 }]) },
      staffPayout: { create: vi.fn().mockResolvedValue({ id: 'p', userId: 'u1', kind: 'TIP_WITHDRAWAL', amount: 50, paymentMode: 'CASH', createdAt: new Date() }), aggregate: vi.fn().mockResolvedValue({ _sum: { amount: 0 } }), groupBy: vi.fn().mockResolvedValue([]) },
      session: { findMany: vi.fn().mockResolvedValue([{ stylistId: 'u1', totalAmount: 100, tipAmount: 50, gstServicesCgst: 0, gstServicesSgst: 0, gstProductsCgst: 0, gstProductsSgst: 0, paymentMode: 'CASH', startedAt: null, closedAt: new Date(), services: [] }]), groupBy: vi.fn().mockResolvedValue([]) },
    };
    const service = new BranchOpsService(prisma, { formatSessionOutput: vi.fn() } as never);
    await expect(service.createPayout({ branchId: 'b1' }, { userId: 'u1', kind: 'COMMISSION', paymentMode: 'CASH', amount: 10 } as any)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.staffPayout.create).not.toHaveBeenCalled();
  });

  it('allows the commission payout when month end is off', async () => {
    const prisma: any = {
      appSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      branch: { findUnique: vi.fn().mockResolvedValue({ id: 'b1', name: 'B', isActive: true }) },
      user: { findUnique: vi.fn().mockResolvedValue({ id: 'u1', isActive: true, branchId: 'b1' }), findMany: vi.fn().mockResolvedValue([{ id: 'u1', name: 'A', commissionModel: 'FLAT_PERCENTAGE', flatCommissionPercentage: 10, commissionSlabs: [], dailyRevenueTarget: 0 }]) },
      staffPayout: { create: vi.fn().mockResolvedValue({ id: 'p', userId: 'u1', kind: 'COMMISSION', amount: 10, paymentMode: 'CASH', createdAt: new Date() }), aggregate: vi.fn().mockResolvedValue({ _sum: { amount: 0 } }), groupBy: vi.fn().mockResolvedValue([]) },
      sessionService: { findMany: vi.fn().mockResolvedValue([]), groupBy: vi.fn().mockResolvedValue([]) },
      session: { findMany: vi.fn().mockResolvedValue([{ stylistId: 'u1', totalAmount: 100, tipAmount: 0, gstServicesCgst: 0, gstServicesSgst: 0, gstProductsCgst: 0, gstProductsSgst: 0, paymentMode: 'CASH', startedAt: null, closedAt: new Date(), services: [] }]), groupBy: vi.fn().mockResolvedValue([{ stylistId: 'u1', _sum: { totalAmount: 100, tipAmount: 0, gstServicesCgst: 0, gstServicesSgst: 0, gstProductsCgst: 0, gstProductsSgst: 0 } }]) },
    };
    const service = new BranchOpsService(prisma, { formatSessionOutput: vi.fn() } as never);
    const r = await service.createPayout({ branchId: 'b1' }, { userId: 'u1', kind: 'COMMISSION', paymentMode: 'GPAY', amount: 10 } as any);
    expect(r.amount).toBe(10);
    expect(prisma.staffPayout.create).toHaveBeenCalled();
  });
});
