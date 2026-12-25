import { isSupportedCryptoAssetSymbol } from "@/lib/crypto/crypto-logo-url";
import {
  portfolioHoldingAssetHref,
  type PortfolioHoldingAssetLinkTab,
} from "@/lib/crypto/crypto-picker-universe";
import { cryptoRouteBase } from "@/lib/crypto/crypto-symbol-base";
import { isCustomPortfolioSymbol } from "@/lib/portfolio/custom-asset-symbol";
import { displayLogoUrlForPortfolioSymbol } from "@/lib/portfolio/portfolio-asset-display-logo";
import { resolveEquityLogoUrlFromTicker } from "@/lib/screener/resolve-equity-logo-url";

/**
 * Optional explicit identity (public listing rows carry `assetKind: "crypto" | "etf"`). Rows without
 * it keep the symbol-only rule, so private books route exactly as before.
 */
export type HoldingIdentityRef = { symbol: string; assetKind?: unknown };

function explicitEquity(h: HoldingIdentityRef): boolean {
  return h.assetKind === "etf" || h.assetKind === "stock";
}

export function portfolioHoldingRouteKind(h: HoldingIdentityRef): "stock" | "crypto" {
  if (explicitEquity(h)) return "stock";
  if (h.assetKind === "crypto") return "crypto";
  return isSupportedCryptoAssetSymbol(cryptoRouteBase(h.symbol)) ? "crypto" : "stock";
}

/** Route key matching {@link portfolioHoldingRouteKind}: crypto base (`BTC`) or the equity ticker. */
export function portfolioHoldingRouteKey(h: HoldingIdentityRef): string {
  return portfolioHoldingRouteKind(h) === "crypto"
    ? cryptoRouteBase(h.symbol)
    : h.symbol.trim().toUpperCase();
}

/** `/stock/BTC` for the same-ticker ETF, `/crypto/BTC` for the coin. */
export function portfolioHoldingRouteHref(
  h: HoldingIdentityRef,
  opts?: { tab?: PortfolioHoldingAssetLinkTab },
): string | null {
  if (!explicitEquity(h)) return portfolioHoldingAssetHref(h.symbol, opts);
  const s = h.symbol.trim().toUpperCase();
  if (!s || isCustomPortfolioSymbol(s)) return null;
  return `/stock/${encodeURIComponent(s)}${opts?.tab === "holdings" ? "?tab=holdings" : ""}`;
}

export function portfolioHoldingDisplayLogoUrl(h: HoldingIdentityRef): string {
  if (!explicitEquity(h)) return displayLogoUrlForPortfolioSymbol(h.symbol);
  const s = h.symbol.trim().toUpperCase();
  return s && !isCustomPortfolioSymbol(s) ? resolveEquityLogoUrlFromTicker(s) : "";
}
