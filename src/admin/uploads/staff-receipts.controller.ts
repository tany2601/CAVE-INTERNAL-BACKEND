import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminUploadsService, MAX_IMAGE_BYTES } from './admin-uploads.service.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';

/** The manager's way to attach a picture of a bill to an expense (the admin uses admin/uploads/image). */
@ApiTags('Staff Uploads')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('MANAGER')
@Controller('staff/uploads')
export class StaffReceiptsController {
  constructor(private readonly uploads: AdminUploadsService) {}

  @Post('receipt')
  @HttpCode(HttpStatus.CREATED)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a picture of an expense bill' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES } }))
  upload(@UploadedFile() file: { buffer: Buffer; mimetype: string; size: number } | undefined) {
    return this.uploads.uploadImage(file, 'receipts');
  }
}
