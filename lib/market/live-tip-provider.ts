/**
 * Client-safe tip provider resolution (no server-only imports).
 * Used by chart gates shared with Client Components.
 */
import { stockFeelTestApproach } from "@/lib/market/stock-feel-test-aliases";

export type LiveTipProvider = "yahoo" | "massive" | "tiingo";

function parseLiveTipProviderRaw(raw: string | undefined): LiveTipProvider | null {
  const v = raw?.trim().toLowerCase();
  if (v === "massive" || v === "tiingo" || v === "yahoo") return v;
  return null;
}

export type LiveTipProviderEnvResolution = {
  provider: LiveTipProvider;
  publicEnv: LiveTipProvider | null;
  serverEnv: LiveTipProvider | null;
  /** True when both env vars are set and disagree. */
  mismatch: boolean;
  /** True when only one side is set — client/server gates may diverge after build. */
  partial: boolean;
};

/**
 * MDA-022: client bundles only see `NEXT_PUBLIC_*`. Server may also set `LIVE_TIP_PROVIDER`.
 * When both are set they must match — otherwise chart forming gates (client) disagree with
 * tip resolution (server). Prefer the public value when both exist so client/server gates align;
 * fall back to the server-only var when the public one is unset (server scripts / cron).
 *
 * Production Tiingo requires BOTH:
 *   LIVE_TIP_PROVIDER=tiingo
 *   NEXT_PUBLIC_LIVE_TIP_PROVIDER=tiingo
 * Default remains `yahoo` when neither is set.
 */
export function inspectLiveTipProviderEnv(): LiveTipProviderEnvResolution {
  const publicEnv = parseLiveTipProviderRaw(process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER);
  const serverEnv = parseLiveTipProviderRaw(process.env.LIVE_TIP_PROVIDER);
  const mismatch = Boolean(publicEnv && serverEnv && publicEnv !== serverEnv);
  const partial = Boolean((publicEnv && !serverEnv) || (!publicEnv && serverEnv));
  return {
    provider: publicEnv ?? serverEnv ?? "yahoo",
    publicEnv,
    serverEnv,
    mismatch,
    partial,
  };
}

let warnedTipEnvKey: string | null = null;

function warnLiveTipProviderEnvOnce(info: LiveTipProviderEnvResolution): void {
  if (!info.mismatch && !info.partial) return;
  const key = `${info.serverEnv ?? "-"}|${info.publicEnv ?? "-"}|${info.provider}`;
  if (warnedTipEnvKey === key) return;
  warnedTipEnvKey = key;
  if (info.mismatch) {
    console.warn(
      `[live-tip] MDA-022 env mismatch: LIVE_TIP_PROVIDER=${info.serverEnv} NEXT_PUBLIC_LIVE_TIP_PROVIDER=${info.publicEnv}; using ${info.provider} for gate parity`,
    );
  } else if (info.partial) {
    console.warn(
      `[live-tip] MDA-022 partial tip env: LIVE_TIP_PROVIDER=${info.serverEnv ?? "(unset)"} NEXT_PUBLIC_LIVE_TIP_PROVIDER=${info.publicEnv ?? "(unset)"}; resolved=${info.provider}. Set both to the same value for client/server parity.`,
    );
  }
}

export function resolveLiveTipProviderEnv(): LiveTipProvider {
  const info = inspectLiveTipProviderEnv();
  warnLiveTipProviderEnvOnce(info);
  return info.provider;
}

/**
 * Global tip provider for allowlisted / `*` live equities.
 * Feel-test aliases still win per-route.
 * `LIVE_TIP_PROVIDER` (server) or `NEXT_PUBLIC_LIVE_TIP_PROVIDER` (client bundle) selects the default.
 * Production default remains yahoo until redistribution is confirmed.
 */
export function resolveLiveTipProvider(routeTicker?: string): LiveTipProvider {
  const approach = routeTicker ? stockFeelTestApproach(routeTicker) : null;
  if (approach === "massive") return "massive";
  if (approach === "tiingo") return "tiingo";
  if (approach === "yahoo") return "yahoo";
  return resolveLiveTipProviderEnv();
}
