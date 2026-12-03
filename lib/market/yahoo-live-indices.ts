/**
 * Indices that use Yahoo for live tip / 1D on asset pages + screener tip batch.
 * Env: `YAHOO_LIVE_INDICES=GSPC.INDX,NDX.INDX` or `*`.
 * Empty string disables. Unset → screener top-10 benchmarks ({@link YAHOO_LIVE_CARD_INDICES}).
 * Independent of `LIVE_TIP_PROVIDER` (stocks may be Tiingo while indices stay Yahoo).
 */

import { YAHOO_LIVE_CARD_INDICES } from "@/lib/market/yahoo-live-top-stocks";

function parseList(raw: string | undefined): string[] {
  if (raw == null) return [];
  if (!raw.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const sym = part.trim().toUpperCase();
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    out.push(sym);
  }
  return out;
}

export function yahooLiveIndexTickers(): readonly string[] {
  if (process.env.YAHOO_LIVE_INDICES === "") return [];
  if (process.env.YAHOO_LIVE_INDICES != null) {
    const fromEnv = parseList(process.env.YAHOO_LIVE_INDICES);
    if (fromEnv.length) return fromEnv;
  }
  // Inherit stock wildcard so one `YAHOO_LIVE_STOCKS=*` also covers index cards tip batch.
  if ((process.env.YAHOO_LIVE_STOCKS ?? "").split(",").some((p) => p.trim() === "*")) {
    return ["*"];
  }
  return [...YAHOO_LIVE_CARD_INDICES];
}

export function yahooLiveIndicesWildcardEnabled(): boolean {
  return yahooLiveIndexTickers().includes("*");
}

export function usesYahooLiveIndexSpot(providerSymbol: string): boolean {
  const sym = providerSymbol.trim().toUpperCase();
  if (!sym) return false;
  if (yahooLiveIndicesWildcardEnabled()) return /\.INDX$/i.test(sym) || sym === "IWM.US";
  const list = yahooLiveIndexTickers();
  if (list.includes(sym)) return true;
  // Allow bare GSPC when list has GSPC.INDX
  const bare = sym.includes(".") ? sym.slice(0, sym.lastIndexOf(".")) : sym;
  return list.some((x) => x === bare || x.startsWith(`${bare}.`));
}
