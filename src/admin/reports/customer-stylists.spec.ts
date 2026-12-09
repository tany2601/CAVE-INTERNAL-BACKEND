import { describe, it, expect } from 'vitest';
import { buildRepeatCustomers, VisitGroup } from './customer-stylists.js';

const d = (s: string) => new Date(`${s}T10:00:00Z`);
const g = (customerId: string, branchId: string, stylistId: string | null, visits: number, first: string, last: string): VisitGroup => ({ customerId, branchId, stylistId, visits, firstVisit: d(first), lastVisit: d(last) });
const customers = new Map([['c1', { name: 'Ravi', phone: '9845012345' }], ['c2', { name: 'anil', phone: '9845000002' }], ['c3', { name: 'Zed', phone: '9845000003' }], ['c4', { name: 'One Visit', phone: '9845000004' }]]);
const branches = new Map([['k', 'CAVE Karkala'], ['b', 'CAVE BTM Layout']]);
const stylists = new Map([['s1', 'Anas'], ['s2', 'Arman'], ['s3', 'Kiran']]);
const groups = [
  // Ravi: Karkala 5 visits (Anas 3, Arman 2), BTM 2 visits (Kiran 2)
  g('c1', 'k', 's1', 3, '2026-08-01', '2026-11-20'), g('c1', 'k', 's2', 2, '2026-08-10', '2026-11-25'), g('c1', 'b', 's3', 2, '2026-09-01', '2026-12-01'),
  // anil: 2 visits, one with no stylist recorded
  g('c2', 'k', 's2', 1, '2026-10-01', '2026-10-01'), g('c2', 'k', null, 1, '2026-10-05', '2026-10-05'),
  // Zed: 2 visits, tied between two stylists (Kiran most recently)
  g('c3', 'b', 's1', 1, '2026-07-01', '2026-07-01'), g('c3', 'b', 's3', 1, '2026-12-05', '2026-12-05'),
  // a customer with a single visit is not a repeat customer
  g('c4', 'k', 's1', 1, '2026-12-02', '2026-12-02'),
];

describe('repeat customers and their stylists', () => {
  const list = buildRepeatCustomers(groups, customers, branches, stylists, 'newest');
  const ravi = list.find((c) => c.name === 'Ravi')!;

  it('only customers with two or more visits', () => {
    expect(list.map((c) => c.name).sort()).toEqual(['Ravi', 'Zed', 'anil']);
  });

  it('visits by branch, most visited first', () => {
    expect(ravi.visits).toBe(7);
    expect(ravi.branches.map((b) => [b.branch, b.visits])).toEqual([['CAVE Karkala', 5], ['CAVE BTM Layout', 2]]);
  });

  it('the stylist who served most is on top; every stylist is listed with a count (level counts: the more recent one first)', () => {
    expect(ravi.topStylist).toEqual({ stylistId: 's1', name: 'Anas', visits: 3 });
    expect(ravi.stylists.map((s) => [s.name, s.visits])).toEqual([['Anas', 3], ['Kiran', 2], ['Arman', 2]]);
    expect(ravi.stylists.reduce((a, s) => a + s.visits, 0)).toBe(ravi.visits);
  });

  it('a tie goes to the stylist seen most recently, and visits with no stylist are shown at the end', () => {
    expect(list.find((c) => c.name === 'Zed')!.topStylist?.name).toBe('Kiran');
    const anil = list.find((c) => c.name === 'anil')!;
    expect(anil.topStylist?.name).toBe('Arman');
    expect(anil.stylists.map((s) => s.name)).toEqual(['Arman', 'No stylist recorded']);
    expect(anil.stylists.reduce((a, s) => a + s.visits, 0)).toBe(2);
  });

  it('A–Z ignores capital letters; newest and oldest go by the last visit', () => {
    expect(buildRepeatCustomers(groups, customers, branches, stylists, 'az').map((c) => c.name)).toEqual(['anil', 'Ravi', 'Zed']);
    expect(buildRepeatCustomers(groups, customers, branches, stylists, 'newest').map((c) => c.name)).toEqual(['Zed', 'Ravi', 'anil']);
    expect(buildRepeatCustomers(groups, customers, branches, stylists, 'oldest').map((c) => c.name)).toEqual(['anil', 'Ravi', 'Zed']);
  });

  it('first and last visit span all branches', () => {
    expect(ravi.firstVisit).toEqual(d('2026-08-01'));
    expect(ravi.lastVisit).toEqual(d('2026-12-01'));
  });

  it('a former staff member still shows by a neutral name', () => {
    const r = buildRepeatCustomers([g('c1', 'k', 'gone', 2, '2026-08-01', '2026-09-01')], customers, branches, stylists);
    expect(r[0].topStylist?.name).toBe('Former staff');
  });
});

import { stylistCounts } from './admin-reports.service.js';

describe('stylists in the customer directory', () => {
  it('highest first, the more recent one wins a tie, and visits with no stylist come last', () => {
    const names = new Map([['s1', 'AFZAL'], ['s2', 'Sami']]);
    const counts = new Map<string | null, { visits: number; last: Date | null }>([
      ['s2', { visits: 1, last: new Date('2026-11-25') }],
      [null, { visits: 1, last: new Date('2026-11-01') }],
      ['s1', { visits: 2, last: new Date('2026-11-20') }],
    ]);
    expect(stylistCounts(counts, names)).toEqual([{ name: 'AFZAL', visits: 2 }, { name: 'Sami', visits: 1 }, { name: 'No stylist recorded', visits: 1 }]);
    counts.set('s2', { visits: 2, last: new Date('2026-12-01') });
    expect(stylistCounts(counts, names).map((s) => s.name)).toEqual(['Sami', 'AFZAL', 'No stylist recorded']);
  });
});
