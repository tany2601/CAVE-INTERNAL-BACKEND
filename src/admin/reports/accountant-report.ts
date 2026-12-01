import type { Workbook } from 'exceljs';
import { PaymentMode } from '@prisma/client';
import { dayKey, IST_OFFSET_MS } from '../../common/time.util.js';
import { groupLines, withQty } from '../../whatsapp/whatsapp.format.js';
import { Col, DATETIME, ExcelJS, INK, INR, table } from '../../whatsapp/report-xlsx.js';

/**
 * The two Excel files made for the accountant (CA). Every rupee figure is added up in whole paise, so nothing ever
 * drifts by a fraction, and every bill is checked against its own parts so a calculation problem shows up in the file
 * instead of staying hidden.
 */

/** Rupees (a number or a database Decimal) as whole paise. */
const paise = (v: unknown): number => Math.round(Number(v ?? 0) * 100);
const rupees = (p: number): number => p / 100;
const sumP = <T>(rows: T[], pick: (r: T) => number): number => rows.reduce((a, r) => a + pick(r), 0);

/** An IST wall-clock time stored as if it were UTC, so a spreadsheet shows the time people saw on the till. */
const istWallClock = (d: Date): Date => new Date(d.getTime() + IST_OFFSET_MS);
const billNo = (id: string) => id.replace(/-/g, '').slice(-6).toUpperCase();
const tenDigits = (p?: string | null) => {
  const d = String(p ?? '').replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
};

export const XLSX_CREATOR = 'CAVE Saloon';

// ───────────────────────────── Bill report ─────────────────────────────

export interface BillSource {
  id: string;
  branchId: string;
  customerName: string;
  customerMobile: string | null;
  closedAt: Date | null;
  createdAt: Date;
  paymentMode: PaymentMode | null;
  subtotal: unknown;
  discountAmount: unknown;
  tipAmount: unknown;
  totalAmount: unknown;
  isEdited: boolean;
  invoiceNumber: string | null;
  gstin: string | null;
  gstServicesRate: unknown;
  gstServicesTaxable: unknown;
  gstServicesCgst: unknown;
  gstServicesSgst: unknown;
  gstServicesExempt: unknown;
  gstProductsRate: unknown;
  gstProductsTaxable: unknown;
  gstProductsCgst: unknown;
  gstProductsSgst: unknown;
  services: { serviceName: string; price: unknown }[];
  products: { productName: string; price: unknown }[];
}

export interface BillRow {
  billNo: string;
  invoiceNo: string;
  closedAt: Date;
  branch: string;
  customer: string;
  phone: string;
  services: string;
  products: string;
  subtotal: number;
  discount: number;
  taxable: number;
  /** What was charged with no GST (services set to "No GST", or the whole bill when it was made before GST). */
  noGst: number;
  cgst: number;
  sgst: number;
  tip: number;
  total: number;
  gstin: string;
  mode: string;
  edited: boolean;
  /** Paise by which taxable + no-GST + CGST + SGST + tip differs from the total paid. Always 0 when the bill is right. */
  gap: number;
}

export interface RateRow {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  gst: number;
}

export interface BillReport {
  title: string;
  scope: string;
  from: string;
  to: string;
  generatedAt: Date;
  bills: BillRow[];
  rates: RateRow[];
  totals: Omit<BillRow, 'billNo' | 'invoiceNo' | 'closedAt' | 'branch' | 'customer' | 'phone' | 'services' | 'products' | 'gstin' | 'mode' | 'edited' | 'gap'>;
  counts: { bills: number; gstInvoices: number; beforeGst: number; edited: number; notReconciling: number };
}

