/**
 * Wakes single-ticker Preview generation right after a Pro request is newly queued (local scheduler
 * mode), so the requester doesn't wait for the next tick. Runs after the response (deferred), one
 * run at a time per process; wakes arriving during a run are batched into one follow-up run. The
 * runner keeps its own lock, caps and quota headroom; the regular tick remains the fallback.
 */

export type RequestWakeRun = (tickers: string[]) => Promise<{ status: string }>;

export function createRequestWake(opts: {
  run: RequestWakeRun;
  defer?: (fn: () => void) => void;
  onDone?: (tickers: string[], status: string) => void;
}) {
  const defer = opts.defer ?? ((fn: () => void) => void setTimeout(fn, 0));
  let running = false;
  let scheduled = false;
  const pending = new Set<string>();

  const drain = async () => {
    scheduled = false;
    if (running || !pending.size) return;
    running = true;
    const tickers = [...pending].sort();
    pending.clear();
    let status = "error";
    try {
      status = (await opts.run(tickers)).status;
    } catch {
      status = "error";
    }
    running = false;
    opts.onDone?.(tickers, status);
    if (pending.size && !scheduled) {
      scheduled = true;
      defer(() => void drain());
    }
  };

  return {
    wake(ticker: string): void {
      pending.add(ticker);
      if (running || scheduled) return;
      scheduled = true;
      defer(() => void drain());
    },
    get idle(): boolean {
      return !running && !scheduled && !pending.size;
    },
  };
}
