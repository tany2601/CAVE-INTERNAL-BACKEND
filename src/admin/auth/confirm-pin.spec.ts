import { describe, it, expect, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { AdminAuthService } from './admin-auth.service.js';

describe('typing the admin PIN again before something that cannot be undone', () => {
  const make = (pinOk: boolean) => {
    const prisma = { user: { findUnique: vi.fn().mockResolvedValue({ id: 'a1', isActive: true, pinHash: 'hash', role: { name: 'ADMIN' } }) } };
    const pins = { validatePin: (p: string) => /^\d{6}$/.test(p), verifyPin: vi.fn().mockResolvedValue(pinOk) };
    return { service: new AdminAuthService(prisma as any, pins as any, { get: () => 'x' } as any), pins };
  };

  it('accepts the right PIN', async () => {
    await expect(make(true).service.confirmPin('a1', '202600')).resolves.toBeUndefined();
  });

  it('refuses a wrong PIN with a 400 (so the app does not log the admin out)', async () => {
    await expect(make(false).service.confirmPin('a1', '000000')).rejects.toThrow(BadRequestException);
  });

  it('refuses something that is not 6 digits without even checking', async () => {
    const { service, pins } = make(true);
    await expect(service.confirmPin('a1', 'abcdef')).rejects.toThrow(BadRequestException);
    expect(pins.verifyPin).not.toHaveBeenCalled();
  });

  it('locks after 5 wrong tries, even for the right PIN', async () => {
    const { service, pins } = make(false);
    for (let i = 0; i < 5; i += 1) await expect(service.confirmPin('a1', '000000')).rejects.toThrow(BadRequestException);
    pins.verifyPin.mockResolvedValue(true);
    await expect(service.confirmPin('a1', '202600')).rejects.toThrow(/Too many wrong PINs/);
  });
});
