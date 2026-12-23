/**
 * Bounded re-check of a queued on-demand Preview request while the page is visible. Each check is
 * a GET of the app's own rating endpoint (local files only, no provider call); checks back off,
 * pause while hidden, resume on visibility/focus, and stop on a final answer, the cap, or `stop()`.
 */

export const QUEUED_REVALIDATE_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000] as const;
export const QUEUED_REVALIDATE_MAX_CHECKS = 12;
/** Focus/visibility wake-ups closer than this to the previous check are deferred to the timer. */
export const QUEUED_REVALIDATE_MIN_GAP_MS = 10_000;

export type QueuedRevalidateEnv = {
  /** "done" when the request is no longer queued (covered, unavailable, …). */
  check: () => Promise<"pending" | "done">;
  isVisible: () => boolean;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (id: unknown) => void;
  now: () => number;
};

export function createQueuedRevalidator(env: QueuedRevalidateEnv) {
  let checks = 0;
  let stopped = false;
  let inFlight = false;
  let last = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;

  const clear = () => {
    if (timer != null) env.clearTimer(timer);
    timer = null;
  };
  const schedule = () => {
    if (stopped || checks >= QUEUED_REVALIDATE_MAX_CHECKS) return;
    clear();
    const delay = QUEUED_REVALIDATE_DELAYS_MS[Math.min(checks, QUEUED_REVALIDATE_DELAYS_MS.length - 1)]!;
    timer = env.setTimer(() => {
      timer = null;
      void run();
    }, delay);
  };
  const stop = () => {
    stopped = true;
    clear();
  };
  const run = async () => {
    if (stopped || inFlight || checks >= QUEUED_REVALIDATE_MAX_CHECKS) return;
    if (!env.isVisible()) return;
    if (env.now() - last < QUEUED_REVALIDATE_MIN_GAP_MS) {
      if (timer == null) schedule();
      return;
    }
    clear();
    inFlight = true;
    checks++;
    last = env.now();
    let outcome: "pending" | "done" = "pending";
    try {
      outcome = await env.check();
    } catch {
      outcome = "pending";
    }
    inFlight = false;
    if (stopped) return;
    if (outcome === "done") stop();
    else schedule();
  };

  return {
    start: schedule,
    /** Page became visible or focused. */
    wake: () => void run(),
    stop,
    get checks() {
      return checks;
    },
    get active() {
      return !stopped && checks < QUEUED_REVALIDATE_MAX_CHECKS;
    },
  };
}
