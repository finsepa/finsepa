/**
 * Read-only audit of every covered rating (archive, supplement, Preview): point-in-time month rows
 * (filings strictly before the month-end, rows within the price history), session gaps, price basis
 * (implausible jumps inside the record, at the archive → daily-close seam and in the overlay),
 * served payload as-of fields, and archive parity against the import manifest. No provider calls.
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx scripts/finsepa-rating/audit-history.ts [--json out.json]
 */
import { writeFileSync } from "node:fs";

import { isExceptionalMonth } from "@/lib/finsepa-rating/record";
import { isUsEquitySession, sessionsBetween } from "@/lib/finsepa-rating/sessions";
import {
  listArchiveTickers,
  listRatingTickers,
  loadRatingManifest,
  loadRatingOverlay,
  loadRatingPayload,
  loadRatingRecord,
  ratingCoverageKind,
} from "@/lib/finsepa-rating/store.server";

/** A one-session move beyond this factor is treated as a probable split/basis break. */
const JUMP_FACTOR = 2.5;

type Issue = { ticker: string; kind: string; check: string; detail: string };

function main() {
  const out = process.argv.includes("--json") ? process.argv[process.argv.indexOf("--json") + 1] : null;
  const issues: Issue[] = [];
  const counts: Record<string, number> = {};
  const add = (ticker: string, kind: string, check: string, detail: string) => {
    counts[check] = (counts[check] ?? 0) + 1;
    issues.push({ ticker, kind, check, detail });
  };
  const missingSessions: Record<string, number> = {};
  /** Session → records spanning it / records missing it (widespread misses = calendar error, not data). */
  const spanCount: Record<string, number> = {};
  const missingBySession: Record<string, number> = {};
  const byKind: Record<string, number> = {};

  for (const t of listRatingTickers()) {
    const kind = ratingCoverageKind(t) ?? "none";
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    const r = loadRatingRecord(t);
    if (!r) {
      add(t, kind, "record_missing", "");
      continue;
    }
    const { dates, closes } = r;
    if (dates.length !== closes.length) add(t, kind, "length_mismatch", `${dates.length}/${closes.length}`);
    for (let i = 0; i < dates.length; i++) {
      if (i && dates[i]! <= dates[i - 1]!) add(t, kind, "dates_not_increasing", dates[i]!);
      if (!isUsEquitySession(dates[i]!)) add(t, kind, "non_session_date", dates[i]!);
      if (!(closes[i]! > 0) || !Number.isFinite(closes[i]!)) add(t, kind, "bad_close", dates[i]!);
      if (i && closes[i - 1]! > 0 && closes[i]! > 0) {
        const f = Math.max(closes[i]! / closes[i - 1]!, closes[i - 1]! / closes[i]!);
        if (f > JUMP_FACTOR) add(t, kind, "record_jump", `${dates[i - 1]}→${dates[i]} x${f.toFixed(2)}`);
      }
    }
    const expectedDates = dates.length ? [dates[0]!, ...sessionsBetween(dates[0]!, dates.at(-1)!)] : [];
    const have = new Set(dates);
    let missing = 0;
    for (const d of expectedDates) {
      spanCount[d] = (spanCount[d] ?? 0) + 1;
      if (!have.has(d)) {
        missing++;
        missingBySession[d] = (missingBySession[d] ?? 0) + 1;
      }
    }
    if (missing > 0) missingSessions[t] = missing;

    // Point in time: month rows use filings strictly before the month-end and lie within the prices.
    let prevMonth = "";
    for (const row of r.months) {
      const m = String(row[0]);
      if (m <= prevMonth) add(t, kind, "months_not_increasing", m);
      prevMonth = m;
      if (!isUsEquitySession(m)) add(t, kind, "month_not_session", m);
      for (const k of [4, 5] as const) {
        const f = row[k];
        if (typeof f === "string" && f >= m) add(t, kind, "filing_not_before_month_end", `${m} col${k}=${f}`);
      }
      if (dates.length && (m < dates[0]! || m > dates.at(-1)!)) add(t, kind, "month_outside_prices", m);
    }
    for (const m of Object.keys(r.pct ?? {})) if (!r.months.some((row) => String(row[0]) === m)) add(t, kind, "pct_without_row", m);

    const ov = loadRatingOverlay(t);
    if (ov?.dates.length) {
      const seamLast = dates.at(-1)!;
      if (ov.dates[0]! <= seamLast) add(t, kind, "overlay_overlaps_record", `${ov.dates[0]} <= ${seamLast}`);
      const gap = sessionsBetween(seamLast, ov.dates[0]!).length - 1;
      if (gap > 0) add(t, kind, "seam_gap", `${gap} sessions between ${seamLast} and ${ov.dates[0]}`);
      const seam = Math.max(ov.closes[0]! / closes.at(-1)!, closes.at(-1)! / ov.closes[0]!);
      if (seam > JUMP_FACTOR) add(t, kind, "seam_jump", `x${seam.toFixed(2)} at ${ov.dates[0]}`);
      for (let i = 1; i < ov.dates.length; i++) {
        if (ov.dates[i]! <= ov.dates[i - 1]!) add(t, kind, "overlay_not_increasing", ov.dates[i]!);
        if (!isUsEquitySession(ov.dates[i]!)) add(t, kind, "overlay_non_session", ov.dates[i]!);
        const f = Math.max(ov.closes[i]! / ov.closes[i - 1]!, ov.closes[i - 1]! / ov.closes[i]!);
        if (f > JUMP_FACTOR) add(t, kind, "overlay_jump", `${ov.dates[i]} x${f.toFixed(2)}`);
      }
      const ovMissing = sessionsBetween(ov.dates[0]!, ov.dates.at(-1)!).length + 1 - ov.dates.length;
      if (ovMissing > 0) add(t, kind, "overlay_missing_sessions", String(ovMissing));
    }

    // Served payload: as-of consistency (never scores a close after the data it has).
    const p = loadRatingPayload(t);
    if (!p) {
      add(t, kind, "payload_missing", "");
      continue;
    }
    const lastClose = ov?.dates.at(-1) ?? dates.at(-1)!;
    if (p.asOf.close !== lastClose) add(t, kind, "asof_close_mismatch", `${p.asOf.close} vs ${lastClose}`);
    if (p.asOf.scored && p.asOf.scored > p.asOf.close) add(t, kind, "scored_after_close", `${p.asOf.scored} > ${p.asOf.close}`);
    if (p.asOf.fundamentalsMonth > p.asOf.close) add(t, kind, "fundamentals_after_close", p.asOf.fundamentalsMonth);
    if (p.asOf.lastFiling && p.asOf.lastFiling >= p.asOf.fundamentalsMonth) add(t, kind, "filing_lookahead", `${p.asOf.lastFiling} >= ${p.asOf.fundamentalsMonth}`);
    if (p.asOf.stale !== (p.current == null || p.asOf.scored !== p.asOf.close)) {
      if (!(p.asOf.stale && p.current)) add(t, kind, "stale_flag_inconsistent", `${p.asOf.stale}/${p.asOf.scored}`);
    }
    const sd = p.series.d;
    for (let i = 1; i < sd.length; i++) if (sd[i]! <= sd[i - 1]!) add(t, kind, "series_not_increasing", sd[i]!);
    if (sd.at(-1) && sd.at(-1)! > p.asOf.close) add(t, kind, "series_after_close", sd.at(-1)!);
  }

  // Archive parity against the import manifest (row counts and flags).
  const manifest = loadRatingManifest()!;
  let rows = 0;
  let baseTrue = 0;
  let exceptional = 0;
  for (const t of listArchiveTickers()) {
    const r = loadRatingRecord(t)!;
    rows += r.months.length;
    for (const [, base, sp] of r.base) {
      if (base) baseTrue++;
      if (isExceptionalMonth(base, sp)) exceptional++;
    }
  }
  const ingested = manifest.monthlyIngests?.length ?? 0;
  const parity = {
    manifest: manifest.parity,
    recomputed: { monthRows: rows, baseTrue, exceptionalMonths: exceptional },
    monthlyIngests: ingested,
  };

  const gapTickers = Object.keys(missingSessions);
  const summary = {
    tickers: listRatingTickers().length,
    byKind,
    issueCounts: counts,
    recordsWithMissingSessions: gapTickers.length,
    widespreadMissingSessions: Object.entries(missingBySession)
      .filter(([d, n]) => n >= 0.5 * (spanCount[d] ?? 0) && (spanCount[d] ?? 0) >= 50)
      .map(([d, n]) => `${d} ${n}/${spanCount[d]}`),
    missingSessionTotals: (() => {
      const vals = Object.values(missingSessions);
      return { total: vals.reduce((s, v) => s + v, 0), recordsOver20: vals.filter((v) => v > 20).length, recordsOver100: vals.filter((v) => v > 100).length };
    })(),
    missingSessionsTop: Object.entries(missingSessions)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10),
    parity,
    sampleIssues: Object.fromEntries(Object.keys(counts).map((c) => [c, issues.filter((i) => i.check === c).slice(0, 5)])),
  };
  console.log(JSON.stringify(summary, null, 1));
  if (out) writeFileSync(out, JSON.stringify({ summary, issues, missingSessions }, null, 1));
}

main();
