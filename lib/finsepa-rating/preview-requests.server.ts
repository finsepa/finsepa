import "server-only";

import type { RatingHandlerDeps } from "@/lib/finsepa-rating/handler";
import { isLocalRatingSchedulerEnabled } from "@/lib/finsepa-rating/local-scheduler";
import { previewRequestStatus, requestPreviewRating } from "@/lib/finsepa-rating/preview-runner.server";
import { createRequestWake } from "@/lib/finsepa-rating/request-wake";

const wake = createRequestWake({
  run: async (tickers) => {
    const { runPreviewGeneration } = await import("@/lib/finsepa-rating/preview-runner.server");
    return runPreviewGeneration({ trigger: "request-wake", tickers, refreshUniverse: "never" });
  },
  onDone: (tickers, status) => console.info(`[finsepa-rating] request wake ${tickers.length} ticker(s): ${status}`),
});

/** On-demand Preview requests exist only where the local scheduler generates them. */
export function previewRequestDeps(): RatingHandlerDeps["previewRequests"] {
  if (!isLocalRatingSchedulerEnabled()) return undefined;
  return {
    status: (t) => previewRequestStatus(t),
    enqueue: (t) => {
      const result = requestPreviewRating(t);
      if (result === "queued") wake.wake(t);
      return result;
    },
  };
}
