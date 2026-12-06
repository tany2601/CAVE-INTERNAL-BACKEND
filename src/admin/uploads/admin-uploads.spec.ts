import { describe, it, expect, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import { AdminUploadsService, storageProblem } from './admin-uploads.service.js';

const file = { buffer: Buffer.from('x'), mimetype: 'image/jpeg', size: 1 };
const make = (over: any = {}) => {
  const storage: any = {
    getBucket: vi.fn().mockResolvedValue(over.bucket ?? { data: { id: 'cave-media' }, error: null }),
    createBucket: vi.fn().mockResolvedValue({ error: null }),
    from: () => ({ upload: over.upload ?? vi.fn().mockResolvedValue({ error: null }), getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x/${p}` } }) }),
  };
  return new AdminUploadsService({ getClient: () => ({ storage }) } as never);
};

describe('picture upload failures say what is wrong', () => {
  it('a good upload returns the public address', async () => {
    const r = await make().uploadImage(file, 'receipts');
    expect(r.url).toMatch(/^https:\/\/x\/receipts\/[0-9a-f-]{36}\.jpg$/);
  });

  it('a storage refusal is a 424 with a plain sentence, not a general 500', async () => {
    const err = await make({ upload: vi.fn().mockResolvedValue({ error: { message: 'new row violates row-level security policy' } }) }).uploadImage(file, 'receipts').catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(424);
    expect(err.message).toMatch(/not allowed to save pictures/);
  });

  it('a network problem and a missing bucket are explained too', async () => {
    const down = await make({ upload: vi.fn().mockRejectedValue(new Error('fetch failed')) }).uploadImage(file, 'receipts').catch((e) => e);
    expect(down.message).toMatch(/could not reach picture storage/);
    expect(storageProblem({ message: 'Bucket not found' })).toMatch(/not been set up/);
    expect(storageProblem('something odd')).toMatch(/save the expense without it/);
  });

  it('a missing bucket is created on the spot', async () => {
    const err = await make({ bucket: { data: null, error: { message: 'x' } } }).uploadImage(file, 'receipts');
    expect(err.url).toBeDefined(); // created on the spot
  });
});
