import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { AdminDatabaseService } from './admin-database.service.js';
import { ConfirmPinDto, PreviewQueryDto, ResetAllDto, ResetBranchDto } from './dto/database.dto.js';

@ApiTags('Admin Clear database')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin/database')
export class AdminDatabaseController {
  constructor(private readonly database: AdminDatabaseService) {}

  @Get('preview')
  @ApiOperation({ summary: 'What clearing one branch (or everything) would remove, without removing anything' })
  preview(@Query() query: PreviewQueryDto) {
    return this.database.preview(query.scope);
  }

  @Post('pin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check the admin PIN again; returns a two-minute, one-use ticket for clearing that branch (or everything)' })
  pin(@CurrentUser('id') adminId: string, @Body() dto: ConfirmPinDto) {
    return this.database.issueTicket(adminId, dto.pin, dto.scope);
  }

  @Post('reset-branch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Clear one branch's bills, money, visits and invoice numbers. Other branches are not touched." })
  resetBranch(@CurrentUser('id') adminId: string, @Body() dto: ResetBranchDto) {
    return this.database.resetBranch(adminId, dto.ticket, dto.branchId);
  }

  @Post('reset-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Clear the whole database: every branch, every customer' })
  resetAll(@CurrentUser('id') adminId: string, @Body() dto: ResetAllDto) {
    return this.database.resetAll(adminId, dto.ticket, dto.phrase);
  }

  @Get('log')
  @ApiOperation({ summary: 'The last times data was cleared' })
  log() {
    return this.database.log();
  }
}
