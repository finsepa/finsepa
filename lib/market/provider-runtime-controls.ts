import "server-only";

import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Runtime provider kill switches stored in existing `market_snapshot` (service role).
 * When config cannot be verified, upstream defaults to DISABLED (safe).
 */

export const PROVIDER_RUNTIME_CONTROLS_KEY = "runtime_provider_controls";
export const PROVIDER_RUNTIME_CONTROLS_SEGMENT = "runtime";

export type ProviderRuntimeControls = {
  /** When false, Finsepa must not call Yahoo chart HTTP. */
  yahooUpstreamEnabled: boolean;
  /** When false, Finsepa must not call Tiingo 24x5 HTTP. */
  tiingoUpstreamEnabled: boolean;
  updatedAt: string | null;
  source: "supabase" | "default_safe_disabled" | "default_missing_row_enabled";
};

type StoredPayload = {
  yahooUpstreamEnabled?: boolean;
  tiingoUpstreamEnabled?: boolean;
  updatedAt?: string;
};

const PROCESS_TTL_MS = 15_000;

let cached: { atMs: number; value: ProviderRuntimeControls } | null = null;

function safeDisabled(reason: ProviderRuntimeControls["source"]): ProviderRuntimeControls {
  return {
    yahooUpstreamEnabled: false,
    tiingoUpstreamEnabled: false,
    updatedAt: null,
    source: reason,
  };
}

function parseRow(data: unknown): ProviderRuntimeControls | null {
  if (!data || typeof data !== "object") return null;
  const row = data as StoredPayload;
  // Backward compatible: older rows only had yahooUpstreamEnabled.
  if (typeof row.yahooUpstreamEnabled !== "boolean") return null;
  return {
    yahooUpstreamEnabled: row.yahooUpstreamEnabled,
    tiingoUpstreamEnabled:
      typeof row.tiingoUpstreamEnabled === "boolean" ? row.tiingoUpstreamEnabled : true,
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : null,
    source: "supabase",
  };
}

/**
 * Read kill switches. Cache ~15s per instance.
 * - Supabase client missing / query error → safe disabled
 * - Row missing after successful read → enabled (explicit opt-in kill only)
 */
export async function getProviderRuntimeControls(): Promise<ProviderRuntimeControls> {
  const now = Date.now();
  if (cached && now - cached.atMs < PROCESS_TTL_MS) return cached.value;

  if (process.env.NODE_ENV === "test") {
    const value: ProviderRuntimeControls = {
      yahooUpstreamEnabled: true,
      tiingoUpstreamEnabled: true,
      updatedAt: null,
      source: "default_missing_row_enabled",
    };
    cached = { atMs: now, value };
    return value;
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    const value = safeDisabled("default_safe_disabled");
    cached = { atMs: now, value };
    return value;
  }

  try {
    const { data, error } = await admin
      .from("market_snapshot")
      .select("data")
      .eq("key", PROVIDER_RUNTIME_CONTROLS_KEY)
      .maybeSingle();

    if (error) {
      const value = safeDisabled("default_safe_disabled");
      cached = { atMs: now, value };
      return value;
    }

    if (!data?.data) {
      const value: ProviderRuntimeControls = {
        yahooUpstreamEnabled: true,
        tiingoUpstreamEnabled: true,
        updatedAt: null,
        source: "default_missing_row_enabled",
      };
      cached = { atMs: now, value };
      return value;
    }

    const parsed = parseRow(data.data);
    const value = parsed ?? safeDisabled("default_safe_disabled");
    cached = { atMs: now, value };
    return value;
  } catch {
    const value = safeDisabled("default_safe_disabled");
    cached = { atMs: now, value };
    return value;
  }
}

export async function isYahooUpstreamEnabled(): Promise<boolean> {
  const c = await getProviderRuntimeControls();
  return c.yahooUpstreamEnabled;
}

export async function isTiingoUpstreamEnabled(): Promise<boolean> {
  const c = await getProviderRuntimeControls();
  return c.tiingoUpstreamEnabled;
}

/** Admin write — clears process cache. Partial updates allowed. */
export async function setProviderRuntimeControls(input: {
  yahooUpstreamEnabled?: boolean;
  tiingoUpstreamEnabled?: boolean;
}): Promise<ProviderRuntimeControls> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    throw new Error("supabase_admin_unavailable");
  }

  const current = await getProviderRuntimeControls();
  const yahooUpstreamEnabled =
    typeof input.yahooUpstreamEnabled === "boolean"
      ? input.yahooUpstreamEnabled
      : current.yahooUpstreamEnabled;
  const tiingoUpstreamEnabled =
    typeof input.tiingoUpstreamEnabled === "boolean"
      ? input.tiingoUpstreamEnabled
      : current.tiingoUpstreamEnabled;

  const updatedAt = new Date().toISOString();
  const payload: StoredPayload = {
    yahooUpstreamEnabled,
    tiingoUpstreamEnabled,
    updatedAt,
  };

  const { error } = await admin.from("market_snapshot").upsert(
    {
      key: PROVIDER_RUNTIME_CONTROLS_KEY,
      segment: PROVIDER_RUNTIME_CONTROLS_SEGMENT,
      data: payload,
      updated_at: updatedAt,
    },
    { onConflict: "key" },
  );

  if (error) throw new Error(error.message);

  const value: ProviderRuntimeControls = {
    yahooUpstreamEnabled,
    tiingoUpstreamEnabled,
    updatedAt,
    source: "supabase",
  };
  cached = { atMs: Date.now(), value };
  return value;
}

/** Test helper */
export function clearProviderRuntimeControlsCacheForTests(): void {
  cached = null;
}
