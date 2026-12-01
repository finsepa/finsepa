import { NextResponse } from "next/server";

import { adminHealthSlugMatches, hasValidAdminHealthSession } from "@/lib/admin-health/auth";
import { isAdminHealthConfigured } from "@/lib/admin-health/env";
import {
  getProviderRuntimeControls,
  setProviderRuntimeControls,
} from "@/lib/market/provider-runtime-controls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ slug: string }> };

async function authorizeOps(slug: string): Promise<boolean> {
  if (!isAdminHealthConfigured()) return false;
  if (!adminHealthSlugMatches(slug)) return false;
  return hasValidAdminHealthSession(slug);
}

/** Read Yahoo / Tiingo upstream kill switches (ops auth). */
export async function GET(_request: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!(await authorizeOps(slug))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const controls = await getProviderRuntimeControls();
  return NextResponse.json({ mode: "provider-controls", controls });
}

/** Update Yahoo / Tiingo upstream kill switches (ops auth). Partial updates allowed. */
export async function PUT(request: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!(await authorizeOps(slug))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const obj = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const yahooUpstreamEnabled =
    obj && typeof obj.yahooUpstreamEnabled === "boolean" ? obj.yahooUpstreamEnabled : undefined;
  const tiingoUpstreamEnabled =
    obj && typeof obj.tiingoUpstreamEnabled === "boolean" ? obj.tiingoUpstreamEnabled : undefined;

  if (yahooUpstreamEnabled === undefined && tiingoUpstreamEnabled === undefined) {
    return NextResponse.json(
      { error: "yahooUpstreamEnabled_or_tiingoUpstreamEnabled_required" },
      { status: 400 },
    );
  }

  try {
    const controls = await setProviderRuntimeControls({
      yahooUpstreamEnabled,
      tiingoUpstreamEnabled,
    });
    return NextResponse.json({ mode: "provider-controls", controls });
  } catch (e) {
    const message = e instanceof Error ? e.message : "update_failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
