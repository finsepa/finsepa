/**
 * Local close backfill / catch-up for Finsepa Rating overlays (same code path as the dev scheduler).
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx --env-file=.env.local \
 *     scripts/finsepa-rating/refresh-closes.ts [--tickers ADBE,MSFT] [--max-calls 600] [--concurrency 4]
 *
 * Refuses to run against Vercel/production env. Prints counts only.
 */
import { runRatingCatchUp } from "@/lib/finsepa-rating/refresh-runner.server";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (process.env.VERCEL || process.env.NODE_ENV === "production") {
    console.error("refusing to run: production environment");
    process.exit(2);
  }
  const tickers = arg("tickers")?.split(",").map((t) => t.trim().toUpperCase()).filter(Boolean);
  const out = await runRatingCatchUp({
    trigger: "cli",
    tickers,
    maxCalls: arg("max-calls") ? Number(arg("max-calls")) : undefined,
    concurrency: arg("concurrency") ? Number(arg("concurrency")) : undefined,
  });
  if (out.status !== "ran") {
    console.log(JSON.stringify(out));
    return;
  }
  const errors = out.results.filter((r) => r.status === "error" || r.note).map((r) => ({ t: r.ticker, s: r.status, last: r.lastClose, note: r.note }));
  console.log(JSON.stringify({ summary: out.summary, flagged: errors }));
}

main().catch((e) => {
  console.error("refresh failed:", e instanceof Error ? e.name : "error");
  process.exit(1);
});
