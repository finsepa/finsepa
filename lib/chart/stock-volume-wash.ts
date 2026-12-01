import type { IChartApi } from "lightweight-charts";

import { resolveFsColorOverBackground } from "@/lib/theme/resolve-fs-color";

/**
 * Quiet grey volume wash shared by stock candle + sparkline charts.
 * Pre-composited over the panel so LW histograms stay muted without relying on canvas alpha.
 */
export const STOCK_VOLUME_BAR_ALPHA = 0.28;

/** Fraction of the pane reserved under the price series for volume. */
export const STOCK_VOLUME_PRICE_SCALE_BOTTOM = 0.24;
/** Volume histogram sits in the bottom ~20% of the pane. */
export const STOCK_VOLUME_HISTOGRAM_SCALE_MARGINS = { top: 0.8, bottom: 0 } as const;

export function stockVolumeBarColor(): string {
  return resolveFsColorOverBackground("--fs-fg-muted", "--fs-panel", STOCK_VOLUME_BAR_ALPHA);
}

/** Re-assert volume lane after any `mobileOverviewChartScaleOptions` / resize that resets margins. */
export function applyStockVolumePriceScaleLane(chart: IChartApi): void {
  const rightMargins = chart.priceScale("right").options().scaleMargins;
  chart.priceScale("right").applyOptions({
    scaleMargins: {
      top: rightMargins.top,
      bottom: STOCK_VOLUME_PRICE_SCALE_BOTTOM,
    },
  });
  chart.priceScale("volume").applyOptions({ ...STOCK_VOLUME_HISTOGRAM_SCALE_MARGINS, visible: false });
}
