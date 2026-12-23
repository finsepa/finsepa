import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { pickProcessEnv } from "@/lib/env/pick-process-env";
import { runRatingAlerts } from "@/lib/finsepa-rating/alerts.server";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorizeCron(request: Request): boolean {
  const secret = pickProcessEnv("CRON_SECRET");
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/** Sending needs an explicit opt-in per deployment; otherwise every run is a dry run. */
function sendEnabled(): boolean {
  return pickProcessEnv("FINSEPA_RATING_ALERTS_SEND")?.trim() === "1";
}

/**
 * Finsepa Rating alerts for watchlist stocks after the latest completed close (hourly, idempotent).
 * Dry run (`?dryRun=1`, or whenever sending is not enabled): prepares and counts only — nothing is
 * stored or pushed. Responds with counts only.
 */
export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "admin_unavailable" }, { status: 503 });
  const dryRun = request.nextUrl.searchParams.get("dryRun") === "1" || !sendEnabled();
  try {
    const result = await runRatingAlerts(admin, { dryRun });
    if (!dryRun) console.info(`[finsepa-rating] cron alerts ${JSON.stringify({ ...result, sampleEvents: undefined })}`);
    return NextResponse.json({ sendEnabled: sendEnabled(), ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    const message = e instanceof Error ? e.message : "rating_alerts_failed";
    console.error("[cron/finsepa-rating-alerts]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
