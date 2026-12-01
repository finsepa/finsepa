import { NextResponse } from "next/server";

import { adminHealthSlugMatches, hasValidAdminHealthSession } from "@/lib/admin-health/auth";
import { isAdminHealthConfigured } from "@/lib/admin-health/env";
import { getYahooMetricsSnapshot } from "@/lib/market/yahoo-metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ slug: string }> };

async function authorizeOps(slug: string): Promise<boolean> {
  if (!isAdminHealthConfigured()) return false;
  if (!adminHealthSlugMatches(slug)) return false;
  return hasValidAdminHealthSession(slug);
}

/**
 * Process-local Yahoo chart HTTP metrics for this serverless instance.
 * Note: each Vercel instance has its own counters — sample a few invocations.
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!(await authorizeOps(slug))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    mode: "yahoo-metrics",
    note: "Counters are per Node/serverless instance (not global). Reload a few times to sample.",
    metrics: getYahooMetricsSnapshot(),
  });
}
