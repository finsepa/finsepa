/**
 * Fetch S&P 500 / Nasdaq-100 / Dow components from EODHD into generated/universe.json (local only).
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx --env-file=.env.local scripts/finsepa-rating/fetch-universe.ts
 */
import { eodhdQuota, type ProviderCallCounter } from "@/lib/finsepa-rating/provider.server";
import { listArchiveTickers } from "@/lib/finsepa-rating/store.server";
import { refreshRatingUniverse } from "@/lib/finsepa-rating/universe.server";

async function main() {
  if (process.env.VERCEL || process.env.NODE_ENV === "production") throw new Error("local only");
  const counter: ProviderCallCounter = { calls: 0, credits: 0 };
  const { universe, kept, updated, fetchedCounts } = await refreshRatingUniverse(counter);
  const archive = new Set(listArchiveTickers());
  const missing = universe.members.filter((m) => !archive.has(m.ticker)).map((m) => m.ticker);
  console.log(
    JSON.stringify({
      fetchedCounts,
      updated,
      kept,
      unique: universe.members.length,
      inArchive: universe.members.length - missing.length,
      missingCount: missing.length,
      missing,
      calls: counter.calls,
      credits: counter.credits,
      quota: await eodhdQuota(),
    }),
  );
}

main().catch((e) => {
  console.error("fetch-universe failed:", e instanceof Error ? e.message : "error");
  process.exit(1);
});
