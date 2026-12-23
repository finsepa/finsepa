import "server-only";

import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { loadRatingWriter, ratingStorageConfigured } from "@/lib/finsepa-rating/object-store.server";
import { runPreviewGeneration } from "@/lib/finsepa-rating/preview-runner.server";
import { runRatingCatchUp } from "@/lib/finsepa-rating/refresh-runner.server";

/** When this module instance (and the rating code bundled with it) was evaluated. */
const LOADED_AT = Date.now();

/** Newest rating source edited after this instance loaded, or null (dev only; tests excluded). */
export function ratingSourceChangedAfterLoad(loadedAt = LOADED_AT, root = process.cwd()): string | null {
  const dir = path.join(root, "lib", "finsepa-rating");
  let newest: { file: string; mtime: number } | null = null;
  try {
    for (const f of readdirSync(dir)) {
      if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) continue;
      const mtime = statSync(path.join(dir, f)).mtimeMs;
      if (mtime > loadedAt && (!newest || mtime > newest.mtime)) newest = { file: f, mtime };
    }
  } catch {
    return null;
  }
  return newest?.file ?? null;
}

export const localTickLoadedAt = () => new Date(LOADED_AT).toISOString();

/**
 * One dev scheduler tick: close catch-up, then Preview generation. Logs counts only.
 * `refuseStale` is for the instrumentation fallback, which `next dev` never reloads.
 */
export async function runLocalRatingTick(lastStatus: string, opts: { refuseStale?: boolean } = {}): Promise<string> {
  const changed = opts.refuseStale ? ratingSourceChangedAfterLoad() : null;
  if (changed) {
    console.warn(`[finsepa-rating] scheduler skipped: ${changed} changed after this code loaded (restart dev server)`);
    return "stale_code";
  }
  // One EODHD account: once production runs the scheduled jobs, the dev scheduler never spends.
  if (ratingStorageConfigured()) {
    const writer = await loadRatingWriter().catch(() => ({ writer: "unknown" as const }));
    if (writer?.writer !== "local") {
      if (lastStatus !== "production_writer") console.info(`[finsepa-rating] scheduler standing down: writer=${writer?.writer ?? "unset"}`);
      return "production_writer";
    }
  }
  const loaded = localTickLoadedAt();
  const out = await runRatingCatchUp({ trigger: "dev-scheduler", maxCalls: 600, concurrency: 4 });
  if (out.status === "ran") {
    const s = out.summary;
    console.info(
      `[finsepa-rating] catch-up target=${s.target} updated=${s.updated} unchanged=${s.unchanged} errors=${s.errors} calls=${s.providerCalls}` +
        ` bulkCalls=${s.bulkCalls ?? 0} bulkCredits=${s.bulkCredits ?? 0} fallback=${s.fallbackCalls ?? 0}${s.aborted ? ` aborted=${s.aborted}` : ""} code=${loaded}`,
    );
  }
  const gen = await runPreviewGeneration({ trigger: "dev-scheduler" });
  if (gen.status === "ran") {
    const s = gen.summary;
    console.info(
      `[finsepa-rating] preview month=${s.target.monthEnd} generated=${s.generated} failed=${s.failed} deferred=${s.deferred} credits=${s.credits}${s.universe.refreshed ? ` universe=${s.universe.members}` : ""} code=${loaded}`,
    );
  }
  const status = `${out.status}/${gen.status}${gen.status === "skipped" ? `:${gen.reason}` : ""}`;
  if (status !== lastStatus && (out.status !== "ran" || gen.status !== "ran")) console.info(`[finsepa-rating] scheduler ${status} code=${loaded}`);
  return status;
}
