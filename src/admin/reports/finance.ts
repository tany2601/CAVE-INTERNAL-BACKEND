import { PaymentMode } from '@prisma/client';
import { round2 } from '../../common/commission.util.js';

export interface FinSession {
  id: string;
  branchId: string;
  stylistId: string | null;
  customerId: string | null;
  customerName: string;
  customerMobile: string | null;
  paymentMode: PaymentMode | null;
  subtotal: unknown;
  discountAmount: unknown;
  /** The discount on products alone, when the bill recorded it (otherwise the discount is shared in proportion). */
  productDiscountAmount?: unknown;
  serviceDiscountAmount?: unknown;
  tipAmount: unknown;
  totalAmount: unknown;
  startedAt: Date | null;
  createdAt: Date;
  closedAt: Date | null;
  isEdited: boolean;
  /** GST on a tax invoice (all zero / absent on bills from before GST). */
  gstServicesTaxable?: unknown;
  gstServicesCgst?: unknown;
  gstServicesSgst?: unknown;
  gstServicesExempt?: unknown;
  gstProductsTaxable?: unknown;
  gstProductsCgst?: unknown;
  gstProductsSgst?: unknown;
  services: { serviceName: string; price: unknown }[];
  products: { price: unknown; paymentMode: PaymentMode }[];
}

export interface FinTransaction {
  branchId: string;
  type: 'GENERAL_EXPENSE' | 'EMPLOYEE_ADVANCE';
  amount: unknown;
  paymentMode: PaymentMode;
  createdAt: Date;
}

export interface FinPayout {
  branchId: string;
  kind: 'COMMISSION' | 'TIP_WITHDRAWAL';
  amount: unknown;
  paymentMode: PaymentMode;
  forDate: Date;
}

export const SESSION_FIN_SELECT = {
  id: true,
  branchId: true,
  stylistId: true,
  customerId: true,
  customerName: true,
  customerMobile: true,
  paymentMode: true,
  subtotal: true,
  discountAmount: true,
  serviceDiscountAmount: true,
  productDiscountAmount: true,
  tipAmount: true,
  totalAmount: true,
  startedAt: true,
  createdAt: true,
  closedAt: true,
  isEdited: true,
  gstServicesTaxable: true,
  gstServicesCgst: true,
  gstServicesSgst: true,
  gstServicesExempt: true,
  gstProductsTaxable: true,
  gstProductsCgst: true,
  gstProductsSgst: true,
  services: { select: { serviceName: true, price: true } },
  products: { select: { price: true, paymentMode: true } },
} as const;

const n = (v: unknown) => Number(v ?? 0);

/** The GST (CGST + SGST) inside a bill's total; 0 for bills from before GST. */
export const gstTaxOf = (s: {
  gstServicesCgst?: unknown;
  gstServicesSgst?: unknown;
  gstProductsCgst?: unknown;
  gstProductsSgst?: unknown;
}): number =>
  Math.round((n(s.gstServicesCgst) + n(s.gstServicesSgst) + n(s.gstProductsCgst) + n(s.gstProductsSgst)) * 100) / 100;

/**
 * What a bill earned the salon from its customer: the total without the tip and without the GST, which belongs to
 * the government. Staff revenue, targets and commission are worked from this.
 */
export const netSales = (s: FinSession): number => Math.round((n(s.totalAmount) - n(s.tipAmount) - gstTaxOf(s)) * 100) / 100;

export interface Finance {
  /** Customers served: completed bills that include at least one service. */
  customers: number;
  /** Walk-in bills with products only (no services) and the revenue they brought in. */
  productOnlySales: number;
  productOnlyRevenue: number;
  /** Everything customers paid except tips (services + products, after discount). */
  revenue: number;
  serviceRevenue: number;
  productSalesCash: number;
  productSalesGpay: number;
  productSales: number;
  tips: number;
  /** GST on tax invoices in the period. Revenue above includes the GST that customers paid. */
  gstTaxable: number;
  gstCgst: number;
  gstSgst: number;
  gstTotal: number;
  /** Services charged with no GST (not in the taxable value above). */
  gstExempt: number;
  cashCollected: number;
  gpayCollected: number;
  expensesCash: number;
  expensesGpay: number;
  expenses: number;
  advances: number;
  commissionPaid: number;
  tipWithdrawals: number;
  /** revenue + tips − expenses − advances − commission paid − tip withdrawals */
  netInHand: number;
  /** Revenue minus expenses and advances (tips and staff payouts left out). */
  revenueAfterExpenses: number;
  /**
   * Where the net in hand is: cash collected minus cash that went out (expenses, advances, commission and tips paid in
   * cash), and the same for GPay. The two always add up to netInHand.
   */
  cashInHand: number;
  gpayInHand: number;
}

