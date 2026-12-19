# Portfolio live valuation audit (Web)

Scope: Home dashboard (total value, period P/L, aggregate chart, portfolio cards, contributors), Portfolio Overview (All / combined / individual: Value cards, Assets/Holdings table, allocation, value chart), and asset-page position cards. Follows `MARKET_DATA_AUDIT.md` Phase 2.5 policy: US equities/ETFs mark on regular-session prints only, official close outside regular hours; crypto 24/7.

Local only: no deploy, git writes, DB writes, or portfolio changes.

## Data flow (after)

1. **Price sources.** Every source is converted to a session-tagged mark `{price, kind, sessionYmd, asOfSec}`. The kinds are `regular_live`, `official_close`, `crypto_live` and `reference`. The sources are:
   - the batch `POST /api/portfolio/live-quotes`, which now returns `marks` alongside `prices`;
   - the shared equity tip store (`useEquityLiveQuotes`);
   - the shared crypto poller;
   - Overview EOD performance;
   - the sessionStorage quote session.
2. **One accepted mark per symbol.** The provider keeps a single accepted mark per symbol (`holdingMarks`, `lib/portfolio/portfolio-live-marks.ts`, `acceptPortfolioMark`). Acceptance rules:
   - A real mark always beats `reference`.
   - A later equity session beats an earlier one.
   - Within a session, the official close is final.
   - Regular prints and crypto ticks only move forward in `asOfSec`.
3. **Display holdings derive from the accepted marks.** The flow is raw holdings, then accepted marks, then the combined-portfolio merge. Home, Overview cards, the Assets table, allocation, asset position cards and contributors all read these same holdings.
4. **Value chart.** The chart keeps server history (EOD and hourly) untouched. Only its latest point is put onto the same accepted marks (`lib/portfolio/portfolio-chart-live-tail.ts`):
   - **Replace** when the last point already represents the valuation session or day.
   - **Append** when the valuation is newer.
   - Profit and return are recomputed with the server's window and cash-flow rules. Period windows use Modified Dietz from the implied start value; ALL/inception uses lifetime equity P/L.
   - Home's period P/L header reads the same tail point.

## Findings

| ID | Before | After |
|---|---|---|
| G1 | Overview EOD performance (last daily close) overwrote live regular-session marks. A fingerprint guard then blocked the tip from re-applying, and it also bumped the quote-session TTL. | EOD rows become `official_close` (tagged with the bar date) or `reference`. They can never replace a newer session or a live mark, and never bump the TTL. |
| G2 | A slow or out-of-order batch response replaced newer marks and restored the request-time holdings list. | Responses apply prices onto current holdings only, and marks go through the accepted-mark rules, so an older response is rejected. |
| G3 | Marks had no session tag. Extended-hours or prior-session prints at the boundary could mark NAV. A stale "last good" tip could mark it too. | The server and client both require prints stamped inside today's 09:30–close window and not stale. Outside regular hours only the official close is used. EODHD realtime is now called only for symbols Tiingo missed. |
| G4 | The chart's latest point and Home's period P/L came from server history, so they disagreed with the live Value cards. | The tail is on the same marks. It is skipped when any mark is missing, `reference`, stale crypto (older than 15 minutes) or from the wrong session, when a custom asset is held, when holdings disagree with the ledger, or when a transaction is dated after the valuation day. |
| G5 | Nothing re-quoted at the open or close, or when a tab resumed. | One batch re-quote runs when the session flips (regular to closed and back) and on visibility resume after the 3-minute TTL, on portfolio routes only. It reuses the existing route, so no new polling. |
| G6 | Contributors' 1D value used the watchlist price, which can be an extended-hours print. | It uses holding values on the accepted marks. |

## Event-time hardening (QA follow-up)

The rule: a missing event time is never promoted to "now" for equities.

| Case | Before | After |
|---|---|---|
| Tip or realtime print with no timestamp | `equityRegularLiveMark` used wall-clock now, so the print looked like a current regular-session mark. | Rejected. A regular mark needs its own event time inside today's 09:30–close window. |
| Feed stamped fetch time | Tiingo snapshot, Massive and Yahoo fall back to fetch time when the row has no timestamp; the shared store and `/live-price` then carry that as an event time. | Additive `quotedAtInferred` flag, `ti: 1` on the `/api/equities/live-quotes` wire and `quotedAtInferred` on `/live-price`. It is carried through acceptance and the store, and portfolio marks reject it. Massive only counts a timestamp that belongs to the chosen price. |
| Official close date | Any `priceDate` became `official_close`. | Only when `priceDate` ≤ the last completed regular session. A partial "today" bar or a future-dated row stays `reference`. |
| Structural validity | Kinds were loosely checked. | `regular_live` needs a session plus `asOfSec` within that session's window, `official_close` needs a session and no time, `crypto_live` needs a time, and `reference` has neither. Applies to wire, sessionStorage and in-memory marks. |
| Equal timestamps | A later arrival won. | The accepted mark is kept (matching the shared store's rule). The first official close for a session and the first reference fill are also kept. |
| Valuation time | During RTH or with crypto, the tail sat at now. | The tail sits at the latest mark's own event time (official close → that session's close). A quiet tape no longer slides to now. |

