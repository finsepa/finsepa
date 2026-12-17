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

/**
 * MDA-022: client bundles only see `NEXT_PUBLIC_*`. Server may also set `LIVE_TIP_PROVIDER`.
 * When both are set they must match — otherwise chart forming gates (client) disagree with
 * tip resolution (server). Prefer the public value when both exist so client/server gates align;
 * fall back to the server-only var when the public one is unset (server scripts / cron).
 */
export function resolveLiveTipProviderEnv(): LiveTipProvider {
  const pub = parseLiveTipProviderRaw(process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER);
  const server = parseLiveTipProviderRaw(process.env.LIVE_TIP_PROVIDER);
  if (pub && server && pub !== server && process.env.NODE_ENV === "development") {
    console.warn(
      `[live-tip] MDA-022 env mismatch: LIVE_TIP_PROVIDER=${server} NEXT_PUBLIC_LIVE_TIP_PROVIDER=${pub}; using public for gate parity`,
    );
  }
  return pub ?? server ?? "yahoo";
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
