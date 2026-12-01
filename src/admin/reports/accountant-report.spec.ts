import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SessionStatus } from '@prisma/client';
import { SessionsService } from '../../staff/sessions/sessions.service.js';
import { DEFAULT_GST } from '../../common/gst.js';
import { aggregateFinance } from './finance.js';
import { billRow, buildBillReport, buildMonthly, monthsBetween, renderBillReportXlsx, renderMonthlyXlsx, BillSource } from './accountant-report.js';

const reqUser = { branchId: 'b1', role: 'MANAGER' };
const menu = [
  { id: 'p-hc', price: 300, serviceId: 'svc-hc', service: { name: 'Haircut' } },
  { id: 'p-wash', price: 100, serviceId: 'svc-wash', service: { name: 'Hair Wash' } },
  { id: 'p-beard', price: 175, serviceId: 'svc-beard', service: { name: 'Beard Trim & Shape' } },
  { id: 'p-nogst', price: 150, serviceId: 'svc-nogst', service: { name: 'Head Massage' } },
  { id: 'p-facial', price: 1699, serviceId: 'svc-facial', service: { name: 'Gold Facial' } },
];
const names = new Map([['b1', 'CAVE Karkala'], ['b2', 'CAVE BTM Layout']]);

/** A small, repeatable random number generator, so a failing combination can be found again. */
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

