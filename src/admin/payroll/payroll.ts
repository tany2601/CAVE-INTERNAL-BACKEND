import { computeCommission } from '../../common/commission.util.js';
import { formatMinutes } from '../reports/finance.js';

/**
 * Payroll for one month, worked in whole paise.
 *  · Commission = the staff member's own commission rule applied to what they sold that month without tips and
 *    without GST (products included), exactly as the commission screens work it out.
 *  · Commission due = commission earned minus every commission payout made for that month (handed over on the spot
 *    earlier in the month, or paid with the salary).
 *  · To pay without commission = salary − advances taken − salary already paid for the month.
 *  · To pay with commission = that + commission due.
 *  · Tips belong to the stylist and are handed over separately; they are shown, not added to the amount to pay.
 */

const paise = (v: unknown): number => Math.round(Number(v ?? 0) * 100);
const rupees = (p: number): number => p / 100;

export interface PayrollStaff {
  id: string;
  name: string;
  branchId: string | null;
  branch: string;
  role: string;
  photoUrl: string | null;
  /** This branch pays commission at month end, with the salary. */
  commissionAtMonthEnd: boolean;
  monthlySalary: unknown;
  commissionModel: unknown;
  flatCommissionPercentage?: unknown;
  commissionSlabs?: { minRevenue: unknown; commissionPercentage: unknown; slabOrder: number }[];
}

export interface PayrollInput {
  staff: PayrollStaff[];
  /** Completed bills of the month, by stylist. */
  sessions: { stylistId: string | null; startedAt?: Date | null; createdAt?: Date; closedAt?: Date | null; totalAmount: unknown; tipAmount: unknown; gstServicesCgst: unknown; gstServicesSgst: unknown; gstProductsCgst: unknown; gstProductsSgst: unknown }[];
  advances: { employeeId: string | null; amount: unknown }[];
  salaryPayments: { userId: string; amount: unknown }[];
  payouts: { userId: string; kind: 'COMMISSION' | 'TIP_WITHDRAWAL'; amount: unknown; paymentMode: 'CASH' | 'GPAY'; via: 'CASH' | 'GPAY' | 'BANK_TRANSFER' | null }[];
}

export interface PayrollRow {
  id: string;
  name: string;
  branchId: string | null;
  branch: string;
  role: string;
  photoUrl: string | null;
  commissionAtMonthEnd: boolean;
  customers: number;
  /** Minutes in the chair on completed bills, and the same as "2h 15m". */
  minutesWorked: number;
  time: string;
  /** Sales without tips and GST: the base for commission. */
  sales: number;
  salary: number;
  advances: number;
  salaryPaid: number;
  commissionEarned: number;
  commissionPaid: number;
  commissionDue: number;
  tipsEarned: number;
  tipsPaid: number;
  tipsBalance: number;
  toPayWithoutCommission: number;
  toPayWithCommission: number;
}

export function buildPayroll(input: PayrollInput): { rows: PayrollRow[]; totals: Omit<PayrollRow, 'id' | 'name' | 'branchId' | 'branch' | 'role' | 'photoUrl' | 'commissionAtMonthEnd'> } {
  const rows: PayrollRow[] = input.staff.map((u) => {
    const mine = input.sessions.filter((s) => s.stylistId === u.id);
    const sales = mine.reduce(
      (a, s) => a + paise(s.totalAmount) - paise(s.tipAmount) - paise(s.gstServicesCgst) - paise(s.gstServicesSgst) - paise(s.gstProductsCgst) - paise(s.gstProductsSgst),
      0,
    );
    const tipsEarned = mine.reduce((a, s) => a + paise(s.tipAmount), 0);
    const minutes = mine.reduce((a, s) => {
      const from = s.startedAt ?? s.createdAt;
      return from && s.closedAt ? a + Math.max(0, Math.round((+s.closedAt - +from) / 60_000)) : a;
    }, 0);
    const salary = paise(u.monthlySalary);
    const advances = input.advances.filter((t) => t.employeeId === u.id).reduce((a, t) => a + paise(t.amount), 0);
    const salaryPaid = input.salaryPayments.filter((p) => p.userId === u.id).reduce((a, p) => a + paise(p.amount), 0);
    // The month's total is both the amount and the month-to-date figure, so a target slab is the one the month reached.
    const earned = Math.round(computeCommission(u as never, sales / 100, sales / 100) * 100);
    const commissionPaid = input.payouts.filter((p) => p.userId === u.id && p.kind === 'COMMISSION').reduce((a, p) => a + paise(p.amount), 0);
    const tipsPaid = input.payouts.filter((p) => p.userId === u.id && p.kind === 'TIP_WITHDRAWAL').reduce((a, p) => a + paise(p.amount), 0);
    const due = Math.max(0, earned - commissionPaid);
    const without = salary - advances - salaryPaid;
    return {
      id: u.id,
      name: u.name,
      branchId: u.branchId,
      branch: u.branch,
      role: u.role,
      photoUrl: u.photoUrl,
      commissionAtMonthEnd: u.commissionAtMonthEnd,
      customers: mine.length,
      minutesWorked: minutes,
      time: formatMinutes(minutes),
      sales: rupees(sales),
      salary: rupees(salary),
      advances: rupees(advances),
      salaryPaid: rupees(salaryPaid),
      commissionEarned: rupees(earned),
      commissionPaid: rupees(commissionPaid),
      commissionDue: rupees(due),
      tipsEarned: rupees(tipsEarned),
      tipsPaid: rupees(tipsPaid),
      tipsBalance: rupees(Math.max(0, tipsEarned - tipsPaid)),
      toPayWithoutCommission: rupees(without),
      toPayWithCommission: rupees(without + due),
    };
  });
  const sum = (pick: (r: PayrollRow) => number) => rupees(rows.reduce((a, r) => a + Math.round(pick(r) * 100), 0));
  return {
    rows,
    totals: {
      customers: rows.reduce((a, r) => a + r.customers, 0),
      minutesWorked: rows.reduce((a, r) => a + r.minutesWorked, 0),
      time: formatMinutes(rows.reduce((a, r) => a + r.minutesWorked, 0)),
      sales: sum((r) => r.sales),
      salary: sum((r) => r.salary),
      advances: sum((r) => r.advances),
      salaryPaid: sum((r) => r.salaryPaid),
      commissionEarned: sum((r) => r.commissionEarned),
      commissionPaid: sum((r) => r.commissionPaid),
      commissionDue: sum((r) => r.commissionDue),
      tipsEarned: sum((r) => r.tipsEarned),
      tipsPaid: sum((r) => r.tipsPaid),
      tipsBalance: sum((r) => r.tipsBalance),
      toPayWithoutCommission: sum((r) => r.toPayWithoutCommission),
      toPayWithCommission: sum((r) => r.toPayWithCommission),
    },
  };
}
