/**
 * Responsive chart resize contract (Phase 2.7.1).
 * Zero-size frames during breakpoint / orientation thrash must be skipped;
 * the next positive width×height recovers the pane without remounting.
 */
export function shouldApplyChartResize(widthPx: number, heightPx: number): boolean {
  return widthPx > 0 && heightPx > 0;
}
