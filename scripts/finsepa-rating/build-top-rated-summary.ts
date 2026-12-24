/**
 * Builds `index/top-rated.json` (Explore → Top rated stocks) from the persisted ratings in the local
 * data dir: the served payload's confirmed score per covered stock, kept only when it is current
 * (not stale, scored at its latest close) and at least Buy. Read-only over ratings; no provider
 * calls (network is blocked for the run), no generation, no storage push. Manual / on demand.
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" FINSEPA_RATING_STORAGE=local \
 *     npx tsx scripts/finsepa-rating/build-top-rated-summary.ts [--out file]
 */
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { listRatingTickers, loadRatingPayload } from "@/lib/finsepa-rating/store.server";
import { selectTopRated, summarizeRatingPayload, TOP_RATED_BUY_MIN, type TopRatedSummary } from "@/lib/finsepa-rating/top-rated";
import { topRatedSummaryFile, writeTopRatedSummary } from "@/lib/finsepa-rating/top-rated.server";

let blockedFetches = 0;
globalThis.fetch = (async () => {
  blockedFetches++;
  throw new Error("network disabled for build-top-rated-summary");
}) as typeof fetch;

function main() {
  if (ratingStorageMode() !== "local") throw new Error("build-top-rated-summary runs against the local data dir only");
  const argOut = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : undefined;
  const start = Date.now();
  const tickers = listRatingTickers();
  const rows: TopRatedSummary["rows"] = {};
  let unrated = 0;
  let stale = 0;
  for (const t of tickers) {
    const payload = loadRatingPayload(t);
    if (!payload?.current) unrated++;
    else if (payload.asOf.stale || payload.asOf.scored !== payload.asOf.close) stale++;
    const row = summarizeRatingPayload(payload);
    if (row) rows[t] = row;
  }
  const summary: TopRatedSummary = { version: 1, builtAt: new Date().toISOString(), minScore: TOP_RATED_BUY_MIN, rows };
  const out = argOut ?? topRatedSummaryFile();
  writeTopRatedSummary(summary, out);
  const top = selectTopRated(summary);
  console.log(
    JSON.stringify({
      out,
      covered: tickers.length,
      stored: Object.keys(rows).length,
      unrated,
      stale,
      strongBuy: top.filter((i) => i.zone === "excellent").length,
      served: top.length,
      bytes: JSON.stringify(summary).length,
      ms: Date.now() - start,
      blockedFetches,
    }),
  );
  if (blockedFetches) process.exitCode = 1;
}

main();
