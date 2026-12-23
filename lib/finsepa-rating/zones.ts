/** Finsepa Rating zones — shared by server payloads, chart, legend and alerts. */

export type RatingZoneId = "poor" | "weak" | "fair" | "strong" | "excellent";

export type RatingZone = {
  id: RatingZoneId;
  label: string;
  /** Inclusive lower bound of the score band. */
  min: number;
  /** Inclusive upper bound of the score band. */
  max: number;
  /** Chart / badge color (works on light and dark surfaces). */
  color: string;
  colorName: string;
};

/** Zone thresholds: Strong sell < 40, Sell 40, Hold 55, Buy 70, Strong buy 85. */
export const RATING_ZONE_BOUNDS = [40, 55, 70, 85] as const;

/** Analyst-style labels (Strong sell … Strong buy); ids and thresholds are unchanged. */
export const RATING_ZONES: readonly RatingZone[] = [
  { id: "poor", label: "Strong sell", min: 0, max: 39, color: "#E5484D", colorName: "red" },
  { id: "weak", label: "Sell", min: 40, max: 54, color: "#F76B15", colorName: "orange" },
  { id: "fair", label: "Hold", min: 55, max: 69, color: "#E2A336", colorName: "yellow" },
  { id: "strong", label: "Buy", min: 70, max: 84, color: "#30A46C", colorName: "green" },
  { id: "excellent", label: "Strong buy", min: 85, max: 100, color: "#2CD86F", colorName: "bright green" },
];

/** 0 = Strong sell … 4 = Strong buy (same binning as the prototype cadence). */
export function ratingZoneIndex(score: number): number {
  let n = 0;
  for (const b of RATING_ZONE_BOUNDS) if (score >= b) n++;
  return n;
}

export function ratingZoneFor(score: number | null | undefined): RatingZone | null {
  if (score == null || !Number.isFinite(score)) return null;
  return RATING_ZONES[ratingZoneIndex(score)] ?? null;
}

export const RATING_GREEN_MIN = 70;
