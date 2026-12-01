/** "Haircut", "Haircut + Hair Wash & Style"; combo packages ("The Basic (Haircut + …)") are not a haircut. */
export const isHaircutName = (name: string): boolean => /^hair\s*cut\b/i.test(name.trim());

/**
 * Which line was the free haircut on a bill from the time the 6th visit was free: the cheapest haircut (the first one
 * when prices tie), or -1. There is no free haircut any more; this is only used to keep working out an old free bill
 * the way it was issued when a manager edits it.
 */
export function freeHaircutIndex(lines: { name: string; price: number }[]): number {
  let best = -1;
  lines.forEach((l, i) => {
    if (isHaircutName(l.name) && (best === -1 || l.price < lines[best].price)) best = i;
  });
  return best;
}
