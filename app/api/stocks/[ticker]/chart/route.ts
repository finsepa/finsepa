import { NextResponse } from "next/server";

import {
  CACHE_CONTROL_PRIVATE_CHART_STREAM,
  CACHE_CONTROL_PRIVATE_NO_STORE,
  CACHE_CONTROL_PRIVATE_SUPERINVESTOR_HOLDING_CHART,
  CACHE_CONTROL_PRIVATE_WARM_CHART,
} from "@/lib/data/cache-policy";
import { resolveAuthUserFromRequest } from "@/lib/auth/resolve-auth-user";
import {
  getStockChartPointsForApi,
  getSuperinvestorHoldingStockChartPoints,
  isStock1DLiveSessionMinuteChart,
  pricePointsToReturnIndexPoints,
} from "@/lib/market/stock-chart-data";
import {
  isStock1DLiveMinuteChartTicker,
  usesStock1DLiveTiingoRthChart,
  usesStock1DLiveWsMinutePipeline,
  usesStock1DLiveWsPostMarketChart,
} from "@/lib/market/stock-1d-live-minute-chart-tickers";
import { usesStock1DMultiSessionChart } from "@/lib/market/stock-1d-multi-session";
import { isStockChartRange, sliceStockChartPointsForRange } from "@/lib/market/stock-chart-api";
import { isStockChartSeries, type StockChartRange, type StockChartSeries } from "@/lib/market/stock-chart-types";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import { isSingleAssetMode, isSupportedAsset } from "@/lib/features/single-asset";
import { getNvdaChartPoints } from "@/lib/fixtures/nvda";
import { getCurrencyChartPoints } from "@/lib/market/currency-page-initial-data";

/** Portfolio overview benchmark fetch must still work in single-asset demo mode. */
const BENCHMARK_CHART_TICKERS = new Set(["SPY", "QQQ", "DIA", "IWM", "VTI"]);

/** TEMP: raw 1D chart API diagnostics for AAPL/NVDA (remove after debugging). */
const CHART_API_DEBUG_TICKERS = new Set(["AAPL", "NVDA"]);

