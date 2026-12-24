/**
 * Rating tab rendering by plan, end to end through the real plan gate and the shipped payload
 * builder on local fixtures (no network): Free sample → full rating, Free other stock → locked
 * card with no rating data, Pro → full rating, and the `ratingDate` deep link. Skipped without
 * the private local data dir.
 *   npx tsx --test components/stock/rating/rating-access-render.test.tsx
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import { before, test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import type { RatingHandlerDeps } from "@/lib/finsepa-rating/handler";

const HAVE_DATA = ["MSFT", "AAPL"].every((t) =>
  existsSync(path.join(process.cwd(), "data/finsepa-rating/generated/tickers", `${t}.json`)),
);

let handler: typeof import("@/lib/finsepa-rating/handler");
let client: typeof import("@/lib/finsepa-rating/rating-client");
let StockRatingTab: typeof import("@/components/stock/rating/stock-rating-tab").StockRatingTab;
let store: typeof import("@/lib/finsepa-rating/store.server");

before(async () => {
  if (!HAVE_DATA) return;
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) =>
    r === "server-only" ? {} : load(r, ...a);
  process.env.FINSEPA_RATING_STORAGE = "local";
  handler = await import("@/lib/finsepa-rating/handler");
  client = await import("@/lib/finsepa-rating/rating-client");
  store = await import("@/lib/finsepa-rating/store.server");
  ({ StockRatingTab } = await import("@/components/stock/rating/stock-rating-tab"));
});

function deps(pro: boolean): RatingHandlerDeps {
  return {
    resolveViewer: async () => ({ userId: "u1" }),
    resolveIsPro: async () => pro,
    isCovered: (t) => store.isRatingCovered(t),
    loadPayload: async (t) => store.loadRatingPayload(t),
  };
}

/** Real gate response → the tab's same-tab cache → server-rendered markup. */
async function render(ticker: string, pro: boolean, focusDate: string | null = null) {
  const res = await handler.handleRatingRequest(ticker, deps(pro));
  const body = await res.json();
  const endpoint = `/test/${pro ? "pro" : "free"}/${ticker}`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: res.status })) as typeof fetch;
  try {
    await client.fetchRating(endpoint);
  } finally {
    globalThis.fetch = realFetch;
  }
  const html = renderToStaticMarkup(<StockRatingTab ticker={ticker} endpoint={endpoint} isActive focusDate={focusDate} />);
  return { status: res.status, body, html };
}

test("Free: sample stock renders the full rating", { skip: !HAVE_DATA }, async () => {
  const { status, body, html } = await render("MSFT", false);
  assert.equal(status, 200);
  assert.equal(body.access, "full");
  assert.match(html, /data-testid="finsepa-rating"/);
  assert.match(html, /data-testid="rating-score-value"/);
  assert.doesNotMatch(html, /finsepa-rating-locked/);
});

test("Free: other covered stock renders the locked card, samples only, and no rating data", { skip: !HAVE_DATA }, async () => {
  const { status, body, html } = await render("AAPL", false);
  assert.equal(status, 403);
  assert.deepEqual(Object.keys(body).sort(), ["access", "samples", "ticker"]);
  assert.match(html, /data-testid="finsepa-rating-locked"/);
  assert.doesNotMatch(html, /rating-score-value|rating-score-zone|data-testid="finsepa-rating"/);
  assert.match(html, /See AAPL&#x27;s rating with Pro/);
  assert.match(html, /Your Free plan includes these sample ratings only:/);
  assert.match(html, /alerts you when ratings change for stocks on your watchlist/);
  for (const t of ["GOOGL", "META", "MSFT"]) assert.match(html, new RegExp(`href="/stock/${t}\\?tab=rating"[^>]*>${t} rating<`));
  assert.match(html, /href="\/account\/plans"/);
});

test("Pro: any covered stock renders the full rating", { skip: !HAVE_DATA }, async () => {
  const { status, body, html } = await render("AAPL", true);
  assert.equal(status, 200);
  assert.equal(body.access, "full");
  assert.match(html, /data-testid="rating-score-value"/);
  assert.doesNotMatch(html, /finsepa-rating-locked/);
});

test("deep link: ratingDate opens the chart on the 1Y range; default range otherwise", { skip: !HAVE_DATA }, async () => {
  const { body } = await render("AAPL", true);
  const days: string[] = body.series.d;
  const focus = days[days.length - 30]!;
  const selected = (html: string) =>
    [...html.matchAll(/<button[^>]*aria-(?:pressed|selected|checked)="true"[^>]*>([^<]+)</g)].map((m) => m[1]);
  const focused = selected((await render("AAPL", true, focus)).html);
  const plain = selected((await render("AAPL", true)).html);
  assert.ok(focused.includes("1Y"), `focused: ${focused.join(",")}`);
  assert.notDeepEqual(focused, plain);
});
