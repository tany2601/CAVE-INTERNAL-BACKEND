import { Controller, Get, Query, Res, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { XLSX_MIME } from '../../whatsapp/report-xlsx.js';
import { AccountantReportService } from './accountant-report.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The two Excel files for the accountant. Admin only; nothing is sent anywhere, the file is just downloaded. */
@ApiTags('Admin Accountant Reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin/reports/accountant')
export class AdminAccountantController {
  constructor(private readonly accountant: AccountantReportService) {}

  private branch(id?: string): string | undefined {
    if (!id) return undefined;
    if (!UUID.test(id)) throw new BadRequestException('That is not a valid branch.');
    return id;
  }

  private send(res: Response, out: { file: Buffer; fileName: string }) {
    res.setHeader('Content-Disposition', `attachment; filename="${out.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.type(XLSX_MIME).send(out.file);
  }

  @Get('bills')
  @ApiOperation({ summary: 'Bill report (Excel) for one branch or all, over any dates' })
  async bills(@Query('from') from: string | undefined, @Query('to') to: string | undefined, @Query('branchId') branchId: string | undefined, @Res() res: Response) {
    this.send(res, await this.accountant.billReport(from, to, this.branch(branchId)));
  }

  @Get('monthly')
  @ApiOperation({ summary: 'Month-by-month summary (Excel) for one branch or all' })
  async monthly(@Query('from') from: string | undefined, @Query('to') to: string | undefined, @Query('branchId') branchId: string | undefined, @Res() res: Response) {
    this.send(res, await this.accountant.monthly(from, to, this.branch(branchId)));
  }

  @Get('payments')
  @ApiOperation({ summary: 'Expenses (with bill pictures), commission and tips (Excel) for one branch or all' })
  async payments(@Query('from') from: string | undefined, @Query('to') to: string | undefined, @Query('branchId') branchId: string | undefined, @Res() res: Response) {
    this.send(res, await this.accountant.payments(from, to, this.branch(branchId)));
  }
}
