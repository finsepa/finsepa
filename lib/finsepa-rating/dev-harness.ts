/**
 * Local QA harness gate for the Rating tab. Only active in `next dev` with an explicit env flag
 * on a localhost host; production builds and real auth paths never consult it.
 */
export type RatingHarnessTier = "free" | "pro" | "anon";

export function isRatingDevHarnessEnabled(host: string | null | undefined): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  if (process.env.FINSEPA_RATING_DEV_HARNESS !== "1") return false;
  const h = (host ?? "").split(":")[0]!.toLowerCase();
  return h === "localhost" || h === "127.0.0.1";
}

export function parseHarnessTier(raw: string | null | undefined): RatingHarnessTier {
  return raw === "pro" ? "pro" : raw === "anon" ? "anon" : "free";
}
