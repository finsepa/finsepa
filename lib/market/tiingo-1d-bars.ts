import "server-only";

import { fetchTiingo1mBars, type Tiingo1mBar } from "@/lib/market/tiingo-http";

export type Tiingo1dBar = { time: number; value: number };

/**
 * Tiingo 24x5 1-minute closes (includes after-hours when supported).
 */
export async function fetchTiingo1mPrePostBars(finsepaSymbol: string): Promise<Tiingo1dBar[]> {
  const { bars } = await fetchTiingo1mBars(finsepaSymbol, { rangeDays: 5, timeoutMs: 8_000 });
  return bars.map((b: Tiingo1mBar) => ({ time: b.time, value: b.close }));
}
