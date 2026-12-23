import { timingSafeEqual } from "node:crypto";

import { isRatingDevHarnessEnabled } from "@/lib/finsepa-rating/dev-harness";
import { LOCAL_TICK_HEADER, isLocalRatingSchedulerEnabled, localSchedulerToken } from "@/lib/finsepa-rating/local-scheduler";
import { localTickLoadedAt, runLocalRatingTick } from "@/lib/finsepa-rating/local-tick.server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "cache-control": "private, no-store" };

/** Dev scheduler tick (called only by this process's own scheduler; per-process token). */
export async function POST(request: Request) {
  const token = localSchedulerToken();
  const given = Buffer.from(request.headers.get(LOCAL_TICK_HEADER) ?? "");
  if (
    !isLocalRatingSchedulerEnabled() ||
    !isRatingDevHarnessEnabled(request.headers.get("host")) ||
    !token ||
    given.length !== Buffer.byteLength(token) ||
    !timingSafeEqual(given, Buffer.from(token))
  ) {
    return new Response("Not found", { status: 404, headers: NO_STORE });
  }
  const body = (await request.json().catch(() => ({}))) as { lastStatus?: unknown };
  const status = await runLocalRatingTick(typeof body.lastStatus === "string" ? body.lastStatus : "");
  return Response.json({ status, codeLoadedAt: localTickLoadedAt() }, { headers: NO_STORE });
}
