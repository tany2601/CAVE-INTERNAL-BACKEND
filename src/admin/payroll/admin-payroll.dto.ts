import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';
import { SalaryVia } from '@prisma/client';

export class PayrollQueryDto {
  @ApiPropertyOptional({ example: '2026-12', description: 'The month (YYYY-MM). Defaults to this month.' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'The month must look like 2026-12.' })
  month?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  branchId?: string;
}

export class PayMonthDto {
  @ApiProperty()
  @IsUUID('4', { message: 'userId must be a valid UUID v4.' })
  userId!: string;

  @ApiProperty({ example: '2026-12' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'The month must look like 2026-12.' })
  month!: string;

  @ApiPropertyOptional({ example: 19500, description: 'The salary part of this payment (can be 0).' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'The salary amount must be a number.' })
  @Min(0)
  salaryAmount?: number;

  @ApiPropertyOptional({ example: 4200, description: 'The commission part of this payment (can be 0). At most what is still due for the month.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'The commission amount must be a number.' })
  @Min(0)
  commissionAmount?: number;

  @ApiProperty({ enum: SalaryVia })
  @IsEnum(SalaryVia, { message: 'via must be CASH, GPAY or BANK_TRANSFER.' })
  via!: SalaryVia;

  @ApiPropertyOptional({ example: 'December salary' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  note?: string;
}

export class PayrollSettingsDto {
  @ApiProperty({ description: 'The branch this applies to.' })
  @IsUUID('4', { message: 'branchId must be a valid UUID v4.' })
  branchId!: string;

  @ApiProperty({ description: 'Pay this branch\'s commission once a month with the salary instead of on the spot.' })
  @IsBoolean()
  commissionAtMonthEnd!: boolean;
}
