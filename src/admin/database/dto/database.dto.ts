import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

const SCOPE = /^(ALL|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export class PreviewQueryDto {
  @ApiProperty({ example: 'ALL', description: 'ALL, or the id of one branch' })
  @Matches(SCOPE, { message: 'scope must be ALL or a branch id.' })
  scope!: string;
}

export class ConfirmPinDto {
  @ApiProperty({ example: '202600' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'The admin PIN is 6 digits.' })
  pin!: string;

  @ApiProperty({ example: 'ALL', description: 'What the PIN is for: ALL, or the id of one branch' })
  @Matches(SCOPE, { message: 'scope must be ALL or a branch id.' })
  scope!: string;
}

export class ResetBranchDto {
  @ApiProperty({ description: 'The one-time ticket from the PIN step' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(400)
  ticket!: string;

  @ApiProperty()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: 'branchId must be a branch id.' })
  branchId!: string;
}

export class ResetAllDto {
  @ApiProperty({ description: 'The one-time ticket from the PIN step' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(400)
  ticket!: string;

  @ApiProperty({ example: 'DELETE EVERYTHING', description: 'Typed to confirm' })
  @IsString()
  phrase!: string;
}
