/** Explore strip layout (same as iOS): 1–2 items on one row; 3+ split into two rows, top row gets the extra. */
export function splitTopRatedRows<T>(items: readonly T[], maxPerRow = 10): [T[], T[]] {
  const list = items.slice(0, maxPerRow * 2);
  if (list.length <= 2) return [list, []];
  const top = Math.min(maxPerRow, Math.ceil(list.length / 2));
  return [list.slice(0, top), list.slice(top)];
}