export const emptyFinance = (): Finance => ({
  customers: 0,
  productOnlySales: 0,
  productOnlyRevenue: 0,
  revenue: 0,
  serviceRevenue: 0,
  productSalesCash: 0,
  productSalesGpay: 0,
  productSales: 0,
  tips: 0,
  gstTaxable: 0,
  gstCgst: 0,
  gstSgst: 0,
  gstTotal: 0,
  gstExempt: 0,
  cashCollected: 0,
  gpayCollected: 0,
  expensesCash: 0,
  expensesGpay: 0,
  expenses: 0,
  advances: 0,
  commissionPaid: 0,
  tipWithdrawals: 0,
  netInHand: 0,
  revenueAfterExpenses: 0,
  cashInHand: 0,
  gpayInHand: 0,
});

export function aggregateFinance(
  sessions: FinSession[],
  transactions: FinTransaction[],
  payouts: FinPayout[],
): Finance {
  const f = emptyFinance();
  for (const s of sessions) {
    const subtotal = n(s.subtotal);
    const products = s.products.reduce((a, p) => a + n(p.price), 0);
    const revenue = n(s.totalAmount) - n(s.tipAmount);
    // When the bill recorded the discount on the products and on the services separately, use that. Older bills
    // only have one whole-bill discount, which is shared between services and products in proportion to their
    // value, so neither line can go negative (e.g. a discounted products-only sale has no "service revenue").
    const recorded = n(s.serviceDiscountAmount) + n(s.productDiscountAmount);
    const exact = recorded > 0 && Math.abs(recorded - n(s.discountAmount)) < 0.005;
    const keep = subtotal > 0 ? 1 - Math.min(1, n(s.discountAmount) / subtotal) : 1;
    const productKeep = exact ? (products > 0 ? 1 - Math.min(1, n(s.productDiscountAmount) / products) : 1) : keep;
    if (s.services.length > 0) f.customers += 1;
    else {
      f.productOnlySales += 1;
      f.productOnlyRevenue += revenue;
    }
    f.revenue += revenue;
    f.serviceRevenue += exact ? subtotal - products - n(s.serviceDiscountAmount) : (subtotal - products) * keep;
    f.tips += n(s.tipAmount);
    f.gstTaxable += n(s.gstServicesTaxable) + n(s.gstProductsTaxable);
    f.gstCgst += n(s.gstServicesCgst) + n(s.gstProductsCgst);
    f.gstSgst += n(s.gstServicesSgst) + n(s.gstProductsSgst);
    f.gstExempt += n(s.gstServicesExempt);
    for (const p of s.products) {
      if (p.paymentMode === PaymentMode.GPAY) f.productSalesGpay += n(p.price) * productKeep;
      else f.productSalesCash += n(p.price) * productKeep;
    }
    if (s.paymentMode === PaymentMode.GPAY) f.gpayCollected += n(s.totalAmount);
    else f.cashCollected += n(s.totalAmount);
  }
  f.productSalesCash = round2(f.productSalesCash);
  f.productSalesGpay = round2(f.productSalesGpay);
  f.productSales = round2(f.productSalesCash + f.productSalesGpay);
  // Service revenue is whatever is left of revenue after products, so the two always add up to the paisa.
  f.serviceRevenue = Math.max(0, round2(round2(f.revenue) - f.productSales));
  let outCash = 0; // everything handed out in cash: expenses, advances, commission, tips
  let outGpay = 0;
  const out = (mode: PaymentMode, amount: number) => {
    if (mode === PaymentMode.GPAY) outGpay += amount;
    else outCash += amount;
  };
  for (const t of transactions) {
    if (t.type === 'EMPLOYEE_ADVANCE') f.advances += n(t.amount);
    else if (t.paymentMode === PaymentMode.GPAY) f.expensesGpay += n(t.amount);
    else f.expensesCash += n(t.amount);
    out(t.paymentMode, n(t.amount));
  }
  f.gstTotal = round2(f.gstCgst) + round2(f.gstSgst);
  f.expenses = f.expensesCash + f.expensesGpay;
  for (const p of payouts) {
    if (p.kind === 'TIP_WITHDRAWAL') f.tipWithdrawals += n(p.amount);
    else f.commissionPaid += n(p.amount);
    out(p.paymentMode, n(p.amount));
  }
  f.netInHand =
    f.revenue + f.tips - f.expenses - f.advances - f.commissionPaid - f.tipWithdrawals;
  f.revenueAfterExpenses = f.revenue - f.expenses - f.advances;
  f.cashInHand = f.cashCollected - outCash;
  f.gpayInHand = f.gpayCollected - outGpay;
  for (const k of Object.keys(f) as (keyof Finance)[]) f[k] = round2(f[k]);
  return f;
}

export const formatMinutes = (mins: number): string => {
  if (mins <= 0) return '—';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
};