describe('bill report: every bill the app makes adds up, to the paisa', () => {
  let prisma: any;
  let tx: any;
  let service: SessionsService;
  let counter = 0;
  const gstConfig = () => ({ ...DEFAULT_GST, serviceModes: { 'svc-hc': 'INCLUDED_IN_PRICE', 'svc-beard': 'INCLUDED_IN_PRICE', 'svc-nogst': 'NO_GST' } });

  beforeEach(() => {
    counter = 0;
    tx = {
      session: { update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }), findUnique: vi.fn().mockResolvedValue({ id: 's1', services: [], products: [] }) },
      customer: { update: vi.fn() },
      branchInvoiceCounter: { upsert: vi.fn(async () => ({ last: ++counter })) },
      sessionService: { deleteMany: vi.fn(), createMany: vi.fn() },
      sessionProduct: { deleteMany: vi.fn(), createMany: vi.fn() },
    };
    prisma = {
      branch: { findUnique: vi.fn().mockResolvedValue({ id: 'b1', name: 'CAVE Karkala', code: 'KARKALA', isActive: true, invoicePrefix: 'KAR' }), findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn() },
      session: { findUnique: vi.fn().mockResolvedValue({ id: 's1', branchId: 'b1', status: SessionStatus.ACTIVE, isLoyaltyCounted: false, customerId: null, customer: null }) },
      branchServicePricing: { findMany: vi.fn(async ({ where }: any) => menu.filter((m) => where.id.in.includes(m.id))) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const cfg = gstConfig();
    service = new SessionsService(prisma, undefined, { get: async () => cfg, getForBranch: async () => cfg } as any);
  });

  it('taxable + no-GST + CGST + SGST + tip is exactly the total paid, across 400 different bills', async () => {
    const rand = rng(20261201);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    let gstBills = 0;
    for (let i = 0; i < 400; i += 1) {
      const services = Array.from({ length: Math.floor(rand() * 4) }, () => ({ servicePricingId: pick(menu).id }));
      const productSales = Array.from({ length: Math.floor(rand() * 3) }, () => ({ productName: 'Product', price: Math.round(rand() * 99900) / 100 + 1 }));
      const customServices = rand() < 0.2 ? [{ name: 'Special', price: Math.round(rand() * 50000) / 100 + 1 }] : [];
      if (services.length + productSales.length + customServices.length === 0) services.push({ servicePricingId: 'p-hc' });
      const body: any = { paymentMode: pick(['CASH', 'GPAY']), services, productSales, customServices, tipAmount: pick([0, 0, 20, 50, 33.33, 100]) };
      if (rand() < 0.5) body.serviceDiscount = rand() < 0.5 ? { type: 'PERCENTAGE', value: pick([5, 10, 12.5, 33]) } : { type: 'FIXED', value: pick([10, 25.5, 99]) };
      if (rand() < 0.4 && productSales.length) body.productDiscount = rand() < 0.5 ? { type: 'PERCENTAGE', value: pick([5, 10, 15]) } : { type: 'FIXED', value: pick([5, 49.99]) };
      let saved: any;
      try {
        await service.closeSession(reqUser, 's1', body);
        saved = tx.session.updateMany.mock.calls.at(-1)[0].data;
      } catch {
        continue; // a combination the app itself refuses (for example a discount bigger than the bill)
      }
      const invoice = tx.session.update.mock.calls.map((c: any) => c[0].data.invoiceNumber).filter(Boolean).at(-1);
      const src: BillSource = { id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, branchId: 'b1', customerName: 'X', customerMobile: null, closedAt: new Date(), createdAt: new Date(), isEdited: false, services: [], products: [], ...saved, invoiceNumber: invoice ?? null };
      const row = billRow(src, 'CAVE Karkala');
      if (row.gap !== 0) throw new Error(`Bill ${i} does not add up (off by ${row.gap} paise): ${JSON.stringify({ body, saved })}`);
      expect(row.cgst).toBe(row.sgst);
      gstBills += 1;
      tx.session.update.mockClear();
    }
    expect(gstBills).toBeGreaterThan(300);
  });

  it('a bill from before GST was switched on counts as no-GST value, and still adds up', () => {
    const src: BillSource = {
      id: 'aaaaaaaa-0000-0000-0000-000000000001', branchId: 'b1', customerName: 'Old', customerMobile: '9845012345', closedAt: new Date(), createdAt: new Date(), isEdited: true,
      paymentMode: 'CASH' as any, subtotal: 500, discountAmount: 50, tipAmount: 30, totalAmount: 480, invoiceNumber: null, gstin: null,
      gstServicesRate: 0, gstServicesTaxable: 0, gstServicesCgst: 0, gstServicesSgst: 0, gstServicesExempt: 0, gstProductsRate: 0, gstProductsTaxable: 0, gstProductsCgst: 0, gstProductsSgst: 0,
      services: [{ serviceName: 'Haircut', price: 300 }, { serviceName: 'Haircut', price: 300 }], products: [],
    };
    const row = billRow(src, 'CAVE Karkala');
    expect(row).toMatchObject({ taxable: 0, noGst: 450, cgst: 0, sgst: 0, tip: 30, total: 480, gap: 0, invoiceNo: '', phone: '9845012345', services: 'Haircut ×2', edited: true });
  });

  it('a bill that does not add up is shown, not hidden', () => {
    const src: any = { id: 'bbbbbbbb-0000-0000-0000-000000000002', branchId: 'b1', customerName: 'Bad', customerMobile: null, closedAt: new Date(), createdAt: new Date(), isEdited: false, paymentMode: 'GPAY', subtotal: 100, discountAmount: 0, tipAmount: 0, totalAmount: 105, invoiceNumber: 'KAR/26-27/00001', gstin: '29AAOCC1889N1ZO', gstServicesRate: 5, gstServicesTaxable: 100, gstServicesCgst: 2.5, gstServicesSgst: 2, gstServicesExempt: 0, gstProductsRate: 0, gstProductsTaxable: 0, gstProductsCgst: 0, gstProductsSgst: 0, services: [], products: [] };
    const report = buildBillReport([src], names, { scope: 'All branches', from: '2026-12-01', to: '2026-12-01', generatedAt: new Date() });
    expect(report.counts.notReconciling).toBe(1);
    expect(report.bills[0].gap).toBe(50);
  });

  it('totals and the GST-by-rate sheet are exact sums, and the file opens', async () => {
    const mk = (i: number, total: number, tip: number, sT: number, sC: number, rate = 5): BillSource => ({
      id: `cccccccc-0000-0000-0000-00000000000${i}`, branchId: i % 2 ? 'b1' : 'b2', customerName: `C${i}`, customerMobile: null, closedAt: new Date(Date.UTC(2026, 11, i + 1)), createdAt: new Date(), isEdited: false, paymentMode: 'CASH' as any,
      subtotal: total - tip, discountAmount: 0, tipAmount: tip, totalAmount: total, invoiceNumber: `K/26-27/0000${i}`, gstin: '29AAOCC1889N1ZO',
      gstServicesRate: rate, gstServicesTaxable: sT, gstServicesCgst: sC, gstServicesSgst: sC, gstServicesExempt: 0, gstProductsRate: 0, gstProductsTaxable: 0, gstProductsCgst: 0, gstProductsSgst: 0, services: [{ serviceName: 'Haircut', price: sT }], products: [],
    });
    // 3 × 0.1 style amounts that drift in floating point
    const bills = [mk(1, 105.1, 0, 100.1, 2.5), mk(2, 110.3, 5, 100.1, 2.5), mk(3, 210.3, 0, 200.2, 5.0, 12)];
    const rep = buildBillReport(bills, names, { scope: 'All branches', from: '2026-12-01', to: '2026-12-31', generatedAt: new Date() });
    expect(rep.totals.total).toBe(425.7);
    expect(rep.totals.taxable).toBe(400.4);
    expect(rep.totals.cgst).toBe(10);
    expect(rep.rates.map((r) => [r.rate, r.taxable, r.gst])).toEqual([[5, 200.2, 10], [12, 200.2, 10]]);
    const file = await renderBillReportXlsx(rep);
    expect(file.subarray(0, 2).toString()).toBe('PK');
  });
});

