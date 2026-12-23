/**
 * Local Preview generation for index members outside the archive (+ RACE, + Pro requests).
 * Bounded by --max-credits (default 450), the daily cap and the plan's remaining quota.
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx --env-file=.env.local \
 *     scripts/finsepa-rating/generate-preview.ts [--tickers RACE,V [--force]] [--max-credits 450] [--universe auto|force|never]
 */
import { appendFileSync } from "node:fs";

import { runPreviewGeneration } from "@/lib/finsepa-rating/preview-runner.server";
import { eodhdQuota } from "@/lib/finsepa-rating/provider.server";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (process.env.VERCEL || process.env.NODE_ENV === "production") throw new Error("local only");
  const log = flag("log");
  const before = await eodhdQuota();
  const outcome = await runPreviewGeneration({
    trigger: "cli",
    tickers: flag("tickers")?.split(",").map((t) => t.trim()).filter(Boolean),
    maxCredits: flag("max-credits") ? Number(flag("max-credits")) : undefined,
    force: process.argv.includes("--force"),
    refreshUniverse: (flag("universe") as "auto" | "force" | "never" | undefined) ?? "auto",
  });
  const after = await eodhdQuota();
  const line = JSON.stringify({
    at: new Date().toISOString(),
    status: outcome.status,
    ...(outcome.status === "ran"
      ? {
          summary: outcome.summary,
          generated: outcome.results.filter((r) => r.status === "generated").map((r) => (r.note ? `${r.ticker}(${r.note})` : r.ticker)),
          failed: outcome.results.filter((r) => r.status === "failed").map((r) => `${r.ticker}:${r.note}`),
        }
      : outcome),
    quotaUsed: { before: before?.used ?? null, after: after?.used ?? null, limit: after?.limit ?? null },
  });
  console.log(line);
  if (log) appendFileSync(log, `preview generation: ${line}\n`);
}

main().catch((e) => {
  console.error("generate-preview failed:", e instanceof Error ? e.message : "error");
  process.exit(1);
});
