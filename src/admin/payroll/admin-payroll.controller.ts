import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AdminPayrollService } from './admin-payroll.service.js';
import { PayMonthDto, PayrollQueryDto, PayrollSettingsDto } from './admin-payroll.dto.js';

@ApiTags('Admin Payroll')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin/payroll')
export class AdminPayrollController {
  constructor(private readonly payroll: AdminPayrollService) {}

  @Get()
  @ApiOperation({ summary: 'Payroll for a month: salary, advances, commission and tips for each team member' })
  monthly(@Query() q: PayrollQueryDto) {
    return this.payroll.monthly(q.month, q.branchId);
  }

  @Post('pay')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Pay a month\'s salary and/or commission to one person in a single payment' })
  pay(@Body() dto: PayMonthDto, @Req() req: any) {
    return this.payroll.payMonth(dto, req.user?.id ?? req.user?.sub);
  }

  @Get('settings')
  @ApiOperation({ summary: 'How each branch pays commission: on the spot or at month end with the salary' })
  settings() {
    return this.payroll.settings();
  }

  @Put('settings')
  @ApiOperation({ summary: 'Choose how one branch pays commission' })
  saveSettings(@Body() dto: PayrollSettingsDto) {
    return this.payroll.saveSettings(dto.branchId, dto.commissionAtMonthEnd);
  }
}
