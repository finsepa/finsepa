import { NextResponse } from "next/server";

import { pickProcessEnv } from "@/lib/env/pick-process-env";
import { prepareRatingAlertsDryRun } from "@/lib/finsepa-rating/alerts.server";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorizeCron(request: Request): boolean {
  const secret = pickProcessEnv("CRON_SECRET");
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/** Prepares Finsepa Rating alerts for followed stocks. Dry run only: nothing is stored or sent. */
export async function GET(request: Request) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "admin_unavailable" }, { status: 503 });
  const result = await prepareRatingAlertsDryRun(admin);
  return NextResponse.json({ dryRun: true, ...result }, { headers: { "Cache-Control": "no-store" } });
}