/** One bill's figures, exactly as saved on the bill. Nothing is recalculated here except the check. */
export function billRow(s: BillSource, branchName: string): BillRow {
  const invoice = !!s.invoiceNumber;
  const total = paise(s.totalAmount);
  const tip = paise(s.tipAmount);
  const taxable = invoice ? paise(s.gstServicesTaxable) + paise(s.gstProductsTaxable) : 0;
  const cgst = invoice ? paise(s.gstServicesCgst) + paise(s.gstProductsCgst) : 0;
  const sgst = invoice ? paise(s.gstServicesSgst) + paise(s.gstProductsSgst) : 0;
  // A bill from before GST had no tax: all of it (without the tip) is "no GST" value.
  const noGst = invoice ? paise(s.gstServicesExempt) : total - tip;
  return {
    billNo: billNo(s.id),
    invoiceNo: s.invoiceNumber ?? '',
    closedAt: istWallClock(s.closedAt ?? s.createdAt),
    branch: branchName,
    customer: s.customerName,
    phone: tenDigits(s.customerMobile),
    services: groupLines(s.services.map((l) => ({ name: l.serviceName, price: Number(l.price ?? 0) })))
      .map((l) => withQty(l.name, l.qty))
      .join(', '),
    products: groupLines(s.products.map((p) => ({ name: p.productName, price: Number(p.price ?? 0) })))
      .map((p) => withQty(p.name, p.qty))
      .join(', '),
    subtotal: rupees(paise(s.subtotal)),
    discount: rupees(paise(s.discountAmount)),
    taxable: rupees(taxable),
    noGst: rupees(noGst),
    cgst: rupees(cgst),
    sgst: rupees(sgst),
    tip: rupees(tip),
    total: rupees(total),
    gstin: s.gstin ?? '',
    mode: s.paymentMode === PaymentMode.GPAY ? 'GPay' : 'Cash',
    edited: s.isEdited,
    gap: total - (taxable + noGst + cgst + sgst + tip),
  };
}

export function buildBillReport(
  sessions: BillSource[],
  names: Map<string, string>,
  info: { scope: string; from: string; to: string; generatedAt: Date },
): BillReport {
  const ordered = [...sessions].sort((a, b) => +(a.closedAt ?? a.createdAt) - +(b.closedAt ?? b.createdAt));
  const bills = ordered.map((s) => billRow(s, names.get(s.branchId) ?? ''));

  // The GST by rate, from the saved figures of each bill's services part and products part.
  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number }>();
  const add = (rate: unknown, taxable: unknown, cgst: unknown, sgst: unknown) => {
    const t = paise(taxable);
    const c = paise(cgst);
    const g = paise(sgst);
    if (t === 0 && c === 0 && g === 0) return;
    const r = Math.round(Number(rate ?? 0) * 100) / 100;
    const cur = byRate.get(r) ?? { taxable: 0, cgst: 0, sgst: 0 };
    byRate.set(r, { taxable: cur.taxable + t, cgst: cur.cgst + c, sgst: cur.sgst + g });
  };
  for (const s of ordered) {
    if (!s.invoiceNumber) continue;
    add(s.gstServicesRate, s.gstServicesTaxable, s.gstServicesCgst, s.gstServicesSgst);
    add(s.gstProductsRate, s.gstProductsTaxable, s.gstProductsCgst, s.gstProductsSgst);
  }
  const rates = [...byRate.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, v]) => ({ rate, taxable: rupees(v.taxable), cgst: rupees(v.cgst), sgst: rupees(v.sgst), gst: rupees(v.cgst + v.sgst) }));

  const total = (pick: (b: BillRow) => number) => rupees(sumP(bills, (b) => Math.round(pick(b) * 100)));
  return {
    title: "CAVE Men's Salon · Bill report",
    scope: info.scope,
    from: info.from,
    to: info.to,
    generatedAt: info.generatedAt,
    bills,
    rates,
    totals: {
      subtotal: total((b) => b.subtotal),
      discount: total((b) => b.discount),
      taxable: total((b) => b.taxable),
      noGst: total((b) => b.noGst),
      cgst: total((b) => b.cgst),
      sgst: total((b) => b.sgst),
      tip: total((b) => b.tip),
      total: total((b) => b.total),
    },
    counts: {
      bills: bills.length,
      gstInvoices: bills.filter((b) => b.invoiceNo).length,
      beforeGst: bills.filter((b) => !b.invoiceNo).length,
      edited: bills.filter((b) => b.edited).length,
      notReconciling: bills.filter((b) => b.gap !== 0).length,
    },
  };
}

const longDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function banner(ws: import('exceljs').Worksheet, text: string, to: string) {
  ws.mergeCells(`A1:${to}1`);
  const c = ws.getCell('A1');
  c.value = text;
  c.font = { bold: true, size: 18, color: { argb: 'FFFFFFFF' } };
  c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INK } };
  c.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 34;
}

