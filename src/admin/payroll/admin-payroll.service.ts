import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PayoutKind, Prisma, SessionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { addDaysToKey, dayDate, dayKey, dayStart } from '../../common/time.util.js';
import { buildPayroll, PayrollRow } from './payroll.js';
import { PayMonthDto } from './admin-payroll.dto.js';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthLabel = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

@Injectable()
export class AdminPayrollService {
  constructor(private readonly prisma: PrismaService) {}

  /** How each branch pays commission: on the spot, or at month end with the salary. */
  async settings() {
    const branches = await this.prisma.branch.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, commissionAtMonthEnd: true },
    });
    return { branches };
  }

  async saveSettings(branchId: string, commissionAtMonthEnd: boolean) {
    const branch = await this.prisma.branch.findUnique({ where: { id: branchId }, select: { id: true } });
    if (!branch) throw new NotFoundException('Branch not found.');
    await this.prisma.branch.update({ where: { id: branchId }, data: { commissionAtMonthEnd } });
    return this.settings();
  }

  /** First and last day (IST) of a month, and the instant range that covers it. */
  private bounds(month: string) {
    const first = `${month}-01`;
    const next = addDaysToKey(`${month}-28`, 4).slice(0, 8) + '01';
    return { first, last: addDaysToKey(next, -1), start: dayStart(first), end: dayStart(next) };
  }

  /** Payroll rows for a month, with everything the payroll page and the pay action need. */
  async monthly(month?: string, branchId?: string, onlyUserId?: string) {
    const today = dayKey();
    const m = month ?? today.slice(0, 7);
    if (m > today.slice(0, 7)) throw new BadRequestException('That month has not started yet.');
    const { first, last, start, end } = this.bounds(m);
    const monthFrom = new Date(`${first}T00:00:00Z`);
    const monthTo = new Date(`${last}T00:00:00Z`);

    const [staff, sessions, advances, salaryRows, payouts] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          isActive: true,
          role: { name: { in: ['STYLIST', 'MANAGER'] } },
          ...(branchId ? { branchId } : {}),
          ...(onlyUserId ? { id: onlyUserId } : {}),
        },
        include: { branch: { select: { name: true, commissionAtMonthEnd: true } }, role: { select: { name: true } }, commissionSlabs: true },
        orderBy: [{ branchId: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.session.findMany({
        where: { status: SessionStatus.COMPLETED, closedAt: { gte: start, lt: end }, stylistId: { not: null }, ...(branchId ? { branchId } : {}) },
        select: { stylistId: true, startedAt: true, createdAt: true, closedAt: true, totalAmount: true, tipAmount: true, gstServicesCgst: true, gstServicesSgst: true, gstProductsCgst: true, gstProductsSgst: true },
      }),
      this.prisma.branchTransaction.findMany({
        where: { type: 'EMPLOYEE_ADVANCE', createdAt: { gte: start, lt: end }, ...(branchId ? { branchId } : {}) },
        select: { employeeId: true, amount: true },
      }),
      this.prisma.salaryPayment.findMany({
        where: {
          OR: [{ forMonth: m }, { forMonth: null, createdAt: { gte: start, lt: end } }],
          ...(branchId ? { branchId } : {}),
        },
        select: { userId: true, amount: true },
      }),
      this.prisma.staffPayout.findMany({
        where: { forDate: { gte: monthFrom, lte: monthTo }, ...(branchId ? { branchId } : {}) },
        select: { userId: true, kind: true, amount: true, paymentMode: true, via: true },
      }),
    ]);

    const built = buildPayroll({
      staff: staff.map((u) => ({
        id: u.id,
        name: u.name,
        branchId: u.branchId,
        branch: u.branch?.name ?? '',
        role: u.role.name,
        photoUrl: u.photoUrl,
        commissionAtMonthEnd: u.branch?.commissionAtMonthEnd ?? false,
        monthlySalary: u.monthlySalary,
        commissionModel: u.commissionModel,
        flatCommissionPercentage: u.flatCommissionPercentage,
        commissionSlabs: u.commissionSlabs,
      })),
      sessions,
      advances,
      salaryPayments: salaryRows,
      payouts: payouts as never,
    });
    return {
      month: m,
      monthLabel: monthLabel(m),
      firstDay: first,
      lastDay: last,
      // Commission for a month can be paid once the month is over (on its last day or after).
      commissionPayable: last <= today,
      // True when any branch shown pays commission at month end.
      commissionAtMonthEnd: built.rows.some((r) => r.commissionAtMonthEnd),
      ...built,
    };
  }

  /**
   * Pays a month's salary and/or commission to one person in a single payment. Both parts are recorded together or
   * not at all. The commission part can never be more than what is still due for that month.
   */
  async payMonth(dto: PayMonthDto, actorId?: string) {
    const salaryPart = round2(dto.salaryAmount ?? 0);
    const commissionPart = round2(dto.commissionAmount ?? 0);
    if (salaryPart <= 0 && commissionPart <= 0) throw new BadRequestException('Enter an amount to pay.');
    const user = await this.prisma.user.findUnique({ where: { id: dto.userId }, include: { role: true } });
    if (!user || !user.isActive || user.role?.name === 'ADMIN' || !user.branchId) throw new BadRequestException('Employee is invalid or inactive.');

    const today = dayKey();
    if (dto.month > today.slice(0, 7)) throw new BadRequestException('That month has not started yet.');
    const { last } = this.bounds(dto.month);
    if (commissionPart > 0 && last > today) {
      throw new ConflictException(`Commission for ${monthLabel(dto.month)} can be paid from ${last}, when the month is over.`);
    }

    return this.prisma.$transaction(
      async (tx) => {
        const scoped = new AdminPayrollService(tx as unknown as PrismaService);
        if (commissionPart > 0) {
          const row = (await scoped.monthly(dto.month, undefined, user.id)).rows.find((r) => r.id === user.id) as PayrollRow | undefined;
          const due = row?.commissionDue ?? 0;
          if (commissionPart > due + 0.001) {
            throw new BadRequestException(due > 0 ? `Only ₹${due} of commission is still due for ${monthLabel(dto.month)}.` : `There is no commission due for ${monthLabel(dto.month)}.`);
          }
        }
        const note = dto.note?.trim() || null;
        const salary = salaryPart > 0
          ? await tx.salaryPayment.create({
              data: { userId: user.id, branchId: user.branchId, amount: salaryPart, via: dto.via, forMonth: dto.month, note: note ?? `${monthLabel(dto.month)} salary` },
            })
          : null;
        const commission = commissionPart > 0
          ? await tx.staffPayout.create({
              data: {
                userId: user.id,
                branchId: user.branchId as string,
                kind: PayoutKind.COMMISSION,
                amount: commissionPart,
                paymentMode: dto.via === 'CASH' ? 'CASH' : 'GPAY',
                via: dto.via,
                forDate: dayDate(last),
                note: note ?? `${monthLabel(dto.month)} commission, paid with salary`,
              },
            })
          : null;
        return {
          employee: user.name,
          month: dto.month,
          via: dto.via,
          salary: salary ? Number(salary.amount) : 0,
          commission: commission ? Number(commission.amount) : 0,
          total: round2(salaryPart + commissionPart),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 20_000 },
    ).catch((e) => {
      if (e?.code === 'P2034') throw new ConflictException('Another payment was being recorded at the same time. Please check the payroll and try again.');
      if (e instanceof NotFoundException) throw e;
      throw e;
    });
  }
}
