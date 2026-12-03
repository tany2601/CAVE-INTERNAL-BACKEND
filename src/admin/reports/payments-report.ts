import type { Workbook } from 'exceljs';
import { IST_OFFSET_MS } from '../../common/time.util.js';
import { Col, DATE, DATETIME, ExcelJS, INK, INR, table } from '../../whatsapp/report-xlsx.js';
import { XLSX_CREATOR } from './accountant-report.js';

/**
 * The expenses, commission and tips workbook for the accountant: every expense with how it was paid and its bill
 * picture, every commission payout (who, how much, how it was paid, on the spot or with the salary) and every tip
 * handed over. Money is added up in whole paise.
 */

const paise = (v: unknown): number => Math.round(Number(v ?? 0) * 100);
const rupees = (p: number): number => p / 100;
const istWallClock = (d: Date): Date => new Date(d.getTime() + IST_OFFSET_MS);

export type Medium = 'Cash' | 'GPay' | 'Bank transfer';
const mediumOf = (via: string | null | undefined, mode: string | null | undefined): Medium =>
  via === 'BANK_TRANSFER' ? 'Bank transfer' : (via ?? mode) === 'CASH' ? 'Cash' : 'GPay';

export interface ExpenseSource {
  id: string;
  branchId: string;
  type: 'GENERAL_EXPENSE' | 'EMPLOYEE_ADVANCE';
  description: string;
  amount: unknown;
  paymentMode: 'CASH' | 'GPAY';
  receiptUrl: string | null;
  createdAt: Date;
  employee: { name: string } | null;
  createdBy: { name: string } | null;
}
export interface PayoutSource {
  branchId: string;
  userId: string;
  kind: 'COMMISSION' | 'TIP_WITHDRAWAL';
  amount: unknown;
  paymentMode: 'CASH' | 'GPAY';
  via: 'CASH' | 'GPAY' | 'BANK_TRANSFER' | null;
  forDate: Date;
  note: string | null;
  user: { name: string };
}
export interface TipSource {
  stylistId: string | null;
  tipAmount: unknown;
}

export interface PaymentsReport {
  scope: string;
  from: string;
  to: string;
  generatedAt: Date;
  expenses: {
    id: string;
    at: Date;
    branch: string;
    type: string;
    description: string;
    employee: string;
    amount: number;
    medium: Medium;
    addedBy: string;
    receiptUrl: string;
  }[];
  commission: { date: Date; branch: string; staff: string; amount: number; medium: Medium; how: string; note: string }[];
  tips: { date: Date; branch: string; staff: string; amount: number; medium: Medium }[];
  staff: {
    name: string;
    branch: string;
    commissionCash: number;
    commissionGpay: number;
    commissionBank: number;
    commissionTotal: number;
    tipsEarned: number;
    tipsCash: number;
    tipsGpay: number;
    tipsPaid: number;
    tipsBalance: number;
  }[];
  totals: {
    expensesCash: number;
    expensesGpay: number;
    expenses: number;
    advancesCash: number;
    advancesGpay: number;
    advances: number;
    commissionCash: number;
    commissionGpay: number;
    commissionBank: number;
    commission: number;
    tipsCash: number;
    tipsGpay: number;
    tips: number;
  };
}