Unchanged:
- historical and closed-period points, scrub values on earlier points, cash flows, cost basis and benchmark;
- server Modified Dietz;
- the chart cache, which never stores the tail.

## Post-close gap (final Web pass)

Before this pass, from 16:00 until EODHD published the day bar (about an hour), a cold load priced equities at the prior session's official close. Nothing told the user, so that close read as today's.

**Server (`fetchPortfolioLiveMarksUsd`).** Outside regular hours, for equities whose mark is still from an earlier session than `lastCompletedUsRegularSessionYmd(now)`, it now looks for verified same-session evidence:
- a Tiingo snapshot print first, then EODHD realtime;
- only for those gap symbols, so no extra provider calls once the EOD row is current.

A print counts (`equityLastRegularPrintMark`) only if all of these hold:
- the event time is real (not inferred) and the print isn't a stale last-good;
- the event time is on that session date and inside its 09:30–close window, with early closes handled (13:00);
- the event time is at most 120 s in the future.

So extended-hours, untimed and prior-session prints never qualify. An accepted print becomes a `regular_live` mark for that session. With no evidence, the prior close stays tagged with its own session; nothing is invented. Legacy `prices` is unchanged, and iOS or other consumers see the same shape.

**Client (provider).**
- Home and Portfolio now reuse cached session marks only outside regular hours, and only marks already on the expected session (a verified last regular print or an official close). A reload in the gap therefore never drops back to the prior close. Session prices are still not painted first, as before.
- `expectedEquitySessionYmd` is exposed on the workspace context and updated on the existing 30 s session clock.
- `portfolioPendingMarks` lists open US equity positions whose accepted mark is on an earlier session, plus session-unknown `reference` fills. Missing marks, crypto, custom assets and closed positions are not flagged.

**Explicit last-known state.** Pending positions get a muted caption, for example "AAPL at Dec 17 close · Dec 18 close pending", or "… · live price pending" during regular hours. It appears:
- under Home's "Total net worth";
- on the Overview Value card (desktop and mobile);
- as a "Dec 17 close" line under the price in that holding's row.

The chart tail stays suppressed while anything is pending, as before.

**Automatic recovery.** This is the one justified addition to polling. While a position is pending outside regular hours and the tab is visible, the provider re-runs the existing batch quote every 5 minutes, capped at 24 attempts (about 2 hours) per session. It stops as soon as nothing is pending. During regular hours it relies on the live store and adds nothing. When the official close arrives through the performance `priceDate` (60 s cache), it is accepted as the same or a later session and is final. An unchanged merge returns the same ledger, so there's no render loop.

## Tests

- New tests: `lib/portfolio/portfolio-live-marks.test.ts` and `lib/portfolio/portfolio-chart-live-tail.test.ts`, both added to `npm run portfolio:test`. They use a mixed AAPL + BTC + cash ledger and cover:
  - regular, pre, post and weekend sessions;
  - out-of-order and post-close-gap marks;
  - the official close being final;
  - a reference fill never overriding (G1);
  - a same-day deposit not counted as profit;
  - inception versus period Dietz;
  - intraday append versus replace;
  - the guards.
- Hardening tests:
  - untimed and inferred prints;
  - an untimed late response vs. a timed print;
  - structural invalidity;
  - equal timestamps;
  - mixed partial batches and mixed-session valuations;
  - verified close dates;
  - no slide to now;
  - flag survival through the store wire and acceptance;
  - Tiingo rows without a timestamp (`lib/market/tiingo-http.test.ts`);
  - 1D and 1Y repeated ticks with an unchanged point count and history untouched.
- `lib/portfolio/portfolio-quote-session.test.ts`: marks round-trip through sessionStorage, and reference or mismatched marks are dropped.
- Post-close gap tests (`portfolio-live-marks.test.ts`, 9 new, 34 total):
  - 16:01 ET with Friday's row is pending and gets no tail;
  - a last regular print at 15:59:58 or exactly 16:00:00 qualifies, while EH (16:00:30), untimed, inferred, stale and prior-session prints don't;
  - evidence clears pending and values at the print time;
  - the official close replaces the evidence and is then final;
  - recovery to the official close, including a no-op re-merge;
  - early close on Fri 2026-11-27: 12:59:30 qualifies and 13:02 is rejected;
  - Friday evening and Saturday expect Friday's session;
  - Monday pre-market expects Friday's session, while Monday regular hours flag Friday's close;
  - closed, crypto, custom and missing-mark positions are not flagged, and reference fills are flagged without a date.