function lines(ws: import('exceljs').Worksheet, startRow: number, rows: [string, string | number | Date, string?][]) {
  let r = startRow;
  for (const [label, value, fmt] of rows) {
    ws.getCell(`A${r}`).value = label;
    ws.getCell(`A${r}`).font = { color: { argb: 'FF5A5A66' } };
    const v = ws.getCell(`B${r}`);
    v.value = value;
    v.alignment = { horizontal: 'right' };
    if (fmt) v.numFmt = fmt;
    r += 1;
  }
  return r;
}

export async function renderBillReportXlsx(m: BillReport): Promise<Buffer> {
  const wb: Workbook = new ExcelJS.Workbook();
  wb.creator = XLSX_CREATOR;
  wb.created = m.generatedAt;

  // ── Summary ──
  const ws = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  ws.columns = [{ width: 44 }, { width: 22 }, { width: 4 }, { width: 60 }];
  banner(ws, m.title, 'D');
  ws.getCell('A3').value = 'Branch';
  ws.getCell('B3').value = m.scope;
  ws.getCell('A4').value = 'Period';
  ws.getCell('B4').value = m.from === m.to ? longDay(m.from) : `${longDay(m.from)} – ${longDay(m.to)}`;
  ws.getCell('A5').value = 'Prepared';
  ws.getCell('B5').value = istWallClock(m.generatedAt);
  ws.getCell('B5').numFmt = DATETIME;
  for (const a of ['B3', 'B4', 'B5']) ws.getCell(a).alignment = { horizontal: 'right' };
  const count = '#,##0';
  let r = lines(ws, 7, [
    ['Bills in this report', m.counts.bills, count],
    ['  GST tax invoices', m.counts.gstInvoices, count],
    ['  Bills without a GST invoice', m.counts.beforeGst, count],
    ['  Edited bills', m.counts.edited, count],
  ]);
  r += 1;
  ws.getCell(`A${r}`).value = 'TOTALS';
  ws.getCell(`A${r}`).font = { bold: true };
  r += 1;
  r = lines(ws, r, [
    ['Subtotal', m.totals.subtotal, INR],
    ['Discount', m.totals.discount, INR],
    ['Taxable value', m.totals.taxable, INR],
    ['No-GST value', m.totals.noGst, INR],
    ['CGST', m.totals.cgst, INR],
    ['SGST', m.totals.sgst, INR],
    ['Total GST (CGST + SGST)', rupees(Math.round(m.totals.cgst * 100) + Math.round(m.totals.sgst * 100)), INR],
    ['Tips', m.totals.tip, INR],
    ['Total paid', m.totals.total, INR],
  ]);
  r += 1;
  const check = m.counts.notReconciling === 0;
  ws.getCell(`A${r}`).value = 'Reconciliation';
  const flag = ws.getCell(`B${r}`);
  flag.value = check ? 'All bills reconcile' : `${m.counts.notReconciling} bill(s) do not reconcile`;
  flag.font = { bold: true, color: { argb: check ? 'FF1F7A4D' : 'FFC62828' } };
  flag.alignment = { horizontal: 'right' };

  // ── Bills ──
  const cols: Col[] = [
    { header: 'Bill no.', key: 'billNo', width: 10 },
    { header: 'Invoice no.', key: 'invoiceNo', width: 18 },
    { header: 'Closed at', key: 'closedAt', width: 22, fmt: DATETIME, align: 'left' },
    { header: 'Branch', key: 'branch', width: 20 },
    { header: 'Customer', key: 'customer', width: 24 },
    { header: 'Phone', key: 'phone', width: 14 },
    { header: 'Services', key: 'services', width: 46 },
    { header: 'Products', key: 'products', width: 28 },
    { header: 'Subtotal', key: 'subtotal', width: 13, fmt: INR, align: 'right' },
    { header: 'Discount', key: 'discount', width: 12, fmt: INR, align: 'right' },
    { header: 'Taxable value', key: 'taxable', width: 14, fmt: INR, align: 'right' },
    { header: 'No-GST value', key: 'noGst', width: 14, fmt: INR, align: 'right' },
    { header: 'CGST', key: 'cgst', width: 11, fmt: INR, align: 'right' },
    { header: 'SGST', key: 'sgst', width: 11, fmt: INR, align: 'right' },
    { header: 'Tips', key: 'tip', width: 11, fmt: INR, align: 'right' },
    { header: 'Total paid', key: 'total', width: 14, fmt: INR, align: 'right' },
    { header: 'GSTIN', key: 'gstin', width: 18 },
    { header: 'Paid by', key: 'mode', width: 9 },
    { header: 'Edited', key: 'edited', width: 8 },
    { header: 'Check', key: 'check', width: 12 },
  ];
  table(
    wb,
    'Bills',
    cols,
    m.bills.map((b) => ({ ...b, edited: b.edited ? 'Yes' : '', check: b.gap === 0 ? 'OK' : `Off by ₹${(b.gap / 100).toFixed(2)}` })),
    { totals: m.totals, empty: 'No bills in this period.' },
  ).eachRow((row) => (row.alignment = { vertical: 'top', wrapText: true }));

  // ── GST by rate ──
  table(
    wb,
    'GST by rate',
    [
      { header: 'GST rate', key: 'rate', width: 12, fmt: '0.##"%"', align: 'right' },
      { header: 'Taxable value', key: 'taxable', width: 16, fmt: INR, align: 'right' },
      { header: 'CGST', key: 'cgst', width: 14, fmt: INR, align: 'right' },
      { header: 'SGST', key: 'sgst', width: 14, fmt: INR, align: 'right' },
      { header: 'Total GST', key: 'gst', width: 14, fmt: INR, align: 'right' },
    ],
    m.rates.map((x) => ({ ...x })),
    {
      totals: {
        taxable: rupees(sumP(m.rates, (x) => Math.round(x.taxable * 100))),
        cgst: rupees(sumP(m.rates, (x) => Math.round(x.cgst * 100))),
        sgst: rupees(sumP(m.rates, (x) => Math.round(x.sgst * 100))),
        gst: rupees(sumP(m.rates, (x) => Math.round(x.gst * 100))),
      },
      empty: 'No GST invoices in this period.',
    },
  );

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const billReportFileName = (scope: string, from: string, to: string) =>
  `CAVE-bill-report-${scope.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'all'}-${from === to ? from : `${from}-to-${to}`}.xlsx`;

// ───────────────────────────── Month by month ─────────────────────────────

export interface MonthSession {
  branchId: string;
  closedAt: Date | null;
  createdAt: Date;
  paymentMode: PaymentMode | null;
  tipAmount: unknown;
  totalAmount: unknown;
  gstServicesCgst: unknown;
  gstServicesSgst: unknown;
  gstProductsCgst: unknown;
  gstProductsSgst: unknown;
  /** Only whether there is at least one service (a customer served) matters. */
  services: unknown[];
}
export interface MonthExpense {
  branchId: string;
  type: 'GENERAL_EXPENSE' | 'EMPLOYEE_ADVANCE';
  amount: unknown;
  paymentMode: PaymentMode;
  createdAt: Date;
}
export interface MonthPayout {
  branchId: string;
  kind: 'COMMISSION' | 'TIP_WITHDRAWAL';
  amount: unknown;
  paymentMode: PaymentMode;
  forDate: Date;
}
export interface MonthSalary {
  branchId: string | null;
  amount: unknown;
  via: 'CASH' | 'GPAY' | 'BANK_TRANSFER';
  createdAt: Date;
}

export interface MonthRow {
  month: string; // YYYY-MM
  label: string; // "Dec 2026"
  branch: string;
  bills: number;
  customers: number;
  salesBeforeGst: number;
  cgst: number;
  sgst: number;
  gst: number;
  salesWithGst: number;
  tips: number;
  received: number;
  receivedCash: number;
  receivedGpay: number;
  expenses: number;
  advances: number;
  commission: number;
  tipsPaid: number;
  salary: number;
  paidOut: number;
  paidOutCash: number;
  paidOutOther: number;
  net: number;
}

export interface MonthlyReport {
  title: string;
  scope: string;
  fromMonth: string;
  toMonth: string;
  generatedAt: Date;
  months: MonthRow[];
  /** One row per month and branch, only when the whole business was asked for. */
  byBranch: MonthRow[];
  total: Omit<MonthRow, 'month' | 'label' | 'branch'>;
}

/** Every month from `from` to `to` (YYYY-MM), inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

const monthLabel = (key: string) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

type Acc = Omit<MonthRow, 'month' | 'label' | 'branch'>;
const blank = (): Acc => ({
  bills: 0, customers: 0, salesBeforeGst: 0, cgst: 0, sgst: 0, gst: 0, salesWithGst: 0, tips: 0, received: 0, receivedCash: 0, receivedGpay: 0,
  expenses: 0, advances: 0, commission: 0, tipsPaid: 0, salary: 0, paidOut: 0, paidOutCash: 0, paidOutOther: 0, net: 0,
});

/**
 * Month by month, in whole paise (the accumulators below hold paise; they are turned into rupees at the end).
 *  · Sales with GST = what customers paid for services and products (total − tip), GST included.
 *  · Sales before GST = that, minus the CGST and SGST in it.
 *  · Received = everything customers paid, tips included. Paid out = expenses, advances, commission, tips given to
 *    staff and salary. Net = received − paid out. Same definitions as the dashboards, with salary shown as well.
 */
export function buildMonthly(
  data: { sessions: MonthSession[]; expenses: MonthExpense[]; payouts: MonthPayout[]; salaries: MonthSalary[] },
  names: Map<string, string>,
  info: { scope: string; fromMonth: string; toMonth: string; generatedAt: Date; perBranch: boolean },
): MonthlyReport {
  const months = monthsBetween(info.fromMonth, info.toMonth);
  const inRange = new Set(months);
  const cells = new Map<string, Acc>(); // key: month|branchId
  const get = (month: string, branchId: string) => {
    const k = `${month}|${branchId}`;
    let a = cells.get(k);
    if (!a) cells.set(k, (a = blank()));
    return a;
  };

  for (const s of data.sessions) {
    const month = dayKey(s.closedAt ?? s.createdAt).slice(0, 7);
    if (!inRange.has(month)) continue;
    const a = get(month, s.branchId);
    const total = paise(s.totalAmount);
    const tip = paise(s.tipAmount);
    const cgst = paise(s.gstServicesCgst) + paise(s.gstProductsCgst);
    const sgst = paise(s.gstServicesSgst) + paise(s.gstProductsSgst);
    a.bills += 1;
    if (s.services.length > 0) a.customers += 1;
    a.salesWithGst += total - tip;
    a.cgst += cgst;
    a.sgst += sgst;
    a.tips += tip;
    a.received += total;
    if (s.paymentMode === PaymentMode.GPAY) a.receivedGpay += total;
    else a.receivedCash += total;
  }
  const out = (a: Acc, amount: number, cash: boolean) => {
    a.paidOut += amount;
    if (cash) a.paidOutCash += amount;
    else a.paidOutOther += amount;
  };
  for (const t of data.expenses) {
    const month = dayKey(t.createdAt).slice(0, 7);
    if (!inRange.has(month)) continue;
    const a = get(month, t.branchId);
    const amount = paise(t.amount);
    if (t.type === 'EMPLOYEE_ADVANCE') a.advances += amount;
    else a.expenses += amount;
    out(a, amount, t.paymentMode !== PaymentMode.GPAY);
  }
  for (const p of data.payouts) {
    const month = p.forDate.toISOString().slice(0, 7);
    if (!inRange.has(month)) continue;
    const a = get(month, p.branchId);
    const amount = paise(p.amount);
    if (p.kind === 'TIP_WITHDRAWAL') a.tipsPaid += amount;
    else a.commission += amount;
    out(a, amount, p.paymentMode !== PaymentMode.GPAY);
  }
  for (const p of data.salaries) {
    const month = dayKey(p.createdAt).slice(0, 7);
    if (!inRange.has(month)) continue;
    const a = get(month, p.branchId ?? 'none');
    const amount = paise(p.amount);
    a.salary += amount;
    out(a, amount, p.via === 'CASH');
  }

  const finish = (a: Acc): Acc => {
    const gst = a.cgst + a.sgst;
    const f: Acc = { ...a, gst, salesBeforeGst: a.salesWithGst - gst, net: a.received - a.paidOut };
    return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, k === 'bills' || k === 'customers' ? v : rupees(v as number)])) as unknown as Acc;
  };
  const merge = (list: Acc[]): Acc => {
    const t = blank();
    for (const a of list) for (const k of Object.keys(t) as (keyof Acc)[]) t[k] += a[k];
    return t;
  };

  const rows: MonthRow[] = months.map((month) => ({
    month,
    label: monthLabel(month),
    branch: info.scope,
    ...finish(merge([...cells.entries()].filter(([k]) => k.startsWith(`${month}|`)).map(([, v]) => v))),
  }));
  const byBranch: MonthRow[] = [];
  if (info.perBranch) {
    const ids = new Set<string>();
    for (const k of cells.keys()) ids.add(k.split('|')[1]);
    const ordered = [...ids].sort((a, b) => (names.get(a) ?? 'zz').localeCompare(names.get(b) ?? 'zz'));
    for (const month of months) {
      for (const id of ordered) {
        const a = cells.get(`${month}|${id}`);
        if (!a) continue;
        byBranch.push({ month, label: monthLabel(month), branch: id === 'none' ? 'No branch' : (names.get(id) ?? ''), ...finish(a) });
      }
    }
  }
  return {
    title: "CAVE Men's Salon · Month-by-month summary",
    scope: info.scope,
    fromMonth: info.fromMonth,
    toMonth: info.toMonth,
    generatedAt: info.generatedAt,
    months: rows,
    byBranch,
    total: finish(merge([...cells.values()])),
  };
}

