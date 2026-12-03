import type { PrismaService } from '../prisma/prisma.service.js';

const KEY = 'payroll.settings';

export interface PayrollSettings {
  /**
   * False (the standard): the manager hands a stylist their commission on the spot, day by day.
   * True: commission is not paid on the spot; it is paid once a month together with the salary (advances and tips
   * can still be taken in between).
   */
  commissionAtMonthEnd: boolean;
}

export const DEFAULT_PAYROLL: PayrollSettings = { commissionAtMonthEnd: false };

/** The saved payroll settings (the standard ones when nothing is saved yet). */
export async function getPayrollSettings(prisma: Pick<PrismaService, 'appSetting'>): Promise<PayrollSettings> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: KEY } });
    const v = (row?.value ?? {}) as Partial<PayrollSettings>;
    return { commissionAtMonthEnd: v.commissionAtMonthEnd === true };
  } catch {
    return DEFAULT_PAYROLL;
  }
}

export async function savePayrollSettings(prisma: Pick<PrismaService, 'appSetting'>, value: PayrollSettings): Promise<PayrollSettings> {
  const v: PayrollSettings = { commissionAtMonthEnd: value.commissionAtMonthEnd === true };
  await prisma.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: v as never }, update: { value: v as never } });
  return v;
}
