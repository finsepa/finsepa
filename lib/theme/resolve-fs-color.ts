import { semantic } from "@/lib/colors";

/** Light-theme fallbacks when CSS vars are unavailable (SSR / early paint). */
const LIGHT_FALLBACKS: Record<string, string> = {
  "--fs-up": semantic.up,
  "--fs-down": semantic.down,
  "--fs-accent": semantic.accent,
  "--fs-accent-hover": semantic.accentHover,
  "--fs-accent-soft": semantic.accentSoft,
  "--fs-fg": semantic.fg,
  "--fs-fg-muted": semantic.fgMuted,
  "--fs-fg-subtle": semantic.fgSubtle,
  "--fs-panel": semantic.panel,
  "--fs-nav": semantic.nav,
  "--fs-page": semantic.page,
  "--fs-surface": semantic.surface,
  "--fs-button": semantic.button,
  "--fs-modal": semantic.modal,
  "--fs-surface-muted": semantic.surfaceMuted,
  "--fs-skeleton": "#f4f4f5",
  "--fs-field": semantic.field,
  "--fs-field-stroke": semantic.fieldStroke,
  "--fs-field-hover": semantic.fieldHover,
  "--fs-field-stroke-hover": semantic.fieldStrokeHover,
  "--fs-field-stroke-active": semantic.fieldStrokeActive,
  "--fs-field-ring": semantic.fieldRing,
  "--fs-stroke": semantic.stroke,
  "--fs-icon": semantic.icon,
};

/**
 * Dark-theme fallbacks — keep in sync with `.dark` in `app/globals.css`.
 * Used when `.dark` is on but computed vars are missing (or still light during theme boot).
 */
const DARK_FALLBACKS: Record<string, string> = {
  "--fs-up": "#35d96c",
  "--fs-down": "#ff3349",
  "--fs-accent": "#364aff",
  "--fs-accent-hover": "#2b3fe6",
  "--fs-accent-soft": "#0f1e29",
  "--fs-fg": "#ffffff",
  "--fs-fg-muted": "#999999",
  "--fs-fg-subtle": "#5d5d5f",
  "--fs-panel": "#000000",
  "--fs-page": "#000000",
  "--fs-nav": "#000000",
  "--fs-surface": "#151515",
  "--fs-button": "#212123",
  "--fs-modal": "#0a0a0b",
  "--fs-modal-title": "#212123",
  "--fs-modal-title-stroke": "rgba(255, 255, 255, 0.12)",
  "--fs-surface-muted": "#242424",
  "--fs-skeleton": "#1a1a1b",
  "--fs-field": "#151515",
  "--fs-field-stroke": "#222222",
  "--fs-field-hover": "#2c2c2e",
  "--fs-field-stroke-hover": "#2a2a2a",
  "--fs-field-stroke-active": "#222222",
  "--fs-field-ring": "rgba(255, 255, 255, 0.12)",
  "--fs-stroke": "#212121",
  "--fs-icon": "#ffffff",
};

export function isDarkDocument(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.classList.contains("dark");
}

/** Surface fills that must stay dark when `html.dark` is set (never light/white on dark UI). */
const DARK_SURFACE_KEYS = new Set([
  "--fs-panel",
  "--fs-page",
  "--fs-canvas",
  "--fs-nav",
  "--fs-surface",
  "--fs-surface-muted",
  "--fs-surface-subtle",
  "--fs-button",
  "--fs-modal",
  "--fs-modal-title",
  "--fs-field",
  "--fs-skeleton",
]);

