/** Stock asset page tabs — shared so server `page.tsx` and client `stock-page-content` stay in sync for hydration. */

export type StockDetailTabId =
  | "overview"
  | "rating"
  | "financials"
  | "earnings"
  | "multicharts"
  | "target-price"
  | "insiders"
  | "superinvestors"
  | "charting"
  | "peers"
  | "holdings"
  | "etf-holdings"
  | "profile";

export function parseStockDetailTabQuery(raw: string | null | undefined): StockDetailTabId | null {
  if (
    raw === "overview" ||
    raw === "rating" ||
    raw === "financials" ||
    raw === "earnings" ||
    raw === "multicharts" ||
    raw === "target-price" ||
    raw === "insiders" ||
    raw === "superinvestors" ||
    raw === "charting" ||
    raw === "peers" ||
    raw === "holdings" ||
    raw === "etf-holdings" ||
    raw === "profile"
  ) {
    return raw;
  }
  return null;
}