export function buildPayments(
  data: { expenses: ExpenseSource[]; payouts: PayoutSource[]; tipSessions: TipSource[]; staff: { id: string; name: string; branch: string }[] },
  names: Map<string, string>,
  info: { scope: string; from: string; to: string; generatedAt: Date },
): PaymentsReport {
  const expenses = [...data.expenses]
    .sort((a, b) => +a.createdAt - +b.createdAt)
    .map((t) => ({
      id: t.id,
      at: istWallClock(t.createdAt),
      branch: names.get(t.branchId) ?? '',
      type: t.type === 'EMPLOYEE_ADVANCE' ? 'Advance' : 'Expense',
      description: t.description,
      employee: t.employee?.name ?? '',
      amount: rupees(paise(t.amount)),
      medium: mediumOf(null, t.paymentMode),
      addedBy: t.createdBy?.name ?? '',
      receiptUrl: t.receiptUrl ?? '',
    }));

  const sortedPayouts = [...data.payouts].sort((a, b) => +a.forDate - +b.forDate);
  const commission = sortedPayouts
    .filter((p) => p.kind === 'COMMISSION')
    .map((p) => ({
      date: p.forDate,
      branch: names.get(p.branchId) ?? '',
      staff: p.user.name,
      amount: rupees(paise(p.amount)),
      medium: mediumOf(p.via, p.paymentMode),
      how: p.via ? 'With salary' : 'On the spot',
      note: p.note ?? '',
    }));
  const tips = sortedPayouts
    .filter((p) => p.kind === 'TIP_WITHDRAWAL')
    .map((p) => ({ date: p.forDate, branch: names.get(p.branchId) ?? '', staff: p.user.name, amount: rupees(paise(p.amount)), medium: mediumOf(p.via, p.paymentMode) }));

  // Per person: commission paid by medium, tips earned in the period and tips handed over.
  const earned = new Map<string, number>();
  for (const s of data.tipSessions) if (s.stylistId) earned.set(s.stylistId, (earned.get(s.stylistId) ?? 0) + paise(s.tipAmount));
  const people = new Map<string, { name: string; branch: string }>();
  for (const u of data.staff) people.set(u.id, { name: u.name, branch: u.branch });
  for (const p of data.payouts) if (!people.has(p.userId)) people.set(p.userId, { name: p.user.name, branch: names.get(p.branchId) ?? '' });
  const staff = [...people.entries()]
    .map(([id, who]) => {
      const mine = data.payouts.filter((p) => p.userId === id);
      const sum = (kind: string, m: Medium) => mine.filter((p) => p.kind === kind && mediumOf(p.via, p.paymentMode) === m).reduce((a, p) => a + paise(p.amount), 0);
      const cC = sum('COMMISSION', 'Cash');
      const cG = sum('COMMISSION', 'GPay');
      const cB = sum('COMMISSION', 'Bank transfer');
      const tC = sum('TIP_WITHDRAWAL', 'Cash');
      const tG = sum('TIP_WITHDRAWAL', 'GPay') + sum('TIP_WITHDRAWAL', 'Bank transfer');
      const tipsEarned = earned.get(id) ?? 0;
      return {
        name: who.name,
        branch: who.branch,
        commissionCash: rupees(cC),
        commissionGpay: rupees(cG),
        commissionBank: rupees(cB),
        commissionTotal: rupees(cC + cG + cB),
        tipsEarned: rupees(tipsEarned),
        tipsCash: rupees(tC),
        tipsGpay: rupees(tG),
        tipsPaid: rupees(tC + tG),
        tipsBalance: rupees(Math.max(0, tipsEarned - tC - tG)),
      };
    })
    .filter((r) => r.commissionTotal > 0 || r.tipsEarned > 0 || r.tipsPaid > 0)
    .sort((a, b) => a.branch.localeCompare(b.branch) || a.name.localeCompare(b.name));

  const exp = (type: string, m: Medium) => data.expenses.filter((t) => (type === 'ADV') === (t.type === 'EMPLOYEE_ADVANCE') && mediumOf(null, t.paymentMode) === m).reduce((a, t) => a + paise(t.amount), 0);
  const com = (m: Medium) => commission.filter((c) => c.medium === m).reduce((a, c) => a + Math.round(c.amount * 100), 0);
  const tip = (m: Medium) => tips.filter((c) => c.medium === m).reduce((a, c) => a + Math.round(c.amount * 100), 0);
  return {
    scope: info.scope,
    from: info.from,
    to: info.to,
    generatedAt: info.generatedAt,
    expenses,
    commission,
    tips,
    staff,
    totals: {
      expensesCash: rupees(exp('EXP', 'Cash')),
      expensesGpay: rupees(exp('EXP', 'GPay')),
      expenses: rupees(exp('EXP', 'Cash') + exp('EXP', 'GPay')),
      advancesCash: rupees(exp('ADV', 'Cash')),
      advancesGpay: rupees(exp('ADV', 'GPay')),
      advances: rupees(exp('ADV', 'Cash') + exp('ADV', 'GPay')),
      commissionCash: rupees(com('Cash')),
      commissionGpay: rupees(com('GPay')),
      commissionBank: rupees(com('Bank transfer')),
      commission: rupees(com('Cash') + com('GPay') + com('Bank transfer')),
      tipsCash: rupees(tip('Cash')),
      tipsGpay: rupees(tip('GPay') + tip('Bank transfer')),
      tips: rupees(tip('Cash') + tip('GPay') + tip('Bank transfer')),
    },
  };
}

/** A bill picture ready to put in the sheet. */
export interface ReceiptImage {
  buffer: Buffer;
  extension: 'jpeg' | 'png';
  width: number;
  height: number;
}

