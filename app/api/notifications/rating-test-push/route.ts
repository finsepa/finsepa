import crypto from "node:crypto";

import { NextResponse } from "next/server";

import { pickProcessEnv } from "@/lib/env/pick-process-env";
import { RATING_TEST_CONFIRM, runRatingTestPush } from "@/lib/notifications/rating-test-push";
import { ratingTestPushDeps } from "@/lib/notifications/rating-test-push.server";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

function authorize(request: Request): boolean {
  const secret = pickProcessEnv("CRON_SECRET");
  if (!secret) return false;
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/**
 * Operator check: one GOOGL Rating test push to the fixed main Pro account's single exclusive
 * production iOS device. Dry run unless the body is `{"mode":"send","confirm":RATING_TEST_CONFIRM}`.
 * Responses carry counts, route and APNs status only (no ids, tokens or emails).
 */
export async function POST(request: Request) {
  if (!authorize(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });

  let body: { mode?: unknown; confirm?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    // empty body: dry run
  }
  const send = body.mode === "send" && body.confirm === RATING_TEST_CONFIRM;
  if (body.mode === "send" && !send) {
    return NextResponse.json({ error: "confirmation_required" }, { status: 400, headers: NO_STORE });
  }

  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "no_supabase_admin" }, { status: 500, headers: NO_STORE });

  try {
    const result = await runRatingTestPush(ratingTestPushDeps(admin), { send });
    const at = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dubai",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date());
    return NextResponse.json({ ...result, at: `${at} (Dubai)` }, { headers: NO_STORE });
  } catch (e) {
    const code = e instanceof Error && /^[a-z_]+$/.test(e.message) ? e.message : "failed";
    return NextResponse.json({ error: code }, { status: 500, headers: NO_STORE });
  }
}
