/**
 * Repeat customers and the stylists they have had. A visit is a completed bill with at least one service (product-only
 * sales are not visits). A repeat customer has two or more visits (in the branch chosen, when one is). Each stylist's
 * count is how many of those visits they served.
 */

export interface VisitGroup {
  customerId: string;
  branchId: string;
  stylistId: string | null;
  visits: number;
  firstVisit: Date;
  lastVisit: Date;
}

export type CustomerSort = 'az' | 'newest' | 'oldest';

export interface RepeatCustomer {
  customerId: string;
  name: string;
  phone: string;
  visits: number;
  /** Visits at each branch, most visited first. */
  branches: { branchId: string; branch: string; visits: number }[];
  /** The stylist who served this customer most (the most recent one when two are level); null if no visit had a stylist. */
  topStylist: { stylistId: string; name: string; visits: number } | null;
  /** Every stylist this customer has had, most visits first, with how many visits had none assigned at the end. */
  stylists: { stylistId: string | null; name: string; visits: number }[];
  firstVisit: Date;
  lastVisit: Date;
}

export function buildRepeatCustomers(
  groups: VisitGroup[],
  customers: Map<string, { name: string; phone: string }>,
  branchNames: Map<string, string>,
  stylistNames: Map<string, string>,
  sort: CustomerSort = 'newest',
): RepeatCustomer[] {
  const byCustomer = new Map<string, VisitGroup[]>();
  for (const g of groups) byCustomer.set(g.customerId, [...(byCustomer.get(g.customerId) ?? []), g]);

  const out: RepeatCustomer[] = [];
  for (const [customerId, gs] of byCustomer) {
    const visits = gs.reduce((a, g) => a + g.visits, 0);
    if (visits < 2) continue;
    const who = customers.get(customerId);
    if (!who) continue;

    const perBranch = new Map<string, number>();
    const perStylist = new Map<string | null, { visits: number; last: Date }>();
    for (const g of gs) {
      perBranch.set(g.branchId, (perBranch.get(g.branchId) ?? 0) + g.visits);
      const cur = perStylist.get(g.stylistId) ?? { visits: 0, last: g.lastVisit };
      perStylist.set(g.stylistId, { visits: cur.visits + g.visits, last: g.lastVisit > cur.last ? g.lastVisit : cur.last });
    }
    const named = [...perStylist.entries()]
      .filter(([id]) => id !== null)
      .map(([id, v]) => ({ stylistId: id as string, name: stylistNames.get(id as string) ?? 'Former staff', visits: v.visits, last: v.last }))
      .sort((a, b) => b.visits - a.visits || +b.last - +a.last || a.name.localeCompare(b.name));
    const none = perStylist.get(null);

    out.push({
      customerId,
      name: who.name,
      phone: who.phone,
      visits,
      branches: [...perBranch.entries()]
        .map(([branchId, v]) => ({ branchId, branch: branchNames.get(branchId) ?? '', visits: v }))
        .sort((a, b) => b.visits - a.visits || a.branch.localeCompare(b.branch)),
      topStylist: named[0] ? { stylistId: named[0].stylistId, name: named[0].name, visits: named[0].visits } : null,
      stylists: [
        ...named.map(({ stylistId, name, visits: v }) => ({ stylistId, name, visits: v })),
        ...(none ? [{ stylistId: null, name: 'No stylist recorded', visits: none.visits }] : []),
      ],
      firstVisit: new Date(Math.min(...gs.map((g) => +g.firstVisit))),
      lastVisit: new Date(Math.max(...gs.map((g) => +g.lastVisit))),
    });
  }

  const byName = (a: RepeatCustomer, b: RepeatCustomer) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.phone.localeCompare(b.phone);
  return out.sort((a, b) =>
    sort === 'az' ? byName(a, b) : sort === 'oldest' ? +a.lastVisit - +b.lastVisit || byName(a, b) : +b.lastVisit - +a.lastVisit || byName(a, b),
  );
}
