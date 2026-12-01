import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches } from 'class-validator';

/**
 * The address of an expense bill picture: only one that this app uploaded (the receipts folder of its own
 * storage), so an entry can't point at some other website.
 */
export const RECEIPT_URL = /^https?:\/\/[^/\s]+\/storage\/v1\/object\/public\/cave-media\/receipts\/[0-9a-f-]{36}\.(jpg|png|webp)$/;

/** Optional picture of the bill for an expense. Sent as "" or null to take it off. */
export const ReceiptUrl = () =>
  applyDecorators(
    IsOptional(),
    Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? null : value)),
    IsString({ message: 'The bill picture is not valid.' }),
    Matches(RECEIPT_URL, { message: 'The bill picture is not valid. Please upload it again.' }),
  );
