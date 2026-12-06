import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SupabaseService } from '../../supabase/supabase.service.js';

const BUCKET = 'cave-media';
const ALLOWED: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * What went wrong with the picture storage, in a sentence a person can act on. It is sent as a 424 (a failed dependency)
 * rather than a 500, so the app shows this sentence instead of the general "something went wrong on our end".
 */
export function storageProblem(raw: unknown): string {
  const text = String((raw as { message?: unknown })?.message ?? raw ?? '').toLowerCase();
  if (/row-level security|unauthorized|forbidden|invalid jwt|not allowed|permission|signature|apikey|jwt/.test(text)) {
    return 'The server is not allowed to save pictures. Please ask the admin to check the picture storage key on the server.';
  }
  if (/bucket not found|no such bucket|does not exist/.test(text)) {
    return 'Picture storage has not been set up on the server yet. Please ask the admin.';
  }
  if (/mime|file type|not supported|invalid.*type/.test(text)) {
    return 'That picture type is not accepted. Please use a JPG or PNG photo.';
  }
  if (/size|too large|payload|exceed/.test(text)) {
    return 'That picture is too large. Please take it again or choose a smaller one.';
  }
  if (/fetch failed|econn|enotfound|etimedout|network|timeout|socket|getaddrinfo/.test(text)) {
    return 'The server could not reach picture storage just now. Please try again in a moment.';
  }
  return 'The picture could not be saved. You can save the expense without it and add the picture later.';
}

@Injectable()
export class AdminUploadsService {
  private readonly logger = new Logger('Uploads');
  private bucketReady = false;

  constructor(private readonly supabase: SupabaseService) {}

  private fail(step: string, error: unknown): never {
    // The full reason goes to the server log; the person gets a sentence they can act on.
    this.logger.error(`Picture storage ${step} failed: ${JSON.stringify(error, Object.getOwnPropertyNames(Object(error ?? {}))).slice(0, 600)}`);
    throw new HttpException(storageProblem(error), HttpStatus.FAILED_DEPENDENCY);
  }

  private async ensureBucket() {
    if (this.bucketReady) return;
    try {
      const storage = this.supabase.getClient().storage;
      const { data } = await storage.getBucket(BUCKET);
      if (!data) {
        const { error } = await storage.createBucket(BUCKET, {
          public: true,
          fileSizeLimit: MAX_IMAGE_BYTES,
          allowedMimeTypes: Object.keys(ALLOWED),
        });
        if (error && !/already exists/i.test(error.message)) this.fail('bucket setup', error);
      }
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.fail('bucket check', e);
    }
    this.bucketReady = true;
  }

  /** Uploads an image to Supabase Storage and returns its public URL. */
  async uploadImage(
    file: { buffer: Buffer; mimetype: string; size: number } | undefined,
    folder: 'staff' | 'branches' | 'products' | 'offers' | 'receipts',
  ) {
    if (!file) throw new BadRequestException('An image file is required (field "file").');
    const ext = ALLOWED[file.mimetype];
    if (!ext) throw new BadRequestException('Only JPG, PNG or WebP images are allowed.');
    if (file.size > MAX_IMAGE_BYTES) {
      throw new BadRequestException('Image must be 5 MB or smaller.');
    }

    await this.ensureBucket();
    const path = `${folder}/${randomUUID()}.${ext}`;
    const storage = this.supabase.getClient().storage.from(BUCKET);
    try {
      const { error } = await storage.upload(path, file.buffer, { contentType: file.mimetype, upsert: false });
      if (error) this.fail('upload', error);
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.fail('upload', e);
    }
    return { url: storage.getPublicUrl(path).data.publicUrl, path };
  }
}
