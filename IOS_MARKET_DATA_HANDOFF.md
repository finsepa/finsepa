# iOS Market Data Handoff

**Source of truth:** Finsepa **web** market-data contract as of Phase **2.7.1** (2026-12-18)  
**Constraint:** Document only — **do not implement or modify iOS in this phase**.

Companion: `WEB_MARKET_DATA_RELEASE_REPORT.md`, `API_OPTIMIZATION_RESULTS.md`, `MARKET_DATA_AUDIT.md`.

**Readiness:** iOS implementation may start against this contract. Public tip=tiingo redistribution remains a separate licensing gate.

---

## 1. Provider routing

| Instrument class | Live / tip | Intraday charts | Historical charts | Notes |
|---|---|---|---|---|
| US equity / ETF | Tiingo tip when `LIVE_TIP_PROVIDER` **and** `NEXT_PUBLIC_LIVE_TIP_PROVIDER` are `tiingo` (code default is `yahoo`) | Tiingo 1m bars when mapped | EODHD / cached | Map via equity symbol helpers; reject crypto-catalog bleed |
| Cash index (`.INDX`) | Yahoo (**forced**, independent of tip env) | Yahoo / EOD | EOD | Tiingo has no cash index tip |
| Crypto | Crypto exchange APIs (not equity tip) | Continuous crypto candles/charts | Crypto history | Never call equity tip for BTC/ETH/… |
| Portfolio marks | RTH tip overlay when enabled; else EODHD realtime; **official close** outside RTH | — | EOD for Dietz/NAV | Primary ≠ EH secondary |
| EH secondary header | **Configured tip first** (`extendedHoursTipProviderOrder`: tip=tiingo → Tiingo, Massive, Yahoo) then EODHD live-v2 eth | — | — | Only real extended prints (`hasLiveExtendedPrint`); never frozen 16:00 close |

Kill switches: process/runtime provider controls (Yahoo/Tiingo upstream enable). Honor the same semantics on iOS if calling shared backends.

**Prod gate for Tiingo tip:** set **both** `LIVE_TIP_PROVIDER=tiingo` and `NEXT_PUBLIC_LIVE_TIP_PROVIDER=tiingo` (must match). Code default when unset is `yahoo`. Tiingo redistribution rights are a separate product/legal decision (see `.env.example`) — not implied by technical readiness.

---

## 2. API endpoints & response schemas (web)

Auth: most market routes require session cookies / Bearer equivalent — unauthenticated → **401**.  
**Exceptions (public + CDN):** `GET /api/equities/live-quotes` (`s-maxage=15`), `GET /api/crypto/live-quotes` (`s-maxage=10`), and `GET /api/stocks/[ticker]/header-meta` (warm cache). Do **not** treat CDN `asOfSec` / cache age as the trade event time — use each quote’s `t` / `quotedAtSec`.

### Live

| Method | Path | Purpose | Key fields |
|---|---|---|---|
| GET | `/api/stocks/[ticker]/live-price` | Equity tip / spot | `price`, `previousClose`, `source`, `stale`, `quotedAtSec` |
| GET | `/api/stocks/[ticker]/extended-hours` | EH / overnight secondary | `quote` with change vs **official regular close**; `hasLiveExtendedPrint` |
| GET | `/api/equities/live-quotes?symbols=A,B&hubs=0` | Batched tips ≤80 | compact `{asOfSec, quotes{SYM:{p,o,s,stale?,t}}}`; `hubs=0` skips index hubs |
| GET | `/api/crypto/[symbol]/live-price` | Crypto spot | `price`, `quotedAtSec`, `source` |
| GET | `/api/crypto/live-quotes` | Crypto batch | `{asOfSec, quotes{BASE:{p,o(utcOpen),s}}}` |
| POST | `/api/watchlist/enrich` | Snapshot enrich | body `{tickers[]}`; live overlay is client-side tip batch |

