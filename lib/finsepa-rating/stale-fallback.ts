/**
 * Stale-archive fallback: when an archive member's archived score no longer reaches the latest
 * close (missing monthly fundamentals, too few metrics), the trailing unscorable month rows may be
 * covered by local Preview rows for the same month-ends, at read time only. Archived rows and
 * history before them are never altered; the archive is used alone again as soon as it is fresh.
 */

import type { RatingMonthlyRow } from "@/lib/finsepa-rating/cadence";
import type { RatingTickerRecord } from "@/lib/finsepa-rating/record";

const DAY_MS = 86_400_000;
/** Same expiry as the daily cadence (`cadence.ts`). */
export const SNAPSHOT_EXPIRY_DAYS = 35;
export const STALE_FALLBACK_NOTE =
  "The archived score is stale (missing or incomplete monthly fundamentals). Recent month-ends use a local Preview " +
  "from EODHD filings and prices; Valuation on absolute scales. Archived history is unchanged; no alerts.";

/** At most this many trailing archive month-ends are covered by Preview rows. */
export const MAX_FALLBACK_MONTHS = 3;

/** Mirrors the cadence gate for a monthly row (≥12 metrics, five categories, filings before month end). */
export function isRowScorable(row: RatingMonthlyRow): boolean {
  return (
    (typeof row[3] === "number" ? row[3] : 0) >= 12 &&
    row.slice(7, 12).every((n) => typeof n === "number" && Number.isFinite(n)) &&
    ![row[4], row[5]].some((x) => x && String(x) >= String(row[0]))
  );
}

/** Whether the archived record (plus overlay closes) has no score at `lastClose`. */
export function isArchiveStaleAt(record: RatingTickerRecord, lastClose: string): boolean {
  const row = [...record.months].reverse().find((r) => String(r[0]) <= lastClose);
  if (!row || !isRowScorable(row)) return true;
  return Date.parse(lastClose) - Date.parse(String(row[0])) > SNAPSHOT_EXPIRY_DAYS * DAY_MS;
}

/**
 * Archive record with its trailing unscorable month rows (max {@link MAX_FALLBACK_MONTHS}, after
 * the last scorable archived row) replaced by scorable Preview rows for the same month-ends, plus
 * Preview rows for month-ends after the archive. Null when the latest month can't be covered.
 */
export function mergeArchiveWithFallback(
  archive: RatingTickerRecord,
  preview: RatingTickerRecord,
): { record: RatingTickerRecord; previewFrom: string } | null {
  const previewRows = new Map(preview.months.map((r) => [String(r[0]), r]));
  const months = archive.months.slice();
  const pct = { ...archive.pct };
  const replaced: string[] = [];
  for (let i = months.length - 1, n = 0; i >= 0 && n < MAX_FALLBACK_MONTHS && !isRowScorable(months[i]!); i--, n++) {
    const m = String(months[i]![0]);
    const p = previewRows.get(m);
    if (!p || !isRowScorable(p)) {
      if (n === 0) return null;
      break;
    }
    months[i] = p;
    if (preview.pct[m]) pct[m] = preview.pct[m]!;
    else delete pct[m];
    replaced.push(m);
  }
  const lastMonth = String(archive.months.at(-1)?.[0] ?? "");
  const later = preview.months.filter((r) => String(r[0]) > lastMonth);
  for (const r of later) {
    months.push(r);
    const m = String(r[0]);
    if (preview.pct[m]) pct[m] = preview.pct[m]!;
  }
  const all = [...replaced, ...later.map((r) => String(r[0]))].sort();
  if (!all.length) return null;
  return { record: { ...archive, months, pct }, previewFrom: all[0]! };
}