describe('month-by-month summary', () => {
  const s = (branchId: string, day: string, total: number, tip: number, cgst: number, mode: 'CASH' | 'GPAY', withService = true) => ({
    branchId, closedAt: new Date(`${day}T10:00:00+05:30`), createdAt: new Date(`${day}T09:00:00+05:30`), paymentMode: mode as any, tipAmount: tip, totalAmount: total,
    gstServicesCgst: cgst, gstServicesSgst: cgst, gstProductsCgst: 0, gstProductsSgst: 0, services: withService ? [{}] : [],
  });
  const data = {
    sessions: [s('b1', '2026-10-31', 105, 0, 2.5, 'CASH'), s('b1', '2026-11-01', 210.3, 10, 4.95, 'GPAY'), s('b2', '2026-11-15', 118, 0, 9, 'CASH', false), s('b1', '2026-12-02', 300, 50, 7.14, 'CASH')],
    expenses: [
      { branchId: 'b1', type: 'GENERAL_EXPENSE' as const, amount: 850.5, paymentMode: 'CASH' as any, createdAt: new Date('2026-11-05T12:00:00+05:30') },
      { branchId: 'b1', type: 'EMPLOYEE_ADVANCE' as const, amount: 1000, paymentMode: 'GPAY' as any, createdAt: new Date('2026-11-06T12:00:00+05:30') },
    ],
    payouts: [
      { branchId: 'b1', kind: 'COMMISSION' as const, amount: 120.25, paymentMode: 'CASH' as any, forDate: new Date('2026-11-20T00:00:00Z') },
      { branchId: 'b1', kind: 'TIP_WITHDRAWAL' as const, amount: 10, paymentMode: 'CASH' as any, forDate: new Date('2026-11-21T00:00:00Z') },
    ],
    salaries: [{ branchId: 'b1', amount: 15000, via: 'BANK_TRANSFER' as const, createdAt: new Date('2026-11-30T12:00:00+05:30') }],
  };

  it('lists every month in the range, with months in the right place', () => {
    expect(monthsBetween('2026-10', '2027-02')).toEqual(['2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
    const r = buildMonthly(data, names, { scope: 'All branches', fromMonth: '2026-10', toMonth: '2026-12', generatedAt: new Date(), perBranch: true });
    expect(r.months.map((m) => [m.label, m.bills])).toEqual([['Oct 2026', 1], ['Nov 2026', 2], ['Dec 2026', 1]]);
    // 31 Oct 10:00 IST is October; 1 Nov is November (IST dates, not UTC)
    expect(r.months[0].received).toBe(105);
  });

  it('November: sales, GST, tips, received and every kind of money out add up', () => {
    const r = buildMonthly(data, names, { scope: 'All branches', fromMonth: '2026-11', toMonth: '2026-11', generatedAt: new Date(), perBranch: true });
    const m = r.months[0];
    expect(m).toMatchObject({
      bills: 2, customers: 1,
      salesWithGst: 318.3, // (210.3 − 10) + 118
      cgst: 13.95, sgst: 13.95, gst: 27.9,
      salesBeforeGst: 290.4,
      tips: 10, received: 328.3, receivedCash: 118, receivedGpay: 210.3,
      expenses: 850.5, advances: 1000, commission: 120.25, tipsPaid: 10, salary: 15000,
      paidOut: 16980.75, paidOutCash: 980.75, paidOutOther: 16000,
      net: -16652.45,
    });
    expect(m.salesWithGst + m.tips).toBe(m.received);
    expect(m.expenses + m.advances + m.commission + m.tipsPaid + m.salary).toBe(m.paidOut);
    expect(m.paidOutCash + m.paidOutOther).toBe(m.paidOut);
    expect(r.byBranch.map((b) => [b.branch, b.bills])).toEqual([['CAVE BTM Layout', 1], ['CAVE Karkala', 1]].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    expect(r.total.received).toBe(m.received);
  });

  it('agrees with the dashboards (aggregateFinance) on sales, GST, tips, expenses and payouts', () => {
    const toFin = data.sessions.filter((x) => x.closedAt.toISOString().startsWith('2026-11')).map((x) => ({ ...x, id: 'x', stylistId: null, customerId: null, customerName: '', customerMobile: null, subtotal: x.totalAmount, discountAmount: 0, startedAt: null, isEdited: false, products: [], services: x.services.map(() => ({ serviceName: 'S', price: 1 })) }));
    const fin = aggregateFinance(toFin as any, data.expenses, data.payouts.map((p) => ({ ...p })));
    const m = buildMonthly(data, names, { scope: 'All branches', fromMonth: '2026-11', toMonth: '2026-11', generatedAt: new Date(), perBranch: false }).months[0];
    expect(m.salesWithGst).toBe(fin.revenue);
    expect(m.gst).toBe(fin.gstTotal);
    expect(m.tips).toBe(fin.tips);
    expect(m.expenses).toBe(fin.expenses);
    expect(m.advances).toBe(fin.advances);
    expect(m.commission).toBe(fin.commissionPaid);
    expect(m.tipsPaid).toBe(fin.tipWithdrawals);
    expect(m.receivedCash).toBe(fin.cashCollected);
    expect(m.receivedGpay).toBe(fin.gpayCollected);
  });

  it('builds a file, with a By branch sheet only for the whole business', async () => {
    const all = await renderMonthlyXlsx(buildMonthly(data, names, { scope: 'All branches', fromMonth: '2026-10', toMonth: '2026-12', generatedAt: new Date(), perBranch: true }));
    expect(all.subarray(0, 2).toString()).toBe('PK');
    const one = buildMonthly(data, names, { scope: 'CAVE Karkala', fromMonth: '2026-10', toMonth: '2026-12', generatedAt: new Date(), perBranch: false });
    expect(one.byBranch).toEqual([]);
  });
});
