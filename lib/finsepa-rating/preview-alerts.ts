/**
 * Local dry run of rating events for listings whose latest score comes from Preview rows (Preview
 * coverage, stale-archive fallback, supplementary listings). Separate from real alerts: own event
 * keys and channel, never stored or sent. Only events that don't depend on the Opportunity filter
 * (color change, fundamentals weakened), on fresh scores, away from the archive→Preview switch.
 */

import { decideRatingAccess } from "@/lib/finsepa-rating/access";
import { ratingAlertCandidates, RATING_ALERT_PRIORITY, type RatingAlertEvent } from "@/lib/finsepa-rating/alerts";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import type { RatingFullPayload } from "@/lib/finsepa-rating/types";

export const PREVIEW_DRY_RUN_KINDS = ["zone_changed", "fundamentals_weakened"] as const;
export const PREVIEW_DRY_RUN_CHANNEL = "local_preview_dry_run" as const;

export type PreviewDryRunSource = "preview" | "archive_fallback" | "supplement";

export type PreviewDryRunEvent = Omit<RatingAlertEvent, "kind"> & {
  kind: (typeof PREVIEW_DRY_RUN_KINDS)[number];
  dryRun: true;
  channel: typeof PREVIEW_DRY_RUN_CHANNEL;
  source: PreviewDryRunSource;
};

export type PreviewDryRunDelivery = PreviewDryRunEvent & { userId: string; dedupeKey: string };

/** Which Preview path a payload uses; null for archive-only payloads (real alert path) and stale scores. */
export function previewDryRunSource(payload: RatingFullPayload): PreviewDryRunSource | null {
  if (payload.asOf.stale || !payload.current) return null;
  const c = payload.coverage;
  if (c.kind === "preview") return "preview";
  if (c.kind === "archive") return c.previewFrom ? "archive_fallback" : null;
  return "supplement";
}

function previewFromOf(payload: RatingFullPayload): string | null {
  const c = payload.coverage;
  return c.kind === "archive" || c.kind === "supplement" ? (c.previewFrom ?? null) : null;
}

/** Highest-priority dry-run event at series index `index` (default: latest close), 0 or 1 events. */
export function previewDryRunEvents(payload: RatingFullPayload, index = payload.series.d.length - 1): PreviewDryRunEvent[] {
  const source = previewDryRunSource(payload);
  if (!source) return [];
  const s = payload.series;
  if (index < 1 || index >= s.d.length || s.s[index] == null || s.s[index - 1] == null) return [];
  const from = previewFromOf(payload);
  // The close where archived rows hand over to Preview rows mixes two methods: never an event.
  if (from && s.d[index - 1]! < from && s.d[index]! >= from) return [];
  const kinds = new Set<string>(PREVIEW_DRY_RUN_KINDS);
  const candidates = ratingAlertCandidates(payload.ticker, s, index)
    .filter((e) => kinds.has(e.kind))
    .sort((a, b) => RATING_ALERT_PRIORITY.indexOf(a.kind) - RATING_ALERT_PRIORITY.indexOf(b.kind));
  const top = candidates[0];
  if (!top) return [];
  const t = normalizeRatingTicker(payload.ticker);
  return [
    {
      ...top,
      kind: top.kind as PreviewDryRunEvent["kind"],
      eventKey: `preview-dry-run:${t}:${top.asOf}`,
      title: `[Preview dry run] ${top.title}`,
      dryRun: true,
      channel: PREVIEW_DRY_RUN_CHANNEL,
      source,
    },
  ];
}

/** Same follow + plan gate as real alerts (Pro, covered); dedupe per user and company per day. */
export function preparePreviewDryRunDeliveries(args: {
  followers: readonly { userId: string; ticker: string }[];
  isPro: (userId: string) => boolean;
  isCovered: (ticker: string) => boolean;
  eventsByTicker: ReadonlyMap<string, readonly PreviewDryRunEvent[]>;
}): PreviewDryRunDelivery[] {
  const seen = new Set<string>();
  const out: PreviewDryRunDelivery[] = [];
  for (const f of args.followers) {
    const ticker = normalizeRatingTicker(f.ticker);
    const events = args.eventsByTicker.get(ticker);
    if (!events?.length) continue;
    const access = decideRatingAccess({ signedIn: true, isPro: args.isPro(f.userId), ticker, covered: args.isCovered(ticker) });
    if (access !== "full") continue;
    for (const e of events) {
      const dedupeKey = `${f.userId}|${e.eventKey}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({ ...e, userId: f.userId, dedupeKey });
    }
  }
  return out;
}
