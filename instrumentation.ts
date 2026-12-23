export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "development") return;
  const { startLocalRatingScheduler } = await import("@/lib/finsepa-rating/local-scheduler");
  startLocalRatingScheduler();
}