export async function renderMonthlyXlsx(m: MonthlyReport): Promise<Buffer> {
  const wb: Workbook = new ExcelJS.Workbook();
  wb.creator = XLSX_CREATOR;
  wb.created = m.generatedAt;

  const num = (header: string, key: string, width = 14): Col => ({ header, key, width, fmt: INR, align: 'right' });
  const cols = (withBranch: boolean): Col[] => [
    { header: 'Month', key: 'label', width: 12 },
    ...(withBranch ? [{ header: 'Branch', key: 'branch', width: 22 }] : []),
    { header: 'Bills', key: 'bills', width: 8, fmt: '#,##0', align: 'right' as const },
    { header: 'Customers served', key: 'customers', width: 11, fmt: '#,##0', align: 'right' as const },
    num('Sales before GST', 'salesBeforeGst', 16),
    num('CGST', 'cgst', 12),
    num('SGST', 'sgst', 12),
    num('Total GST', 'gst', 12),
    num('Sales incl. GST', 'salesWithGst', 16),
    num('Tips', 'tips', 12),
    num('Total received', 'received', 16),
    num('Received in cash', 'receivedCash', 16),
    num('Received by GPay', 'receivedGpay', 16),
    num('Expenses', 'expenses', 13),
    num('Employee advances', 'advances', 13),
    num('Commission paid', 'commission', 14),
    num('Tips paid to staff', 'tipsPaid', 14),
    num('Salary paid', 'salary', 13),
    num('Total paid out', 'paidOut', 15),
    num('Paid out in cash', 'paidOutCash', 15),
    num('Paid out by GPay / bank', 'paidOutOther', 15),
    num('Net (received − paid out)', 'net', 17),
  ];
  const t = m.total;
  const totals = { bills: t.bills, customers: t.customers, salesBeforeGst: t.salesBeforeGst, cgst: t.cgst, sgst: t.sgst, gst: t.gst, salesWithGst: t.salesWithGst, tips: t.tips, received: t.received, receivedCash: t.receivedCash, receivedGpay: t.receivedGpay, expenses: t.expenses, advances: t.advances, commission: t.commission, tipsPaid: t.tipsPaid, salary: t.salary, paidOut: t.paidOut, paidOutCash: t.paidOutCash, paidOutOther: t.paidOutOther, net: t.net };

  const ws = table(wb, 'Month by month', cols(false), m.months.map((x) => ({ ...x })), { totals });
  ws.getRow(1).height = 40;
  ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
  if (m.byBranch.length > 0) {
    const wsb = table(wb, 'By branch', cols(true), m.byBranch.map((x) => ({ ...x })), {});
    wsb.getRow(1).height = 40;
    wsb.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }];
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const monthlyFileName = (scope: string, from: string, to: string) =>
  `CAVE-monthly-summary-${scope.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'all'}-${from}-to-${to}.xlsx`;
