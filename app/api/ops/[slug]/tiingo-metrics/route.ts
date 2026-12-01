import { NextResponse } from "next/server";

import { adminHealthSlugMatches, hasValidAdminHealthSession } from "@/lib/admin-health/auth";
import { isAdminHealthConfigured } from "@/lib/admin-health/env";
import { getTiingoMetricsSnapshot } from "@/lib/market/tiingo-metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ slug: string }> };

async function authorizeOps(slug: string): Promise<boolean> {
  if (!isAdminHealthConfigured()) return false;
  if (!adminHealthSlugMatches(slug)) return false;
  return hasValidAdminHealthSession(slug);
}

/**
 * Process-local Tiingo 24x5 metrics for this serverless instance.
 * Counters include batch efficiency and approximate inbound bytes.
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!(await authorizeOps(slug))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    mode: "tiingo-metrics",
    note: "Counters are per Node/serverless instance (not global). Reload a few times to sample.",
    metrics: getTiingoMetricsSnapshot(),
  });
}
