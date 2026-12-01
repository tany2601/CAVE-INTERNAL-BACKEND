import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { PaymentMode, TransactionType } from '@prisma/client';
import { ReceiptUrl } from '../../../common/receipt.js';

export class CreateStaffExpenseDto {
  @ApiProperty({ enum: TransactionType, example: 'GENERAL_EXPENSE' })
  @IsEnum(TransactionType, {
    message: 'type must be GENERAL_EXPENSE or EMPLOYEE_ADVANCE.',
  })
  type!: TransactionType;

  @ApiProperty({ example: 'Towels & supplies' })
  @IsString()
  @IsNotEmpty({ message: 'Description is required.' })
  @MaxLength(200)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  description!: string;

  @ApiProperty({ example: 850 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Amount must be a number.' })
  @Min(0.01, { message: 'Amount must be greater than zero.' })
  amount!: number;

  @ApiProperty({ enum: PaymentMode, example: 'CASH' })
  @IsEnum(PaymentMode, { message: 'paymentMode must be CASH or GPAY.' })
  paymentMode!: PaymentMode;

  @ApiPropertyOptional({
    description: 'Staff member receiving the advance (required for EMPLOYEE_ADVANCE)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId must be a valid UUID v4.' })
  employeeId?: string;

  @ApiPropertyOptional({ description: 'Picture of the bill (an address returned by the receipt upload)' })
  @ReceiptUrl()
  receiptUrl?: string;
}

/** Fix a wrong entry: the description, amount or payment mode. The type and the employee stay as recorded. */
export class UpdateStaffExpenseDto {
  @ApiPropertyOptional({ example: 'Towels & supplies' })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'Description is required.' })
  @MaxLength(200)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  description?: string;

  @ApiPropertyOptional({ example: 850 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Amount must be a number.' })
  @Min(0.01, { message: 'Amount must be greater than zero.' })
  amount?: number;

  @ApiPropertyOptional({ enum: PaymentMode, example: 'CASH' })
  @IsOptional()
  @IsEnum(PaymentMode, { message: 'paymentMode must be CASH or GPAY.' })
  paymentMode?: PaymentMode;

  @ApiPropertyOptional({ description: 'Picture of the bill; send an empty value to take it off' })
  @ReceiptUrl()
  receiptUrl?: string | null;
}
