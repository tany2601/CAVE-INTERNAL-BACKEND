import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { buildPayments, imageInfo, renderPaymentsXlsx } from './payments-report.js';

const ExcelJS = createRequire(import.meta.url)('exceljs') as typeof import('exceljs');
const names = new Map([['b1', 'CAVE Karkala'], ['b2', 'CAVE BTM Layout']]);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const URL1 = 'https://x.supabase.co/storage/v1/object/public/cave-media/receipts/3f2b8c1e-5d4a-4b7e-9c0a-1234567890ab.png';

const data = {
  expenses: [
    { id: 'e1', branchId: 'b1', type: 'GENERAL_EXPENSE' as const, description: 'Towels', amount: 850.5, paymentMode: 'CASH' as const, receiptUrl: URL1, createdAt: new Date('2026-12-02T10:00:00+05:30'), employee: null, createdBy: { name: 'Manager' } },
    { id: 'e2', branchId: 'b1', type: 'EMPLOYEE_ADVANCE' as const, description: 'Advance', amount: 1000, paymentMode: 'GPAY' as const, receiptUrl: null, createdAt: new Date('2026-12-03T10:00:00+05:30'), employee: { name: 'Ajmal' }, createdBy: { name: 'Manager' } },
    { id: 'e3', branchId: 'b2', type: 'GENERAL_EXPENSE' as const, description: 'Soap', amount: 99.99, paymentMode: 'GPAY' as const, receiptUrl: null, createdAt: new Date('2026-12-03T11:00:00+05:30'), employee: null, createdBy: null },
  ],
  payouts: [
    { branchId: 'b1', userId: 'u1', kind: 'COMMISSION' as const, amount: 120.25, paymentMode: 'CASH' as const, via: null, forDate: new Date('2026-12-02T00:00:00Z'), note: null, user: { name: 'Ajmal' } },
    { branchId: 'b1', userId: 'u1', kind: 'COMMISSION' as const, amount: 3000, paymentMode: 'GPAY' as const, via: 'BANK_TRANSFER' as const, forDate: new Date('2026-11-30T00:00:00Z'), note: 'Nov commission, paid with salary', user: { name: 'Ajmal' } },
    { branchId: 'b1', userId: 'u1', kind: 'TIP_WITHDRAWAL' as const, amount: 40, paymentMode: 'GPAY' as const, via: null, forDate: new Date('2026-12-02T00:00:00Z'), note: null, user: { name: 'Ajmal' } },
    { branchId: 'b2', userId: 'u2', kind: 'COMMISSION' as const, amount: 50, paymentMode: 'CASH' as const, via: 'CASH' as const, forDate: new Date('2026-11-30T00:00:00Z'), note: null, user: { name: 'Bilal' } },
  ],
  tipSessions: [{ stylistId: 'u1', tipAmount: 50 }, { stylistId: 'u1', tipAmount: 33.33 }, { stylistId: 'u2', tipAmount: 0 }],
  staff: [{ id: 'u1', name: 'Ajmal', branch: 'CAVE Karkala' }, { id: 'u2', name: 'Bilal', branch: 'CAVE BTM Layout' }, { id: 'u3', name: 'Idle', branch: 'CAVE Karkala' }],
};
const info = { scope: 'All branches', from: '2026-11-01', to: '2026-12-31', generatedAt: new Date() };

describe('expenses, commission and tips report', () => {
  const m = buildPayments(data, names, info);

  it('expenses: how each was paid, who it was for, and its bill', () => {
    expect(m.expenses.map((e) => [e.type, e.amount, e.medium, e.employee, !!e.receiptUrl])).toEqual([
      ['Expense', 850.5, 'Cash', '', true],
      ['Advance', 1000, 'GPay', 'Ajmal', false],
      ['Expense', 99.99, 'GPay', '', false],
    ]);
  });

  it('commission: for whom, how much, by what medium, on the spot or with the salary', () => {
    expect(m.commission.map((c) => [c.staff, c.amount, c.medium, c.how])).toEqual([
      ['Ajmal', 3000, 'Bank transfer', 'With salary'],
      ['Bilal', 50, 'Cash', 'With salary'],
      ['Ajmal', 120.25, 'Cash', 'On the spot'],
    ]);
    expect(m.tips.map((t) => [t.staff, t.amount, t.medium])).toEqual([['Ajmal', 40, 'GPay']]);
  });

  it('totals add up per medium, to the paisa', () => {
    expect(m.totals).toMatchObject({
      expensesCash: 850.5, expensesGpay: 99.99, expenses: 950.49, advancesGpay: 1000, advances: 1000,
      commissionCash: 170.25, commissionBank: 3000, commission: 3170.25, tipsGpay: 40, tips: 40,
    });
  });

  it('per person: commission by medium, tips earned and paid, and what is still owed (idle staff left out)', () => {
    expect(m.staff.map((s) => s.name)).toEqual(['Bilal', 'Ajmal']);
    expect(m.staff.find((s) => s.name === 'Ajmal')).toMatchObject({ commissionCash: 120.25, commissionBank: 3000, commissionTotal: 3120.25, tipsEarned: 83.33, tipsPaid: 40, tipsBalance: 43.33 });
  });

  it('reads the size of a PNG and a JPEG', () => {
    expect(imageInfo(PNG)).toEqual({ extension: 'png', width: 1, height: 1 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x58, 0x03, 0x20, 0x01, 0x01, 0x11, 0x00]);
    expect(imageInfo(jpeg)).toEqual({ extension: 'jpeg', height: 600, width: 800 });
    expect(imageInfo(Buffer.from('not an image'))).toBeNull();
  });

  it('the workbook has every sheet, with the bill picture inside the Expenses sheet', async () => {
    const file = await renderPaymentsXlsx(m, new Map([['e1', { buffer: PNG, extension: 'png' as const, width: 1, height: 1 }]]));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Summary', 'Expenses', 'Commission', 'Tips', 'By staff']);
    expect(wb.getWorksheet('Expenses')!.getImages()).toHaveLength(1);
    expect(wb.getWorksheet('Expenses')!.getRow(2).getCell(10).text).toBe('Open bill');
  });
});
