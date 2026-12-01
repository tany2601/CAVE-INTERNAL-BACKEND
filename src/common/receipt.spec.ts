import 'reflect-metadata';
import { describe, it, expect } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateStaffExpenseDto, UpdateStaffExpenseDto } from '../staff/branch/dto/create-staff-expense.dto.js';
import { CreateTransactionDto } from '../admin/transactions/dto/create-transaction.dto.js';

const good = 'https://abc.supabase.co/storage/v1/object/public/cave-media/receipts/3f2b8c1e-5d4a-4b7e-9c0a-1234567890ab.jpg';
const base = { type: 'GENERAL_EXPENSE', description: 'Towels', amount: 850, paymentMode: 'CASH' };

const errors = async (cls: any, body: object) => (await validate(plainToInstance(cls, body))).map((e) => e.property);

describe('expense bill picture', () => {
  it('is optional', async () => {
    expect(await errors(CreateStaffExpenseDto, base)).toEqual([]);
    expect(await errors(CreateStaffExpenseDto, { ...base, receiptUrl: good })).toEqual([]);
  });

  it('only accepts a picture this app uploaded', async () => {
    for (const bad of [
      'https://evil.example.com/x.jpg',
      'https://abc.supabase.co/storage/v1/object/public/cave-media/products/3f2b8c1e-5d4a-4b7e-9c0a-1234567890ab.jpg',
      'javascript:alert(1)',
      `${good}?x=1`,
    ]) {
      expect(await errors(CreateStaffExpenseDto, { ...base, receiptUrl: bad })).toEqual(['receiptUrl']);
    }
  });

  it('works the same for the admin, and an empty value on an edit takes the picture off', async () => {
    const admin = { ...base, branchId: '3f2b8c1e-5d4a-4b7e-9c0a-1234567890ab' };
    expect(await errors(CreateTransactionDto, { ...admin, receiptUrl: good })).toEqual([]);
    expect(await errors(CreateTransactionDto, { ...admin, receiptUrl: 'http://x.test/a.jpg' })).toEqual(['receiptUrl']);
    const cleared = plainToInstance(UpdateStaffExpenseDto, { receiptUrl: '' });
    expect(await validate(cleared)).toEqual([]);
    expect(cleared.receiptUrl).toBeNull();
  });
});