function parseCssColorToRgb(value: string): [number, number, number] | null {
  const raw = value.trim();
  const hex6 = raw.match(/^#([0-9a-f]{6})$/i);
  if (hex6) {
    const v = parseInt(hex6[1]!, 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  const hex3 = raw.match(/^#([0-9a-f]{3})$/i);
  if (hex3) {
    const [r, g, b] = hex3[1]!.split("").map((c) => parseInt(c + c, 16));
    return [r!, g!, b!];
  }
  // Comma syntax: rgb(255, 255, 255) / rgba(...)
  const rgbComma = raw.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbComma) {
    return [Number(rgbComma[1]), Number(rgbComma[2]), Number(rgbComma[3])];
  }
  // CSS Color 4 space-separated: rgb(255 255 255) / rgb(255 255 255 / 0.5)
  const rgbSpace = raw.match(/^rgba?\(\s*(\d+)\s+(\d+)\s+(\d+)/i);
  if (rgbSpace) {
    return [Number(rgbSpace[1]), Number(rgbSpace[2]), Number(rgbSpace[3])];
  }
  return null;
}

function cssColorsEqual(a: string, b: string): boolean {
  if (a.toLowerCase() === b.toLowerCase()) return true;
  const ra = parseCssColorToRgb(a);
  const rb = parseCssColorToRgb(b);
  return ra != null && rb != null && ra[0] === rb[0] && ra[1] === rb[1] && ra[2] === rb[2];
}

function cssColorLuminance(value: string): number | null {
  const rgb = parseCssColorToRgb(value);
  if (!rgb) return null;
  return (rgb[0] + rgb[1] + rgb[2]) / 3;
}

/**
 * Resolve a `--fs-*` custom property to a concrete paint color.
 * Canvas / lightweight-charts cannot parse `var(--fs-*)` (addColorStop throws).
 */
export function resolveFsColor(cssVar: string): string {
  const key = cssVar.trim().replace(/^var\(\s*/i, "").replace(/\s*\)$/, "");
  const dark = isDarkDocument();
  const fallback = (dark ? DARK_FALLBACKS[key] : undefined) ?? LIGHT_FALLBACKS[key] ?? semantic.fg;
  if (typeof document === "undefined") return fallback;

  const value = getComputedStyle(document.documentElement).getPropertyValue(key).trim();
  if (!value) return fallback;

  // Theme boot / HMR edge case: `.dark` is set but cascade still reports light panel/page
  // (hex, rgb(), or near-white). Chart markers / axis pills would otherwise bake in white.
  if (dark) {
    const darkFb = DARK_FALLBACKS[key];
    const lightTwin = LIGHT_FALLBACKS[key];
    if (darkFb && lightTwin && cssColorsEqual(value, lightTwin)) {
      return darkFb;
    }
    if (darkFb && DARK_SURFACE_KEYS.has(key)) {
      const lum = cssColorLuminance(value);
      if (lum != null && lum > 200) {
        return darkFb;
      }
    }
  }

  return value;
}

/** `--fs-*` color at the given opacity (falls back to the opaque color when it cannot be parsed). */
export function resolveFsColorWithAlpha(cssVar: string, alpha: number): string {
  const color = resolveFsColor(cssVar);
  const rgb = parseCssColorToRgb(color);
  return rgb ? `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})` : color;
}

/**
 * Opaque color that looks like `fg` at `alpha` over `bg` — use when canvas alpha is unreliable
 * (e.g. volume histograms that must stay a quiet wash on the plot).
 */
export function resolveFsColorOverBackground(fgVar: string, bgVar: string, alpha: number): string {
  const fg = parseCssColorToRgb(resolveFsColor(fgVar)) ?? [153, 153, 153];
  const bg = parseCssColorToRgb(resolveFsColor(bgVar)) ?? (isDarkDocument() ? [0, 0, 0] : [255, 255, 255]);
  const a = Math.min(1, Math.max(0, alpha));
  const mix = (i: 0 | 1 | 2) => Math.round(bg[i]! + (fg[i]! - bg[i]!) * a);
  return `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
}

/**
 * Hollow chart marker / crosshair disc fill — always the main panel, never light white on dark.
 */
export function chartMarkerDiscFillColor(): string {
  return resolveFsColor("--fs-panel");
}

/**
 * Plot backdrop behind a chart mounted in `el` — `--fs-chart-plot-bg` (card fill inside cards, panel
 * elsewhere). Canvas options need a resolved color, so read it from the chart's own container.
 */
export function chartPlotBackdropColor(el: Element | null | undefined): string {
  if (el && typeof window !== "undefined") {
    const v = getComputedStyle(el).getPropertyValue("--fs-chart-plot-bg").trim();
    if (v) return v;
  }
  return chartMarkerDiscFillColor();
}

/** Snapshot of chart-facing semantic colors for the active theme. */
export function chartFsColors() {
  return {
    up: resolveFsColor("--fs-up"),
    down: resolveFsColor("--fs-down"),
    accent: resolveFsColor("--fs-accent"),
    accentSoft: resolveFsColor("--fs-accent-soft"),
    fg: resolveFsColor("--fs-fg"),
    fgMuted: resolveFsColor("--fs-fg-muted"),
    fgSubtle: resolveFsColor("--fs-fg-subtle"),
    panel: resolveFsColor("--fs-panel"),
    surface: resolveFsColor("--fs-surface"),
    stroke: resolveFsColor("--fs-stroke"),
  } as const;
}
