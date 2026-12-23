/**
 * Dev-only automatic Finsepa Rating jobs. Runs inside the local `next dev` process only (never on
 * Vercel/CI/production builds) and is idempotent: each tick refreshes only tickers behind the latest
 * completed US session and generates only missing/out-of-date Preview records (credit-capped), so
 * once caught up ticks make no provider calls beyond a quota check when work is pending.
 *
 * The timer lives in the instrumentation bundle, which `next dev` never re-evaluates, so each tick
 * runs through a dev route handler (recompiled on edit) guarded by a per-process token. The
 * in-process import is only a fallback and refuses to run if rating sources changed after it loaded.
 */
import { randomBytes } from "node:crypto";

const FIRST_DELAY_MS = 30_000;
const INTERVAL_MS = 15 * 60_000;
/** Local verification only: shorter interval, never below 1 min. */
const intervalMs = () => Math.max(60_000, Number(process.env.FINSEPA_RATING_SCHEDULER_INTERVAL_MS) || INTERVAL_MS);
export const LOCAL_TICK_PATH = "/api/dev/finsepa-rating-scheduler/tick";
export const LOCAL_TICK_HEADER = "x-finsepa-rating-tick";

type SchedulerState = { timer: ReturnType<typeof setInterval>; running: boolean; lastStatus: string; token: string; codeLoadedAt?: string };
type SchedulerGlobal = typeof globalThis & { __finsepaRatingScheduler?: SchedulerState };

export function isLocalRatingSchedulerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.NODE_ENV === "development" &&
    env.FINSEPA_RATING_DEV_HARNESS === "1" &&
    env.FINSEPA_RATING_LOCAL_SCHEDULER !== "0" &&
    !env.VERCEL &&
    !env.VERCEL_ENV &&
    !env.CI &&
    Boolean(env.EODHD_API_KEY)
  );
}

/** Token of the scheduler armed in this process (null when none). */
export function localSchedulerToken(): string | null {
  return (globalThis as SchedulerGlobal).__finsepaRatingScheduler?.token ?? null;
}

async function tickViaRoute(state: SchedulerState): Promise<string | null> {
  const port = process.env.PORT;
  if (!port) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${LOCAL_TICK_PATH}`, {
      method: "POST",
      headers: { [LOCAL_TICK_HEADER]: state.token, "content-type": "application/json" },
      body: JSON.stringify({ lastStatus: state.lastStatus }),
      cache: "no-store",
      signal: AbortSignal.timeout(14 * 60_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { status?: unknown; codeLoadedAt?: unknown };
    if (typeof body.status !== "string") return null;
    if (typeof body.codeLoadedAt === "string" && body.codeLoadedAt !== state.codeLoadedAt) {
      state.codeLoadedAt = body.codeLoadedAt;
      console.info(`[finsepa-rating] scheduler tick code loaded at ${body.codeLoadedAt}`);
    }
    return body.status;
  } catch {
    return null;
  }
}

export function startLocalRatingScheduler(): boolean {
  if (!isLocalRatingSchedulerEnabled()) return false;
  const g = globalThis as SchedulerGlobal;
  if (g.__finsepaRatingScheduler) return false;

  const state: SchedulerState = {
    timer: undefined as unknown as ReturnType<typeof setInterval>,
    running: false,
    lastStatus: "",
    token: randomBytes(32).toString("hex"),
  };
  const tick = async () => {
    if (state.running) return;
    state.running = true;
    try {
      const viaRoute = await tickViaRoute(state);
      if (viaRoute !== null) {
        state.lastStatus = viaRoute;
        return;
      }
      console.warn("[finsepa-rating] scheduler route unavailable; in-process fallback");
      const { runLocalRatingTick } = await import("@/lib/finsepa-rating/local-tick.server");
      state.lastStatus = await runLocalRatingTick(state.lastStatus, { refuseStale: true });
    } catch (e) {
      console.warn(`[finsepa-rating] scheduler tick failed: ${e instanceof Error ? e.name : "error"}`);
    } finally {
      state.running = false;
    }
  };

  const first = setTimeout(() => void tick(), FIRST_DELAY_MS);
  first.unref?.();
  const every = intervalMs();
  state.timer = setInterval(() => void tick(), every);
  state.timer.unref?.();
  g.__finsepaRatingScheduler = state;
  console.info(`[finsepa-rating] local rating scheduler armed (dev only, every ${every / 60_000} min, via route)`);
  return true;
}
