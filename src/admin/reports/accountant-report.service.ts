import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { SessionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { addDaysToKey, dayStart } from '../../common/time.util.js';
import { reportRange } from '../../whatsapp/report-export.js';
import {
  billReportFileName,
  BillSource,
  buildBillReport,
  buildMonthly,
  monthlyFileName,
  monthsBetween,
  renderBillReportXlsx,
  renderMonthlyXlsx,
} from './accountant-report.js';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const MAX_MONTHS = 36;

/** Loads what the accountant's two Excel files need and hands it to the builders. */
@Injectable()
export class AccountantReportService {
  constructor(private readonly prisma: PrismaService) {}

  /** The chosen branch's name, or "All branches"; 404 for a branch that does not exist. */
  private async scope(branchId?: string): Promise<{ branchId?: string; name: string; names: Map<string, string> }> {
    const branches = await this.prisma.branch.findMany({ select: { id: true, name: true }, orderBy: { createdAt: 'asc' } });
    const names = new Map(branches.map((b) => [b.id, b.name]));
    if (!branchId) return { name: 'All branches', names };
    const name = names.get(branchId);
    if (!name) throw new NotFoundException('Branch not found.');
    return { branchId, name, names };
  }

  /** Every completed bill closed in [from, to] (inclusive IST days) as the bill-report workbook. */
  async billReport(from?: string, to?: string, branchId?: string): Promise<{ file: Buffer; fileName: string }> {
    const range = reportRange(from, to);
    const sc = await this.scope(branchId);
    const sessions = (await this.prisma.session.findMany({
      where: {
        status: SessionStatus.COMPLETED,
        closedAt: { gte: dayStart(range.from), lt: dayStart(addDaysToKey(range.to, 1)) },
        ...(sc.branchId ? { branchId: sc.branchId } : {}),
      },
      orderBy: { closedAt: 'asc' },
      select: {
        id: true,
        branchId: true,
        customerName: true,
        customerMobile: true,
        closedAt: true,
        createdAt: true,
        paymentMode: true,
        subtotal: true,
        discountAmount: true,
        tipAmount: true,
        totalAmount: true,
        isEdited: true,
        invoiceNumber: true,
        gstin: true,
        gstServicesRate: true,
        gstServicesTaxable: true,
        gstServicesCgst: true,
        gstServicesSgst: true,
        gstServicesExempt: true,
        gstProductsRate: true,
        gstProductsTaxable: true,
        gstProductsCgst: true,
        gstProductsSgst: true,
        services: { select: { serviceName: true, price: true } },
        products: { select: { productName: true, price: true } },
      },
    })) as unknown as BillSource[];
    const report = buildBillReport(sessions, sc.names, { scope: sc.name, ...range, generatedAt: new Date() });
    return { file: await renderBillReportXlsx(report), fileName: billReportFileName(sc.name, range.from, range.to) };
  }

  /** The month-by-month workbook from `fromMonth` to `toMonth` (YYYY-MM, inclusive). */
  async monthly(fromMonth?: string, toMonth?: string, branchId?: string): Promise<{ file: Buffer; fileName: string }> {
    if (!fromMonth || !toMonth || !MONTH.test(fromMonth) || !MONTH.test(toMonth)) {
      throw new BadRequestException('Months must look like 2026-04.');
    }
    if (toMonth < fromMonth) throw new BadRequestException('The last month is before the first month.');
    if (monthsBetween(fromMonth, toMonth).length > MAX_MONTHS) {
      throw new BadRequestException(`Pick at most ${MAX_MONTHS} months.`);
    }
    const sc = await this.scope(branchId);
    const start = dayStart(`${fromMonth}-01`);
    const end = dayStart(addDaysToKey(`${toMonth}-28`, 4).slice(0, 8) + '01'); // the 1st of the month after toMonth
    const only = sc.branchId ? { branchId: sc.branchId } : {};
    const [sessions, expenses, payouts, salaries] = await Promise.all([
      this.prisma.session.findMany({
        where: { status: SessionStatus.COMPLETED, closedAt: { gte: start, lt: end }, ...only },
        select: {
          branchId: true,
          closedAt: true,
          createdAt: true,
          paymentMode: true,
          tipAmount: true,
          totalAmount: true,
          gstServicesCgst: true,
          gstServicesSgst: true,
          gstProductsCgst: true,
          gstProductsSgst: true,
          services: { select: { id: true }, take: 1 },
        },
      }),
      this.prisma.branchTransaction.findMany({
        where: { createdAt: { gte: start, lt: end }, ...only },
        select: { branchId: true, type: true, amount: true, paymentMode: true, createdAt: true },
      }),
      this.prisma.staffPayout.findMany({
        where: { forDate: { gte: new Date(`${fromMonth}-01T00:00:00Z`), lt: new Date(`${addDaysToKey(`${toMonth}-28`, 4).slice(0, 8)}01T00:00:00Z`) }, ...only },
        select: { branchId: true, kind: true, amount: true, paymentMode: true, forDate: true },
      }),
      this.prisma.salaryPayment.findMany({
        where: { createdAt: { gte: start, lt: end }, ...(sc.branchId ? { branchId: sc.branchId } : {}) },
        select: { branchId: true, amount: true, via: true, createdAt: true },
      }),
    ]);
    const report = buildMonthly({ sessions, expenses, payouts, salaries } as never, sc.names, {
      scope: sc.name,
      fromMonth,
      toMonth,
      generatedAt: new Date(),
      perBranch: !sc.branchId,
    });
    return { file: await renderMonthlyXlsx(report), fileName: monthlyFileName(sc.name, fromMonth, toMonth) };
  }
}
