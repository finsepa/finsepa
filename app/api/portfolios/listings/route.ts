import type { User } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import { getSubscriptionGateContext } from "@/lib/account/subscription-gate";
import { avatarUrlFromUser, displayNameFromUser } from "@/lib/auth/user-display";
import { CACHE_CONTROL_PRIVATE_NO_STORE } from "@/lib/data/cache-policy";
import {
  loadPublicListingBooks,
  PublicListingSourceUnavailableError,
  publicListingPayload,
} from "@/lib/portfolio/public-listing-live-source.server";
import { sanitizePublicListingSnapshot } from "@/lib/portfolio/public-listing-snapshot";
import { requireAuthUserFromRequest, AuthRequiredError } from "@/lib/watchlist/api-auth";
import { getSupabaseClientForRequest } from "@/lib/supabase/request-client";

const NUMERIC_METRIC_KEYS = [
  "valueUsd",
  "totalProfitUsd",
  "totalProfitPct",
  "spyReturnPct",
  "dividendsYieldPct",
  "holdingCount",
  "returnsAthPct",
  "timeWeightedReturnPct",
  /** Trailing 1Y Modified Dietz % (Retail directory / Managers parity). */
  "return1YPct",
] as const;

const NO_STORE = { "Cache-Control": CACHE_CONTROL_PRIVATE_NO_STORE };

/** Persists allowed keys only for `metrics` jsonb (numbers + owner + top symbols). */
function sanitizeMetrics(input: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!input || typeof input !== "object") return out;
  const o = input as Record<string, unknown>;
  for (const k of NUMERIC_METRIC_KEYS) {
    const v = o[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }

  const rawSyms = o.topSymbols;
  if (Array.isArray(rawSyms)) {
    const top = rawSyms
      .filter((x): x is string => typeof x === "string")
      .map((s) => s.trim().toUpperCase().slice(0, 24))
      .filter(Boolean)
      .slice(0, 5);
    if (top.length) out.topSymbols = top;
  }

  const ownerDisplayName = typeof o.ownerDisplayName === "string" ? o.ownerDisplayName.trim().slice(0, 120) : "";
  if (ownerDisplayName) out.ownerDisplayName = ownerDisplayName;
  const ownerAvatarUrl = typeof o.ownerAvatarUrl === "string" ? o.ownerAvatarUrl.trim() : "";
  if (ownerAvatarUrl && /^https?:\/\//i.test(ownerAvatarUrl) && ownerAvatarUrl.length <= 2000) {
    out.ownerAvatarUrl = ownerAvatarUrl;
  }

  const snapshot = sanitizePublicListingSnapshot(o.snapshot);
  if (snapshot) out.snapshot = snapshot;

  return out;
}

/** Owner identity always comes from the session user (not the client payload). */
function ownerFieldsForListingMetrics(user: User): { ownerDisplayName: string; ownerAvatarUrl?: string } {
  const ownerDisplayName =
    displayNameFromUser(user) ?? user.email?.split("@")[0]?.trim() ?? "Member";
  const url = avatarUrlFromUser(user);
  const ownerAvatarUrl =
    url && /^https?:\/\//i.test(url) && url.length <= 2000 ? url : undefined;
  return ownerAvatarUrl ? { ownerDisplayName, ownerAvatarUrl } : { ownerDisplayName };
}

/** Community directory: every shared portfolio, read from the owner's current ledger.
 * Revoked (Private/deleted/demo) and unverifiable (malformed workspace) listings are omitted;
 * 503 when sources cannot be read at all (never stored copies).
 * Auth: Bearer or cookie via `requireAuthUserFromRequest` (native iOS clients).
 */
export async function GET(request: Request) {
  try {
    await requireAuthUserFromRequest(request);

    const entries = await loadPublicListingBooks({});
    const listings = (
      await Promise.all(
        entries.map(async ({ row, book }) => {
          if (book.status !== "live") return null;
          const payload: Partial<Awaited<ReturnType<typeof publicListingPayload>>> =
            await publicListingPayload(row, book, { includeSnapshotInMetrics: true });
          delete payload.holdings;
          return { ...payload, metricsReady: true };
        }),
      )
    )
      .filter((x) => x != null)
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

    return NextResponse.json({ listings }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (e instanceof PublicListingSourceUnavailableError) {
      console.error("[portfolios/listings GET]", e.message);
      return NextResponse.json(
        { listings: [] as const, warning: "source_unavailable" as const, code: "SOURCE_UNAVAILABLE" },
        { status: 503, headers: { ...NO_STORE, "Retry-After": "30" } },
      );
    }
    const message = e instanceof Error ? e.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE });
  }
}

type PutBody = {
  portfolioId?: unknown;
  publish?: unknown;
  displayName?: unknown;
  metrics?: unknown;
};

/** Publish or unpublish the current user's portfolio snapshot. */
export async function PUT(request: Request) {
  try {
    const user = await requireAuthUserFromRequest(request);
    const supabase = await getSupabaseClientForRequest(request);

    let body: PutBody;
    try {
      body = (await request.json()) as PutBody;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const portfolioId = typeof body.portfolioId === "string" ? body.portfolioId.trim() : "";
    if (!portfolioId) {
      return NextResponse.json({ error: "portfolioId is required." }, { status: 400 });
    }

    const publish = body.publish === true;

    if (publish) {
      const gate = await getSubscriptionGateContext(supabase, user.id);
      if (!gate.canPublishPublicPortfolio) {
        return NextResponse.json(
          {
            error: "Public portfolios are available on Pro only.",
            code: "FREE_PLAN",
          },
          { status: 403 },
        );
      }
    }

    if (!publish) {
      const { error } = await supabase
        .from("public_portfolio_listings")
        .delete()
        .eq("user_id", user.id)
        .eq("portfolio_id", portfolioId);

      if (error) {
        console.error("[portfolios/listings PUT delete]", error.message);
        return NextResponse.json({ ok: false, warning: "db_unavailable" as const });
      }
      return NextResponse.json({ ok: true });
    }

    const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    if (!displayName) {
      return NextResponse.json({ error: "displayName is required when publish is true." }, { status: 400 });
    }

    const metrics = sanitizeMetrics({
      ...(body.metrics && typeof body.metrics === "object" ? (body.metrics as Record<string, unknown>) : {}),
      ...ownerFieldsForListingMetrics(user),
    });
    const now = new Date().toISOString();

    const { error } = await supabase.from("public_portfolio_listings").upsert(
      {
        user_id: user.id,
        portfolio_id: portfolioId,
        display_name: displayName,
        metrics,
        updated_at: now,
      },
      { onConflict: "user_id,portfolio_id" },
    );

    if (error) {
      console.error("[portfolios/listings PUT upsert]", error.message);
      return NextResponse.json({ ok: false, warning: "db_unavailable" as const });
    }

    return NextResponse.json({ ok: true, updatedAt: now });
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const message = e instanceof Error ? e.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
