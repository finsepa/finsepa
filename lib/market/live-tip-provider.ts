/**
 * Client-safe tip provider resolution (no server-only imports).
 * Used by chart gates shared with Client Components.
 */
import { stockFeelTestApproach } from "@/lib/market/stock-feel-test-aliases";

export type LiveTipProvider = "yahoo" | "massive" | "tiingo";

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
  const raw = (
    process.env.LIVE_TIP_PROVIDER ??
    process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER ??
    "yahoo"
  )
    .trim()
    .toLowerCase();
  if (raw === "massive") return "massive";
  if (raw === "tiingo") return "tiingo";
  return "yahoo";
}
