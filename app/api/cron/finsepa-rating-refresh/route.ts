import { NextResponse } from "next/server";

import { pickProcessEnv } from "@/lib/env/pick-process-env";
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { runRatingCatchUp } from "@/lib/finsepa-rating/refresh-runner.server";
import { runStorageCloseRefresh } from "@/lib/finsepa-rating/storage-jobs.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorizeCron(request: Request): boolean {
  const secret = pickProcessEnv("CRON_SECRET");
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/**
 * Finsepa Rating daily close catch-up (idempotent; hourly). Bulk EOD closes (~100 credits per
 * session) with a bounded per-ticker fallback; no provider call when every ticker is current.
 * Responds with counts only.
 */
export async function GET(request: Request) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const headers = { "Cache-Control": "no-store" };
  if (ratingStorageMode() !== "supabase") {
    const out = await runRatingCatchUp({ trigger: "cron" });
    return NextResponse.json({ status: out.status, ...(out.status === "ran" ? { summary: out.summary } : {}) }, { headers });
  }
  const job = await runStorageCloseRefresh();
  if (job.status !== "done") return NextResponse.json(job, { headers });
  const out = job.outcome;
  const body = { status: out.status, pushed: job.pushed, ms: job.ms, ...(out.status === "ran" ? { summary: out.summary } : {}) };
  console.info(`[finsepa-rating] cron refresh ${JSON.stringify(body)}`);
  return NextResponse.json(body, { headers });
}

export async function POST(request: Request) {
  return GET(request);
}
