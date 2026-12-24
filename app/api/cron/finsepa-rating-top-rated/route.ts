import { NextResponse } from "next/server";

import { pickProcessEnv } from "@/lib/env/pick-process-env";
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { runStorageTopRatedRefresh } from "@/lib/finsepa-rating/storage-jobs.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Leave time to push the summary / progress to storage before the function limit. */
const WORK_MS = 200_000;

function authorizeCron(request: Request): boolean {
  const secret = pickProcessEnv("CRON_SECRET");
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/**
 * Explore → Top rated summary (idempotent; hourly, after the close refresh): rebuilds
 * `index/top-rated.json` once per completed session from stored ratings, resuming across runs.
 * No provider call; one small storage read when the summary is current. Responds with counts only.
 */
export async function GET(request: Request) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const headers = { "Cache-Control": "no-store" };
  if (ratingStorageMode() !== "supabase") return NextResponse.json({ status: "storage_disabled" }, { headers });
  const job = await runStorageTopRatedRefresh(new Date(), Date.now() + WORK_MS);
  if (job.status !== "done") return NextResponse.json(job, { headers });
  const body = { ...job.outcome, pushed: job.pushed, ms: job.ms };
  console.info(`[finsepa-rating] cron top-rated ${JSON.stringify(body)}`);
  return NextResponse.json(body, { headers });
}

export async function POST(request: Request) {
  return GET(request);
}
