import "server-only";

import { eodhdJson, type ProviderCallCounter } from "@/lib/finsepa-rating/provider.server";
import {
  parseEodBars,
  parseFundamentals,
  parseSplits,
  type GenerateInputs,
} from "@/lib/finsepa-rating/provider-generate";
import { isUsEquitySession } from "@/lib/finsepa-rating/sessions";

const US_EXCHANGES = /^(NYSE|NASDAQ|NYSE ARCA|NYSE MKT|AMEX|BATS|CBOE BZX|NYSEARCA)$/i;

/** Daily history start: 252+ sessions before the 2018 display window (matches the archive). */
export const PROVIDER_HISTORY_FROM = "2016-06-01";

export type SharedSeries = {
  spx: { date: string; close: number }[] | null;
  fx: Map<string, { date: string; close: number }[]>;
};

export function newSharedSeries(): SharedSeries {
  return { spx: null, fx: new Map() };
}

async function closes(symbol: string, to: string, counter: ProviderCallCounter) {
  const raw = await eodhdJson("eod", symbol, { from: PROVIDER_HISTORY_FROM, to, period: "d", order: "a" }, counter);
  return parseEodBars(raw).map((b) => ({ date: b.date, close: b.close }));
}

/**
 * Fetches everything one listing needs (≈12 credits: fundamentals 10, daily bars 1, splits 1;
 * S&P 500 and FX series are shared across the run). Returns null fields on provider failure.
 */
export async function fetchProviderInputs(
  ticker: string,
  through: string,
  today: string,
  shared: SharedSeries,
  counter: ProviderCallCounter,
  opts: { exchanges?: RegExp } = {},
): Promise<{ inputs: Omit<GenerateInputs, "xsection"> } | { error: string }> {
  const sym = `${ticker}.US`;
  const root = await eodhdJson("fundamentals", sym, {}, counter);
  if (!root) return { error: "provider_fundamentals_empty" };
  const fundamentals = parseFundamentals(root, today);
  if (!fundamentals) return { error: "provider_fundamentals_invalid" };
  if (fundamentals.type && !/common stock|preferred|ordinary|depositary|adr/i.test(fundamentals.type)) {
    return { error: `unsupported_type_${fundamentals.type.replace(/\s+/g, "_")}` };
  }
  if (!fundamentals.exchange || !(opts.exchanges ?? US_EXCHANGES).test(fundamentals.exchange)) return { error: "non_us_listing" };
  const rawBars = await eodhdJson("eod", sym, { from: PROVIDER_HISTORY_FROM, to: through, period: "d", order: "a" }, counter);
  // Foreign OTC feeds can carry home-market quotes on US exchange holidays; never store them as sessions.
  const bars = parseEodBars(rawBars).filter((b) => b.date <= through && isUsEquitySession(b.date));
  if (!bars.length) return { error: "provider_prices_empty" };
  const splits = parseSplits(await eodhdJson("splits", sym, { from: "2000-01-01" }, counter));
  if (!shared.spx) shared.spx = await closes("GSPC.INDX", through, counter);
  const cur = fundamentals.reportCurrency;
  let fx: { date: string; close: number }[] = [];
  if (cur && cur !== "USD") {
    if (!shared.fx.has(cur)) shared.fx.set(cur, await closes(`${cur}USD.FOREX`, through, counter));
    fx = shared.fx.get(cur)!;
  }
  return { inputs: { ticker, fundamentals, bars, splits, fx, spx: shared.spx ?? [] } };
}
