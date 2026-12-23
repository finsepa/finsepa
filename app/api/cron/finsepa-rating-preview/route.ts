import { NextResponse } from "next/server";

import { pickProcessEnv } from "@/lib/env/pick-process-env";
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { runStoragePreviewGeneration } from "@/lib/finsepa-rating/storage-jobs.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Leave time to push results to storage before the function limit. */
const WORK_MS = 220_000;

function authorizeCron(request: Request): boolean {
  const secret = pickProcessEnv("CRON_SECRET");
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/**
 * Finsepa Rating Preview generation (idempotent; hourly): new index members, month-end regeneration
 * and archive rollover within the per-run / per-day credit caps and quota headroom. No provider call
 * when nothing is pending. Production storage only; responds with counts only.
 */
export async function GET(request: Request) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const headers = { "Cache-Control": "no-store" };
  if (ratingStorageMode() !== "supabase") return NextResponse.json({ status: "storage_disabled" }, { headers });
  const job = await runStoragePreviewGeneration(new Date(), Date.now() + WORK_MS);
  if (job.status !== "done") return NextResponse.json(job, { headers });
  const out = job.outcome;
  const body = {
    status: out.status,
    pushed: job.pushed,
    ms: job.ms,
    ...(out.status === "ran" ? { summary: out.summary } : out.status === "skipped" ? { reason: out.reason } : {}),
  };
  console.info(`[finsepa-rating] cron preview ${JSON.stringify(body)}`);
  return NextResponse.json(body, { headers });
}

export async function POST(request: Request) {
  return GET(request);
}
