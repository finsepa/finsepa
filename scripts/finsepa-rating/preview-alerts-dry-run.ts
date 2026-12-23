/**
 * Local dry run of Preview rating events (color change, fundamentals weakened) for followed
 * listings, plus the archive alert kinds (Opportunity / Exceptional included) under the same
 * watchlist + Pro gate. Reads a local watchlist fixture and local rating files only: no database,
 * no provider, nothing stored or sent. Real alerts stay archive-only (`alerts.server.ts`).
 *
 *   npx tsx scripts/finsepa-rating/preview-alerts-dry-run.ts [--watchlist file.json] [--replay 63]
 *
 * Watchlist fixture: [{ "userId": "u1", "ticker": "RACE", "pro": true }, ...]. Without one, two
 * synthetic users (Pro and free) follow every Preview-scored listing.
 */
import { readFileSync } from "node:fs";

import {
  preparePreviewDryRunDeliveries,
  previewDryRunEvents,
  previewDryRunSource,
  type PreviewDryRunEvent,
} from "@/lib/finsepa-rating/preview-alerts";
import { detectRatingAlertEvents, prepareRatingAlertDeliveries, type RatingAlertEvent } from "@/lib/finsepa-rating/alerts";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import { isArchiveRatingCovered, isRatingCovered, listRatingTickers, loadRatingPayload } from "@/lib/finsepa-rating/store.server";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

const replay = Math.max(0, Math.min(252, Number(arg("--replay") ?? 0) || 0));
const sources: Record<string, string[]> = { preview: [], archive_fallback: [], supplement: [] };
const eventsByTicker = new Map<string, PreviewDryRunEvent[]>();
const replayCounts: Record<string, number> = {};
let replayEvents = 0;
for (const t of listRatingTickers()) {
  const p = loadRatingPayload(t);
  if (!p) continue;
  const source = previewDryRunSource(p);
  if (!source) continue;
  sources[source]!.push(t);
  eventsByTicker.set(t, previewDryRunEvents(p));
  for (let i = Math.max(1, p.series.d.length - replay); i < p.series.d.length; i++) {
    for (const e of previewDryRunEvents(p, i)) {
      replayCounts[e.kind] = (replayCounts[e.kind] ?? 0) + 1;
      replayEvents++;
    }
  }
}

const file = arg("--watchlist");
const watchlist: { userId: string; ticker: string; pro: boolean }[] = file
  ? (JSON.parse(readFileSync(file, "utf8")) as { userId: string; ticker: string; pro?: boolean }[]).map((w) => ({
      userId: String(w.userId),
      ticker: normalizeRatingTicker(String(w.ticker)),
      pro: w.pro === true,
    }))
  : [...eventsByTicker.keys()].flatMap((ticker) => [
      { userId: "local-demo-pro", ticker, pro: true },
      { userId: "local-demo-free", ticker, pro: false },
    ]);
const pro = new Set(watchlist.filter((w) => w.pro).map((w) => w.userId));
const deliveries = preparePreviewDryRunDeliveries({
  followers: watchlist,
  isPro: (id) => pro.has(id),
  isCovered: isRatingCovered,
  eventsByTicker,
});
const latest = [...eventsByTicker.values()].flat();

// Archive coverage: the real alert kinds (incl. Opportunity / Exceptional from the verified
// monthly flags) through the same watchlist + plan gate. Prepared locally, never stored or sent.
const archiveEvents = new Map<string, RatingAlertEvent[]>();
const archiveReplay: Record<string, number> = {};
for (const t of listRatingTickers().filter(isArchiveRatingCovered)) {
  const p = loadRatingPayload(t, { archiveOnly: true });
  if (!p) continue;
  archiveEvents.set(t, detectRatingAlertEvents(t, p.series));
  for (let i = Math.max(1, p.series.d.length - replay); i < p.series.d.length && replay; i++) {
    for (const e of detectRatingAlertEvents(t, p.series, i)) archiveReplay[e.kind] = (archiveReplay[e.kind] ?? 0) + 1;
  }
}
const archiveWatchlist = file
  ? watchlist.filter((w) => archiveEvents.has(w.ticker))
  : [...archiveEvents.keys()].flatMap((ticker) => [
      { userId: "local-demo-pro", ticker, pro: true },
      { userId: "local-demo-free", ticker, pro: false },
    ]);
const archiveDeliveries = prepareRatingAlertDeliveries({
  followers: archiveWatchlist,
  isPro: (id) => id === "local-demo-pro" || pro.has(id),
  isCovered: isArchiveRatingCovered,
  eventsByTicker: archiveEvents,
});
const archiveLatest = [...archiveEvents.values()].flat();
console.log(
  JSON.stringify(
    {
      dryRun: true,
      channel: "local_preview_dry_run",
      listings: Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.length])),
      latestClose: { events: latest.length, byKind: latest.reduce<Record<string, number>>((a, e) => ((a[e.kind] = (a[e.kind] ?? 0) + 1), a), {}) },
      watchlist: { follows: watchlist.length, users: new Set(watchlist.map((w) => w.userId)).size, proUsers: pro.size },
      deliveries: deliveries.length,
      deliveriesByUser: deliveries.reduce<Record<string, number>>((a, d) => ((a[d.userId] = (a[d.userId] ?? 0) + 1), a), {}),
      replay: replay ? { sessions: replay, events: replayEvents, byKind: replayCounts } : null,
      sample: latest.slice(0, 5).map(({ ticker, kind, eventKey, title, source }) => ({ ticker, kind, eventKey, title, source })),
      archive: {
        listings: archiveEvents.size,
        latestClose: { events: archiveLatest.length, byKind: archiveLatest.reduce<Record<string, number>>((a, e) => ((a[e.kind] = (a[e.kind] ?? 0) + 1), a), {}) },
        follows: archiveWatchlist.length,
        deliveries: archiveDeliveries.length,
        deliveriesByUser: archiveDeliveries.reduce<Record<string, number>>((a, d) => ((a[d.userId] = (a[d.userId] ?? 0) + 1), a), {}),
        replay: replay ? { sessions: replay, byKind: archiveReplay } : null,
      },
    },
    null,
    1,
  ),
);