- Results:
  - Final pass: `portfolio:test` 226/226; marks, tail, session and Tiingo tests 66/66; `tsc` clean outside tests; no new ESLint errors in touched files (all remaining errors match HEAD); `next build` succeeds.
  - Previous pass: `portfolio:test` passes 217/217.
  - All `lib/portfolio/*.test.ts` plus the equity session, live-quote and Tiingo tests pass 172/173. The one failure is a pre-existing test that imports `vitest`, which isn't installed.
  - `tsc` is clean outside tests (test files have pre-existing `.ts`-extension import errors).
  - ESLint shows no new errors in touched files.
  - `next build` succeeds.
- Browser QA used an isolated fixture page, since deleted, with no auth or network. It drove the real `PortfolioValueHistoryChartPane` with real marks, valuation and tail on Sat 2026-12-19:
  - It appended a Saturday tail at exactly the cards' NAV.
  - A same-length BTC tick visibly re-rendered the last point and the axis.
  - An older BTC response, a reference AAPL fill and a prior-session AAPL close were all rejected, with cards and chart unchanged.
  - A second fixture pinned the clock to Mon 11:00 ET:
    - 1D: two ticks kept 4 points, and the line, the axis and the hover tooltip moved from $10,400 to $11,200 (= cards).
    - 1Y: 53 points stayed 53 after a tick, and the hover read $11,600 (= cards).
    - Untimed, inferred-time and equal-timestamp AAPL prints were all rejected.
  - Final-pass fixture (since deleted) on Sat 2026-12-19, with expected session Fri Dec 18:
    - The real `PortfolioHomePage` and `PortfolioPageView` rendered inside the real `PublicPortfolioViewProvider`, with a workspace-context override holding a marks ledger merged by `mergePortfolioMarks`.
    - A fetch interceptor served synthetic value-history and price points. It blocked every other `/api` call and all cross-origin requests, including a Supabase auth POST, so there were no listing PUTs, mutations or DB writes.
    - Pending step (AAPL at the Dec 17 close): Home showed $10,640 with the caption, and Overview showed the Value caption plus "Dec 17 close" under AAPL's price. The chart stayed on server history.
    - Evidence step (verified Dec 18 15:59:58 print, $252): the captions cleared. Value, net worth, the portfolio card, the AAPL row, Trading profit and a new Dec 18 chart tail all read $10,680 together.
    - Official step ($252.40): everything moved to $10,684.
    - A late prior-session batch was rejected, with nothing changed.
    - Renders and requests stayed flat over 5–10 s idle, so there was no loop. The 7 value-history POSTs on Overview are the chart's one-time range warm-up.
  - An authenticated session was deliberately not used: workspace hydration triggers the public-listing `PUT /api/portfolios/listings` sync, which is a DB write.

## Limitations

- In the post-close gap, if neither Tiingo nor EODHD has a timestamp-verified last regular print, positions show the prior close labelled as last-known until the official close publishes. Recovery retries stop after about 2 hours per session. After that, the existing resume refresh or the next session flip picks the close up.
- The server-side gap lookup has no isolated unit test, because it calls live providers. Its acceptance rule (`equityLastRegularPrintMark`) is unit-tested.
- Session-tagged `priceDate` on performance rows starts with new cache fills (60-second TTL). Older rows are treated as `reference`.
- The public-listing metric sync and the combined-edit listing payload still fire on holdings changes and use raw holdings (pre-existing write amplification, not changed here).
- Equities and crypto still share one portfolio "day": the tail date is the later of the UTC and New York dates when crypto is held, matching the server's mixed-portfolio boundary in `MARKET_DATA_AUDIT.md`.
- Crypto marks are stamped at receipt (poller snapshot or server response), because the crypto store carries no per-quote event time. This is bounded by the 15-minute crypto age guard.
- The shared equity store's own ordering still compares inferred stamps as event times (it is used by stock pages, so it was left unchanged). Portfolio marks ignore those prints, so the portfolio keeps its prior timed mark.

## iOS handoff

- **Response format.** `POST /api/portfolio/live-quotes` now returns `{ prices, marks }`. Each mark has the shape `{ p: price, k: kind, d: sessionYmd|null, t: asOfSec|null }`, with `k` one of `regular_live`, `official_close`, `crypto_live` or `reference`. `prices` is unchanged, so existing clients keep working.
- **Acceptance rules to mirror** (see `acceptPortfolioMark`):
  - real marks beat `reference`;
  - a later session wins;
  - within a session the official close is final;
  - otherwise only a strictly newer `t` wins (equal timestamps keep the existing mark).
- **Post-close gap:** outside regular hours, a `regular_live` mark whose `d` is the last completed session is a verified last regular print (official close pending). A mark whose `d` is earlier than the expected session is last-known: label it and don't draw a tail.
- **Never promote a missing timestamp to now:** treat untimed or `ti: 1` / `quotedAtInferred` prints as unusable for regular marks.
- **When to draw a chart tail:** only when every open position has an accepted mark for the expected session (today during regular hours, otherwise the last completed session), and crypto marks are no older than 15 minutes.
- **How to compute it:** apply the tail with `applyPortfolioChartLiveTail` semantics (replace or append; Dietz from start value = last.value − last.profit − flows).