### Charts

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/stocks/[ticker]/chart?range=1D\|5D\|…&series=price\|marketCap\|return` | Line chart points |
| GET | `/api/stocks/[ticker]/candles?range=…&v=3` | Candle OHLC |
| GET | `/api/crypto/[symbol]/chart?range=…&series=…` | Crypto line (1D display = 24H; `1W` aliases 5D) |
| GET | `/api/crypto/[symbol]/candles?…` | Crypto candles |
| GET | `/api/index/[symbol]/chart?…` | Index charts |

Chart JSON: `{ ticker, range, series, points: [{ time, value, sessionDate?, … }], liveSessionMinute?: boolean }`.  
Candles: `{ candles: [{ time, open, high, low, close, … }], interval, live }`.  
Do not expect a `debug` field on chart responses (removed for release hygiene).

### Portfolio / workspace (private)

| Method | Path | Notes |
|---|---|---|
| GET/PUT | `/api/portfolio/workspace` | Per-user; never share across accounts |
| POST | `/api/portfolio/live-quotes` | Holdings marks `{prices:{SYM:number\|null}}`, `no-store` |
| POST | `/api/portfolio/dietz-returns` | EOD Modified Dietz — not live MTM |
| GET | `/api/portfolios/listings` | Public directory (auth-gated) |

Exact TypeScript types live under `lib/market/*-shared.ts`, `equity-live-quotes-shared`, `stock-chart-types`, crypto candle shared types — **mirror these**, do not invent parallel shapes.

---

## 3. Instrument identity

1. Canonicalize tickers (trim, upper-case).  
2. Crypto catalog symbols must route to **crypto** APIs only (`allowsEquityProviderRouting` / crypto logo catalog guards).  
3. Bare `BTC`/`ETH` must **never** be Tiingo US equity tips (~$20 trap).  
4. Feel-test aliases (`TSLA_TIINGO`, etc.) are web-dev only — do not ship to iOS prod.  
5. Punctuation tickers (`BRK-A`, `BRK-B`) are first-class.

---

## 4. Quote timestamp acceptance

Shared rules in `lib/market/live-quote-acceptance.ts`:

- Compare candidates by **channel** (`regular_live` vs EH channels).  
- Prefer newer `quotedAtSec` when same identity.  
- Reject older prints overwriting fresher accepted quotes.  
- Do not treat `stale: true` last-good as “live” in UI labeling.  
- Measure **data age** separately from **poll attempt** age.

iOS should implement the same acceptance predicate or call the same backend endpoints that already apply it.

---

## 5. Shared quote semantics

| Term | Meaning |
|---|---|
| Official close | Most recent completed regular session official close |
| Previous official close | Prior session’s official close (daily change baseline in RTH) |
| Tip / live | Latest accepted regular_live tip during RTH |
| EH / overnight secondary | Separate row; % change vs **latest official regular close**, not an arbitrary `prevClose` field without provenance |
| Snapshot | Screener/cron layer — may lag tip; do not label as live |

---

## 6. Trading session behavior

US equity sessions (America/New_York): `pre` · `regular` · `afterhours` · `overnight` · `closed` (weekend/holiday).

Web chrome: session pill (e.g. `Overnight · Pre-market in …`).  
Holiday / early-close calendars: `us-equity-exchange-holidays` helpers.

iOS must use the **same** session clock for labels and for whether primary shows tip vs close.

---

## 7. Regular vs extended-hours presentation

- **Primary row (outside RTH):** official close + RTH daily change vs previous close.  
- **Secondary row:** EH/overnight last + change vs **official close**; moon / session timestamp.  
- Never promote EH last into primary outside RTH.  
- Portfolio **primary mark** follows official close outside RTH (fixture E).

---

## 8. Chart timeframe rules

### US equities / ETFs

| Range | Rule |
|---|---|
| 1D | Regular session only — **no** EH contamination. Outside RTH, chart tip is pinned to the **official EOD close** for that session (not delayed bulk last-trade; not overnight tip). |
| 5D | Up to five applicable regular sessions; partial current day OK |
| 1M+ | Daily/weekly history; correct adjustment basis |

### Crypto

- Continuous; 24H semantics for short range; **no** US equity session reset.

### Indices

- Yahoo/EOD path; close-oriented presentation.

---

## 9. Chart cache identity

Client cache key = **full request path** (symbol + range + series + candles version).  
Request generation / shared in-flight: aborting one consumer must not cancel others.  
Do not reuse another symbol’s series even briefly.  
Idle multi-range prefetch was **removed** (Phase 2.6.2) — prefer on-demand + optional single-range intent prefetch with debounce.

Web race protection (Phase 2.7.1): `chartRequestGenRef` + `AbortController` + `applyChartPointsIfCurrent` + `chartPointsMatchSessionYmd` + `shouldAcceptLiveSpotForChartTail` + full-path client cache keys.  
`buildChartRequestIdentity` remains available for tests / explicit matching; PriceChart no longer constructs-and-discards it.  
Responsive charts: **do not remount** on plot-height-only changes; skip zero-width/height frames and `resize` on the next positive size (`shouldApplyChartResize`).

---

## 10. Portfolio valuation rules

| Metric | Source / rule |
|---|---|
| Holding market value | Quantity × mark (tip in RTH when enabled; else policy) |
| Outside RTH mark | Official close (not EH) for primary valuation |
| Avg cost / remaining cost / unrealized | Ledger engine |
| Modified Dietz / TWR | EOD / contribution-weighted — **not** identical to live MV |
| Missing quote | Keep prior; **never** zero the holding |

Document live MV vs Dietz NAV as **different metrics** in UI copy.

---

## 11. Watchlist batching

- Max tip batch: **80** (`EQUITY_LIVE_QUOTE_MAX_BATCH`).  
- ~10 index hubs reserved when markets chrome active; `hubs=0` when inactive.  
- Client fair extras rotation: priority `0` focused · `1` portfolio · `2` watchlist · `3` fill; age + epoch rotation; reserve slots so large portfolios cannot permanently starve watchlist.  
- Poll: **15s** open / **60s** closed; pause when app backgrounded (mirror `document.hidden`).  
- Deduplicate symbols across consumers.

---

## 12. Error handling

| Condition | Expected |
|---|---|
| HTTP 429 / 5xx | Last-good stale OK if marked stale; circuit breaker |
| Empty / malformed quote | Reject; keep prior accepted |
| Partial batch | Update present symbols only; missing stay eligible next rotation |
| Offline | Keep last-known-good; no fake zeros |
| Recovery | Resume polls; no request storm |

---

## 13. Refresh behavior

| Surface | Cadence (web) |
|---|---|
| Asset live-price | ~5–15s depending on forming/allowlist |
| EH header | When session eligible |
| Equities tip batch | 15s / 60s |
| 1D chart poll | ~30s RTH forming |
| Crypto live | ~10s class |

Do **not** increase frequency for “freshness theater.” Background must stop market polls.

---

## 14. Known limitations (carry into iOS planning)

1. No guaranteed cross-device/cross-isolate tip memory without new infra.  
2. Screener snapshots can lag tip.  
3. Outside RTH, 1D chart tip should match official close after snap; if EOD for that session is unavailable, the last intraday print may remain until EOD lands.  
4. Fair rotation guarantees opportunity, not identical freshness for 500 symbols.  
5. RTH/pre/AH live UI still needs dedicated clock-window QA on both platforms.  
6. Public CDN tip batches can be up to ~15s stale at the edge — use quote event timestamps.  
7. Asset pages may run multiple pollers (header live-price, EH, 1D chart, plus shared batch) — do not invent a fourth unmanaged poller.  
8. Multi-session 12a–8p 1D remains product-off (`usesStock1DMultiSessionChart` → false).

---

## 15. Reusable test fixtures / scripts

| Asset | Path |
|---|---|
| Quote acceptance | `lib/market/live-quote-acceptance.test.ts` |
| Instrument identity / bleed | `lib/market/instrument-identity.test.ts` |
| Session / holidays | `lib/market/us-equity-market-session.test.ts`, `us-equity-exchange-holidays.test.ts` |
| EH header pick / presentation | `stock-extended-hours-header-pick.test.ts`, `stock-session-header-presentation.test.ts` |
| Fair rotation | `equity-live-quotes-rotation.test.ts`, `scripts/api-cost-audit/fair-rotation-sim.mjs` |
| Chart race / identity / cache | `lib/chart/chart-race-harness.test.ts`, `chart-request-identity.test.ts`, `client-chart-json-cache.test.ts` |
| Chart resize recovery | `lib/chart/chart-resize-recovery.test.ts` |
| 1D official-close pin | `lib/market/stock-1d-official-close.test.ts`, `stock-1d-official-close-shared.ts` |
| EH tip order / tip env | `extended-hours-tip-order.test.ts`, `live-tip-provider.test.ts` |
| Portfolio math / Dietz / EH mark | `lib/portfolio/portfolio-holding-math.test.ts`, `npm run portfolio:test` |
| Overnight live tip probe | `scripts/validate-us-equity-session.mjs` |
| Release scorecard | `WEB_MARKET_DATA_RELEASE_REPORT.md` |

---

## 16. iOS implementation stance

- Prefer **calling the same Next/API contracts** over re-implementing provider fan-out on-device.  
- If native polling is required, copy **acceptance**, **session**, **batch cap**, and **EH baseline** rules exactly.  
- Do not invent a third price definition for “live.”  
- Start iOS work against this handoff after accepting Phase 2.7.1 **WEB TECHNICAL READINESS** / **IOS IMPLEMENTATION READINESS**.  
- Do not assume **PUBLIC RELEASE READINESS** for tip=tiingo without licensing sign-off.