type Ctx = { params: Promise<{ ticker: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const user = await resolveAuthUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { ticker } = await params;
  const routeTicker = decodeURIComponent(ticker).trim();

  const url = new URL(request.url);
  const rangeParam = url.searchParams.get("range");
  const range: StockChartRange = isStockChartRange(rangeParam) ? rangeParam : "1D";
  const seriesParam = url.searchParams.get("series");
  const series: StockChartSeries = isStockChartSeries(seriesParam) ? seriesParam : "price";

  const NVDA_FIXTURE_SHARES = 2.45e9;

  if (isSingleAssetMode() && isSupportedAsset(routeTicker) && routeTicker.trim().toUpperCase() === "NVDA") {
    let points = getNvdaChartPoints(range);
    if (series === "marketCap") {
      points = points.map((p) => ({ ...p, value: p.value * NVDA_FIXTURE_SHARES }));
    } else if (series === "return") {
      points = pricePointsToReturnIndexPoints(points);
    }
    return NextResponse.json(
      { ticker: routeTicker, range, series, points },
      { headers: { "Cache-Control": CACHE_CONTROL_PRIVATE_WARM_CHART } },
    );
  }

  const routeUpper = routeTicker.trim().toUpperCase();
  if (isSingleAssetMode() && !isSupportedAsset(routeTicker) && !BENCHMARK_CHART_TICKERS.has(routeUpper)) {
    return NextResponse.json(
      { ticker: routeTicker, range, series, points: [] },
      { headers: { "Cache-Control": CACHE_CONTROL_PRIVATE_WARM_CHART } },
    );
  }

  const cadenceDaily = url.searchParams.get("cadence") === "daily";

  // FX trades ~24h: same loader as the currency page (no US RTH filters / live-session pipeline).
  if (/\.FOREX$/i.test(routeUpper) && !cadenceDaily) {
    let fxPoints = await getCurrencyChartPoints(routeUpper, range);
    if (series === "return") fxPoints = pricePointsToReturnIndexPoints(fxPoints);
    return NextResponse.json(
      { ticker: routeTicker, range, series, points: fxPoints, liveSessionMinute: false },
      { headers: { "Cache-Control": CACHE_CONTROL_PRIVATE_CHART_STREAM } },
    );
  }

  const loadChartPoints = cadenceDaily ? getSuperinvestorHoldingStockChartPoints : getStockChartPointsForApi;
  const rawPoints = await loadChartPoints(routeTicker, range, series);
  const points = sliceStockChartPointsForRange(rawPoints, range);
  const now = new Date();
  // Live minute / spot only applies to the price series — market cap & return use last session.
  const multiSession1D =
    series === "price" && range === "1D" && !cadenceDaily && usesStock1DMultiSessionChart(routeTicker);
  // Live-minute allowlist outside RTH uses the same Yahoo/EODHD multi-session loader (mobile parity).
  // Must not fire during RTH when tip=tiingo disables the WS pipeline — that wrongly forced
  // `liveSessionMinute=false` and prior-session cache headers for every mapped equity.
  const liveMinuteOutsideRth =
    series === "price" &&
    range === "1D" &&
    !cadenceDaily &&
    !multiSession1D &&
    isStock1DLiveMinuteChartTicker(routeTicker) &&
    !usesStock1DLiveWsMinutePipeline(routeTicker, now) &&
    getUsEquityMarketSession(now) !== "regular";
  // Multi-session tip charts own the 1D axis (12a–8p) — not the RTH live-minute pin.
  const liveSessionMinute =
    series === "price" &&
    range === "1D" &&
    !cadenceDaily &&
    !multiSession1D &&
    !liveMinuteOutsideRth &&
    isStock1DLiveSessionMinuteChart(routeTicker, now);
  const livePostMarketChart =
    series === "price" && !multiSession1D && usesStock1DLiveWsPostMarketChart(routeTicker, now);
  const tipTiingoLiveRth =
    series === "price" && range === "1D" && !cadenceDaily && usesStock1DLiveTiingoRthChart(routeTicker, now);
  // Completed-session charts only — tip=tiingo RTH / WS forming sessions must not use the day cache.
  const priorSession1D =
    range === "1D" &&
    !cadenceDaily &&
    (series !== "price" ||
      (!multiSession1D &&
        !liveMinuteOutsideRth &&
        !tipTiingoLiveRth &&
        !liveSessionMinute &&
        !usesStock1DLiveWsMinutePipeline(routeTicker, now) &&
        !livePostMarketChart));
  const rthPrice1D =
    series === "price" && range === "1D" && !cadenceDaily && getUsEquityMarketSession(now) === "regular";
  let cacheControl =
    series === "price" &&
    (multiSession1D ||
      liveMinuteOutsideRth ||
      tipTiingoLiveRth ||
      liveSessionMinute ||
      livePostMarketChart ||
      rthPrice1D)
      ? CACHE_CONTROL_PRIVATE_NO_STORE
      : priorSession1D
        ? CACHE_CONTROL_PRIVATE_SUPERINVESTOR_HOLDING_CHART
        : cadenceDaily
          ? CACHE_CONTROL_PRIVATE_SUPERINVESTOR_HOLDING_CHART
          : CACHE_CONTROL_PRIVATE_CHART_STREAM;

  // TEMP DEBUG: AAPL/NVDA 1D during closed/pre-market — force no-store + surface raw API state
  // to isolate HTTP/browser/CDN cache from server session-selection. Remove after debugging.
  const debugTicker =
    CHART_API_DEBUG_TICKERS.has(routeUpper) && range === "1D" && !cadenceDaily;
  const closedOrPreMarket =
    !usesStock1DLiveWsMinutePipeline(routeTicker, now) && !livePostMarketChart;

  if (debugTicker && closedOrPreMarket) {
    cacheControl = CACHE_CONTROL_PRIVATE_NO_STORE;
  }

  let debug: Record<string, unknown> | undefined;
  if (debugTicker) {
    const first = points[0];
    const last = points[points.length - 1];
    const iso = (t: number | undefined) =>
      typeof t === "number" && Number.isFinite(t) ? new Date(t * 1000).toISOString() : null;
    const branch = usesStock1DLiveWsMinutePipeline(routeTicker, now)
      ? "ws-regular-uncached"
      : multiSession1D || liveMinuteOutsideRth || livePostMarketChart
        ? "ws-postmarket-uncached"
        : "prior-session-cache";
    debug = {
      session: closedOrPreMarket ? "closed-or-pre" : "live",
      branch,
      multiSession1D,
      liveMinuteOutsideRth,
      sessionYmd: first?.sessionDate ?? null,
      firstPointTime: iso(first?.time),
      lastPointTime: iso(last?.time),
      pointCount: points.length,
      cacheControl,
      note:
        "source/interval/unstable_cache hit-miss printed server-side: a '[closed-1d]' log = cache MISS (fresh compute); only '[closed-1d api]' = cache HIT.",
    };
    console.info("[chart-api-raw]", routeUpper, debug);
  }

  return NextResponse.json(
    {
      ticker: routeTicker,
      range,
      series,
      points,
      liveSessionMinute,
      ...(debug ? { debug } : {}),
    },
    {
      headers: {
        "Cache-Control": cacheControl,
      },
    },
  );
}