/** Pixel size of a JPEG or PNG, read from its header; null for anything else (the picture is then only linked). */
export function imageInfo(buf: Buffer): { extension: 'jpeg' | 'png'; width: number; height: number } | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { extension: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { extension: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

const BOX = 120; // longest side of a bill picture in the sheet, in pixels

function banner(ws: import('exceljs').Worksheet, text: string, to: string) {
  ws.mergeCells(`A1:${to}1`);
  const c = ws.getCell('A1');
  c.value = text;
  c.font = { bold: true, size: 18, color: { argb: 'FFFFFFFF' } };
  c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INK } };
  c.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 34;
}

const longDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export async function renderPaymentsXlsx(m: PaymentsReport, images: Map<string, ReceiptImage>): Promise<Buffer> {
  const wb: Workbook = new ExcelJS.Workbook();
  wb.creator = XLSX_CREATOR;
  wb.created = m.generatedAt;

  // ── Summary ──
  const ws = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  ws.columns = [{ width: 34 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }];
  banner(ws, "CAVE Men's Salon · Expenses, commission and tips", 'E');
  ws.getCell('A3').value = 'Branch';
  ws.getCell('B3').value = m.scope;
  ws.getCell('A4').value = 'Period';
  ws.getCell('B4').value = m.from === m.to ? longDay(m.from) : `${longDay(m.from)} – ${longDay(m.to)}`;
  for (const a of ['B3', 'B4']) ws.getCell(a).alignment = { horizontal: 'right' };
  const head = ['', 'Cash', 'GPay', 'Bank transfer', 'Total'];
  head.forEach((h, i) => {
    const c = ws.getCell(6, i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INK } };
    c.alignment = { horizontal: i === 0 ? 'left' : 'right' };
  });
  const t = m.totals;
  const lines: [string, number, number, number, number][] = [
    ['Expenses', t.expensesCash, t.expensesGpay, 0, t.expenses],
    ['Employee advances', t.advancesCash, t.advancesGpay, 0, t.advances],
    ['Commission paid', t.commissionCash, t.commissionGpay, t.commissionBank, t.commission],
    ['Tips handed to staff', t.tipsCash, t.tipsGpay, 0, t.tips],
  ];
  lines.forEach((row, i) => {
    row.forEach((v, j) => {
      const c = ws.getCell(7 + i, j + 1);
      c.value = v;
      if (j > 0) {
        c.numFmt = INR;
        c.alignment = { horizontal: 'right' };
      }
    });
  });
  const all = [0, 1, 2, 3].map((j) => rupees(lines.reduce((a, r) => a + Math.round((r[j + 1] as number) * 100), 0)));
  const tot = ws.getRow(7 + lines.length);
  tot.getCell(1).value = 'Total';
  all.forEach((v, j) => {
    const c = tot.getCell(j + 2);
    c.value = v;
    c.numFmt = INR;
    c.alignment = { horizontal: 'right' };
  });
  tot.font = { bold: true };
  tot.eachCell({ includeEmpty: true }, (c) => {
    c.border = { top: { style: 'thin', color: { argb: 'FF8A8A96' } } };
  });

  // ── Expenses ──
  const cols: Col[] = [
    { header: 'Date', key: 'at', width: 22, fmt: DATETIME, align: 'left' },
    { header: 'Branch', key: 'branch', width: 20 },
    { header: 'Type', key: 'type', width: 11 },
    { header: 'Description', key: 'description', width: 36 },
    { header: 'For employee', key: 'employee', width: 20 },
    { header: 'Amount', key: 'amount', width: 13, fmt: INR, align: 'right' },
    { header: 'Paid by', key: 'medium', width: 12 },
    { header: 'Added by', key: 'addedBy', width: 18 },
    { header: 'Bill picture', key: 'picture', width: 20 },
    { header: 'Bill link', key: 'link', width: 12 },
  ];
  const wsE = table(wb, 'Expenses', cols, m.expenses.map((e) => ({ ...e, picture: '', link: e.receiptUrl ? 'Open bill' : '' })), {
    totals: { amount: rupees(m.expenses.reduce((a, e) => a + Math.round(e.amount * 100), 0)) },
    empty: 'No expenses in this period.',
  });
  m.expenses.forEach((e, i) => {
    const row = wsE.getRow(i + 2);
    row.alignment = { vertical: 'middle', wrapText: true };
    if (!e.receiptUrl) return;
    row.getCell(10).value = { text: 'Open bill', hyperlink: e.receiptUrl };
    row.getCell(10).font = { color: { argb: 'FF1F5FBF' }, underline: true };
    const img = images.get(e.id);
    if (!img) {
      row.getCell(9).value = 'Picture not embedded';
      row.getCell(9).font = { italic: true, color: { argb: 'FF8A8A96' } };
      return;
    }
    const scale = Math.min(BOX / img.width, BOX / img.height, 1);
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const id = wb.addImage({ buffer: img.buffer as never, extension: img.extension });
    wsE.addImage(id, { tl: { col: 8.05, row: i + 1.05 }, ext: { width: w, height: h } });
    row.height = Math.max(24, Math.round(h * 0.75) + 8);
  });

  // ── Commission ──
  table(
    wb,
    'Commission',
    [
      { header: 'For day', key: 'date', width: 14, fmt: DATE, align: 'left' },
      { header: 'Branch', key: 'branch', width: 20 },
      { header: 'Staff', key: 'staff', width: 24 },
      { header: 'Amount', key: 'amount', width: 13, fmt: INR, align: 'right' },
      { header: 'Paid by', key: 'medium', width: 15 },
      { header: 'How', key: 'how', width: 14 },
      { header: 'Note', key: 'note', width: 40 },
    ],
    m.commission.map((c) => ({ ...c })),
    { totals: { amount: rupees(m.commission.reduce((a, c) => a + Math.round(c.amount * 100), 0)) }, empty: 'No commission was paid in this period.' },
  );

  // ── Tips ──
  table(
    wb,
    'Tips',
    [
      { header: 'For day', key: 'date', width: 14, fmt: DATE, align: 'left' },
      { header: 'Branch', key: 'branch', width: 20 },
      { header: 'Staff', key: 'staff', width: 24 },
      { header: 'Amount', key: 'amount', width: 13, fmt: INR, align: 'right' },
      { header: 'Paid by', key: 'medium', width: 15 },
    ],
    m.tips.map((c) => ({ ...c })),
    { totals: { amount: rupees(m.tips.reduce((a, c) => a + Math.round(c.amount * 100), 0)) }, empty: 'No tips were handed over in this period.' },
  );

  // ── By staff ──
  const sum = (pick: (r: PaymentsReport['staff'][number]) => number) => rupees(m.staff.reduce((a, r) => a + Math.round(pick(r) * 100), 0));
  table(
    wb,
    'By staff',
    [
      { header: 'Staff', key: 'name', width: 24 },
      { header: 'Branch', key: 'branch', width: 20 },
      { header: 'Commission in cash', key: 'commissionCash', width: 16, fmt: INR, align: 'right' },
      { header: 'Commission by GPay', key: 'commissionGpay', width: 16, fmt: INR, align: 'right' },
      { header: 'Commission by bank transfer', key: 'commissionBank', width: 18, fmt: INR, align: 'right' },
      { header: 'Commission paid', key: 'commissionTotal', width: 16, fmt: INR, align: 'right' },
      { header: 'Tips earned', key: 'tipsEarned', width: 14, fmt: INR, align: 'right' },
      { header: 'Tips paid in cash', key: 'tipsCash', width: 14, fmt: INR, align: 'right' },
      { header: 'Tips paid by GPay', key: 'tipsGpay', width: 14, fmt: INR, align: 'right' },
      { header: 'Tips paid', key: 'tipsPaid', width: 13, fmt: INR, align: 'right' },
      { header: 'Tips not yet paid', key: 'tipsBalance', width: 15, fmt: INR, align: 'right' },
    ],
    m.staff.map((r) => ({ ...r })),
    {
      totals: {
        commissionCash: sum((r) => r.commissionCash),
        commissionGpay: sum((r) => r.commissionGpay),
        commissionBank: sum((r) => r.commissionBank),
        commissionTotal: sum((r) => r.commissionTotal),
        tipsEarned: sum((r) => r.tipsEarned),
        tipsCash: sum((r) => r.tipsCash),
        tipsGpay: sum((r) => r.tipsGpay),
        tipsPaid: sum((r) => r.tipsPaid),
        tipsBalance: sum((r) => r.tipsBalance),
      },
      empty: 'No commission or tips in this period.',
    },
  ).getRow(1).height = 36;

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const paymentsFileName = (scope: string, from: string, to: string) =>
  `CAVE-expenses-commission-tips-${scope.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'all'}-${from === to ? from : `${from}-to-${to}`}.xlsx`;
