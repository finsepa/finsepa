# Finsepa Market Data Stability & Accuracy Audit

**Phase:** 1 — Investigation only (no application code changes)  
**Scope:** Web application only (iOS out of scope)  
**Audit date:** 2026-12-17  
**Environment context:** Local `.env.local` with `LIVE_TIP_PROVIDER=tiingo` / `NEXT_PUBLIC_LIVE_TIP_PROVIDER=tiingo`; US equities session was **regular** (America/New_York) at measurement time (~15:36 UTC / ~11:36 ET / ~19:36 Asia/Dubai).

---

## 1. Executive summary

Finsepa’s market-data stack is a **multi-provider, multi-cache, multi-poller** system. Live equity tips currently prefer **Tiingo** when `LIVE_TIP_PROVIDER=tiingo`; cash indices force **Yahoo**; historical charts and portfolio marks still lean heavily on **EODHD** (plus cron/`market_snapshot`); crypto live quotes use a **separate** WS/REST path (Binance/Kraken/OKX + EODHD), not the equity tip layer.

Recent tip=tiingo work correctly fixed a class of **prior-session day-cache freezes** for non-allowlist equities (RACE/SPOT/NFLX) during RTH. That path is now intentionally uncached for forming-session 1D. Remaining systemic risks are larger than that single bug:

1. **P0 — Asset-class bleed:** `tiingoSymbolForEquity("BTC"|"ETH"|…)` accepts bare crypto tickers as US equities. Runtime tip for `BTC` returned **~$19.96** (equity), not Bitcoin. Forming-session chart gates also flip **true** for those symbols under tip=tiingo.
2. **P0/P1 — Cross-surface price divergence by design:** Asset header/tip uses Tiingo; portfolio live marks use **EODHD realtime**; screener/markets often use **snapshot** layers; extended-hours header uses **Yahoo**. Same ticker can disagree across pages without a shared quote store or timestamp ordering.
3. **P1 — Chart flash / wrong first paint:** Dual offscreen + visible `PriceChart` instances, SSR 1D seeds, client SWR chart cache, and `mounted`-only cancellation (no AbortController / request generation) can briefly show prior-session or previous-range data. Skeleton mitigation is **hardcoded to AAPL/NVDA/GOOGL only**.
4. **P1 — Session policy incomplete for tip=tiingo:** Multi-session 1D is hard-disabled (`usesStock1DMultiSessionChart` → `false`). Tip=tiingo RTH uses forming-session semantics; pre/AH charts for mapped equities avoid prior-session freeze but EH **header** still Yahoo-driven. Overnight tip behavior differs from overnight chart branch.
5. **Architecture is stabilizable without a rewrite**, but it needs a **single asset-class router**, **timestamp-monotonic quote merge**, and **chart request identity** (symbol+range+series generation) before feature work resumes.

**Verdict:** Do not treat the Tiingo tip cutover as “done.” Equity tip quality looks healthy for AAPL/NVDA/… at runtime; **symbol mapping and surface consistency** are the highest-risk residual defects.

---

## 2. Current architecture and data flow

### 2.1 Providers (verified)

| Provider | Primary uses | Kill / control |
|---|---|---|
| **Tiingo** | Equity/ETF live tip (`getLiveEquityTip`), 1m/intraday 1D–5D charts when tip=tiingo (`tiingo-intraday-charts`, `getLiveEquity1dBars`) | `provider-runtime-controls` → `tiingoUpstreamEnabled`; env `LIVE_TIP_PROVIDER` |
| **Yahoo** | Cash indices tip/spot (`forceYahooIndex`), EH quotes, last-good fallback, some feel-test paths | `yahooUpstreamEnabled`; env tip default historically `yahoo` |
| **EODHD** | Historical EOD/intraday charts, fundamentals, screener batches, portfolio realtime marks, WS minute store (when tip≠tiingo allowlist) | Hourly budget (`FINSEPA_EODHD_MAX_REQUESTS_PER_HOUR`) |
| **Binance / Kraken / OKX** | Crypto live quotes / WS minute quality | Crypto-specific modules |
| **Massive** | Feel-test / optional tip | `LIVE_TIP_PROVIDER=massive` or feel-test aliases |
| **Supabase `market_snapshot`** | Cron snapshots, screener universe, provider kill switches | Service-role reads |

### 2.2 Tip / live provider resolution

```
Client/Server → resolveLiveTipProvider(ticker?)
  feel-test alias (massive|tiingo|yahoo) wins
  else LIVE_TIP_PROVIDER ?? NEXT_PUBLIC_LIVE_TIP_PROVIDER ?? "yahoo"

getLiveEquityTip(symbol)
  cash .INDX with no Tiingo map → force Yahoo
  tip=tiingo → fetchTiingoUsStockLiveQuote(mappedSymbol)
  tip=massive → Massive then Yahoo fallthrough
  tip=yahoo → Yahoo chart last quote
```

Key files:

- `lib/market/live-tip-provider.ts` (L15–30)
- `lib/market/live-equity-tip-provider.ts` (L138–208)
- `lib/market/tiingo-equity-symbol.ts` (L10–33)
- `lib/market/stock-1d-live-minute-chart-tickers.ts` (L9–125)
- `lib/market/provider-runtime-controls.ts`

### 2.3 End-to-end flows (simplified)

**Stock / ETF asset page (tip=tiingo, RTH):**

1. SSR `stock-page-initial-data` seeds header + optional 1D chart points.
2. Header polls `/api/stocks/[ticker]/live-price` (~5s forming / ~15s otherwise) → `getStockSpotQuoteForApi` → Tiingo tip first.
3. Visible `PriceChart` + optional **offscreen** header `PriceChart` share `fetchShared1DChartJson` (20s TTL).
4. Chart API `/api/stocks/[ticker]/chart` → `getStockChartPointsForApi` → during RTH price 1D: **uncached** Tiingo/EODHD loader (`ws-regular-uncached` branch).
5. Client 1D poll (~30s) refreshes points; tip pin may merge live spot onto last bar when gated.

**Index page:** Yahoo tip for GSPC/NDX/DJI/VIX; Tiingo symbol map returns `null`; forming gates false.

**Crypto page:** Separate `/api/crypto/...` chart + live-price; **must not** use equity tip. Risk: bare `BTC`/`ETH` still map through equity helpers if invoked.

**Portfolio:** `portfolio-live-quotes-server` → EODHD realtime batch (not Tiingo tip).

**Watchlist / Markets / Screener:** `useEquityLiveQuotes` / snapshot layers / `simple-market-layer` — often batched tips or cron snapshots, not the asset-page chart path.

### 2.4 Caching layers

| Layer | Mechanism | Notes |
|---|---|---|
| Next `unstable_cache` | Hot 60s, live spot 15s, prior-session 1D day, identity/warm tiers | `lib/data/cache-policy.ts` |
| HTTP `Cache-Control` | private no-store / chart stream / warm chart | Chart route sets no-store for live forming |
| Process tip cache | `sharedLiveCacheGet` TTL | Tip coalescing |
| Tiingo/Yahoo metrics | Negative cache, circuit breaker, last-good | `tiingo-metrics`, Yahoo equivalents |
| Client chart JSON | `fetchChartJsonCached` TTL + stale-while-revalidate | Path-keyed; max 80 entries |
| Shared 1D chart map | 20s in-module Map in `PriceChart` | Dedupes dual mounts |
| Browser / CDN | Auth’d private routes | Chart requires auth (401 unauthenticated) |
| Supabase snapshots | Cron write / app read | List surfaces |

### 2.5 Feature flags / kill switches

- `LIVE_TIP_PROVIDER` / `NEXT_PUBLIC_LIVE_TIP_PROVIDER`
- Feel-test aliases (`TSLA_TIINGO`, etc.) via `stock-feel-test-aliases`
- `STOCK_1D_LIVE_MINUTE_CHART` allowlist override
- `PROVIDER_RUNTIME_CONTROLS_KEY` in `market_snapshot` (Yahoo/Tiingo upstream enable)
- `usesStock1DMultiSessionChart` hard-coded **false** (feature parked)

---

## 3. Provider matrix (by asset class)

| Capability | Stocks (US) | ETFs (US) | Crypto | Cash indices |
|---|---|---|---|---|
| **Live price** | Tiingo tip (if tip=tiingo + mapped); else WS/EODHD | Same as stocks | Crypto live quotes (exchange REST/WS); **not** Tiingo equity tip | Yahoo (forced) |
| **Historical / multi-range chart** | EODHD (+ Tiingo 1D/5D when tip=tiingo) | Same | Crypto chart loaders / EODHD crypto | Index chart + Yahoo/EODHD |
| **Previous close** | Tip + EODHD session base (Tiingo/Massive prefer tip prevClose) | Same | Crypto baseline (24h / calendar — path-specific) | Yahoo |
| **Daily change** | Derived from price vs prior close on each surface | Same | Path-specific | Yahoo / snapshot |
| **Extended hours** | Header: Yahoo EH quote; chart multi-session **off** | Same | N/A (24/7) | US cash indices: RTH tip only |
| **1D chart (RTH)** | Forming session: Tiingo 1m unadjusted (tip=tiingo) or WS allowlist | Same | Crypto 1D live path | Index 1D (not Tiingo equity charts) |
| **Technical indicators** | Stock key-indicators / Yahoo-ish paths (separate from tip) | Same | Limited | Index-specific |
| **Market session status** | `getUsEquityMarketSession` America/New_York + holiday calendar | Same | Always open (UI may still show US equity badge if misrouted) | Same NY clock for US indices |

**Ranges actually supported (stocks):** `1D`, `5D`, `1M`, `6M`, `YTD`, `1Y`, `5Y`, `ALL` — **no `3M`**, **no `MAX`** (`lib/market/stock-chart-types.ts` L1).

---

## 4. Market session behavior matrix

Sessions are computed in **`America/New_York`**, independent of the user’s local timezone (including Dubai). Verified via `getUsEquityMarketSession` using `Intl` `America/New_York` parts + `isUsEquityExchangeHolidayYmd`.

| Wall clock (ET) | Session | Stocks/ETFs tip=tiingo | WS allowlist (tip≠tiingo) | Crypto | US cash indices |
|---|---|---|---|---|---|
| 00:00–04:00 | closed | Overnight tip allowed in tip API; chart often prior-session / Tiingo uncached outside RTH for mapped | Prior / post rules by allowlist | 24/7 | No tip outside RTH (US cash) |
| 04:00–09:30 | pre | EH header Yahoo; 1D not forming Tiingo RTH | Uncached pre for allowlist | 24/7 | No tip |
| 09:30–16:00 | regular | **Forming** Tiingo RTH chart + ~5s tip poll | WS minute pipeline + chart poll | 24/7 | Yahoo tip RTH |
| 16:00–20:00 | post | Tip may continue; Tiingo RTH forming **false**; EH header | Post-market chart/tail for allowlist | 24/7 | No tip |
| Weekends / holidays | closed | Prior-session chart cache for non-special paths | Frozen / prior | 24/7 | Closed |

**Dubai users:** Session badges and chart axes use NY; local clock only affects when the browser is “open overnight” relative to the user. No Dubai-specific session bug found in session helpers; risk is **stale client state after long idle**, not wrong timezone math.

**Policy gaps (recommend clear product rules in Phase 2):**

1. What is “the” price during pre/AH — last RTH, Yahoo EH, or Tiingo 24x5?
2. Crypto daily change — rolling 24h vs UTC midnight vs NY midnight.
3. Whether tip=tiingo should ever show pre/AH on the **chart** (multi-session currently forced off).

---

## 5. Price consistency findings

### Confirmed defects

#### MDA-001 — Crypto tickers accepted as Tiingo equities (wrong asset price)

| Field | Value |
|---|---|
| **Severity** | **P0** |
| **Affected** | Any equity tip / forming-session gate path invoked with `BTC`, `ETH`, `SOL`, etc. |
| **Asset classes** | Crypto misclassified as equity |
| **Files** | `lib/market/tiingo-equity-symbol.ts` L10–33; `lib/market/stock-1d-live-minute-chart-tickers.ts` L9–13, L105–124; `lib/market/live-equity-tip-provider.ts` L167–177 |
| **Root cause** | `tiingoSymbolForEquity` only excludes `.INDX` / cash indices; bare `BTC`/`ETH` match `^[A-Z][A-Z0-9-]*$` and map 1:1 to Tiingo **equity** symbols. |
| **Evidence (runtime, 2026-12-17)** | `fetchTiingoUsStockLiveQuote("BTC")` → **price ≈ 19.96**; `ETH` → **≈ 13.88**. `usesStock1DLiveFormingSessionChart("BTC")` → **true** under tip=tiingo RTH. |
| **User impact** | Misleading live price if equity tip APIs are hit for crypto symbols; wrong forming-session chart behavior if stock pipeline is reused. |
| **Recommended fix** | Explicit deny-list / asset-class guard before equity Tiingo mapping; never call `getLiveEquityTip` for crypto routes. |
| **Complexity** | Low |
| **Regression risk** | Low if scoped to crypto symbols |
| **API impact** | Neutral / slight savings (avoid bogus Tiingo equity calls) |
| **Regression test** | Unit: `tiingoSymbolForEquity("BTC"|"ETH"|"SOL") === null`; gate tests for forming=false |

#### MDA-002 — Portfolio marks vs asset-page tip use different providers

| Field | Value |
|---|---|
| **Severity** | **P0** (misleading cross-surface valuation) |
| **Affected** | Portfolio workspace, holdings MTM, public listing cards vs stock header |
| **Files** | `lib/portfolio/portfolio-live-quotes-server.ts` L36–61; `lib/market/stock-chart-data.ts` `getStockSpotQuoteForApi` L1818–1941 |
| **Root cause** | Portfolio batch = EODHD realtime; asset live-price = Tiingo tip when enabled. No shared quote bus or as-of ordering. |
| **Evidence** | Code inspection; architecture comments state EODHD credits per symbol. |
| **User impact** | Same holding can show different last price / PnL than the asset page at the same wall time. |
| **Recommended fix** | Shared mark helper: prefer tip provider for US equities when tip=tiingo; keep EODHD fallback; stamp `quotedAtSec` and refuse older overwrites. |
| **Complexity** | Medium |
| **Regression risk** | Medium (PnL math) |
| **API impact** | Can **reduce** EODHD if Tiingo batch reused |
| **Regression test** | Integration: same symbol tip vs portfolio mark within tolerance + same source preference |

#### MDA-003 — Extended-hours header (Yahoo) vs RTH tip (Tiingo)

| Field | Value |
|---|---|
| **Severity** | **P1** |
| **Affected** | Stock header dual-column EH, watchlist enrichment vs header |
| **Files** | `lib/market/live-equity-tip-provider.ts` L210–237; `components/stock/stock-page-content.tsx` EH poll ~L1149+; `lib/watchlist/use-watchlist-enriched-items.ts` |
| **Root cause** | EH path is Yahoo chart extended; RTH tip is Tiingo. Watchlist overlays equity live quotes separately. |
| **Evidence** | Code paths diverge by design. |
| **User impact** | Pre/AH % and absolute change can disagree with last RTH close source / rounding. |
| **Recommended fix** | Single “session quote” object per ticker (rth, eh, priorClose, source, asOf). |
| **Complexity** | Medium |
| **API impact** | Neutral if Yahoo EH kept |

### Potential / needs more verification

- **MDA-004 (P1):** Screener / Markets snapshot lag vs tip during RTH — expected for cron UX, but unlabeled delay can look like “wrong price.”
- **MDA-005 (P2):** Adjusted EOD vs unadjusted Tiingo 1m — documented intent for Tiingo RTH unadjusted; portfolio EOD adjusted — session-mark comments in `session-mark-price.ts` already warn about families.
- **MDA-006 (P2):** Tip `asOf`/`session` often undefined in tip object shape returned to probes — timestamp ordering harder client-side.

### Runtime tip samples (measured, tip=tiingo, RTH)

| Symbol | Tip price | Source |
|---|---:|---|
| AAPL | 326.935 | tiingo |
| NVDA | 132.49 | tiingo |
| TSLA | 376.84 | tiingo |
| MSFT | 436.125 | tiingo |
| GLXY | 10.215 | tiingo |
| QQQ | 658.04 | tiingo |
| SPY | 711.52 | tiingo |
| SPOT | 593.71 | tiingo |
| RACE | 388.20 | tiingo |
| IBIT | 25.58 | tiingo |
| GSPC.INDX | 7124.21 | yahoo |
| BTC (via equity tip) | **19.96** | tiingo (**wrong asset**) |

Not browser-compared to TradingView in this phase for every symbol; values are **raw provider tip** measurements.

---

## 6. Chart stability findings

### Confirmed defects

#### MDA-010 — Brief wrong 1D paint (SSR / prior seed) before correct forming chart

| Field | Value |
|---|---|
| **Severity** | **P1** (user-reported flash; financially confusing) |
| **Affected** | Stock overview chart, especially non-`SKELETON_ON_1D_REFRESH` tickers |
| **Files** | `components/chart/PriceChart.tsx` L250–256, L3318–3438, L3450+; `components/stock/stock-page-content.tsx` L1475–1573 |
| **Root cause** | SSR/`initialChart` can seed prior-session or empty-forming series; client refetch replaces later. Skeleton hide only for **AAPL/NVDA/GOOGL**. Dual mounts (offscreen header + overview) share fetch but still race on first paint. |
| **Evidence** | Code: `SKELETON_ON_1D_REFRESH_TICKERS`; known prod reports (NFLX/RACE/SPOT prior freeze class fixed server-side; flash class remains client). |
| **Repro** | Open non-skeleton ticker during RTH; hard refresh; watch first ~0.5–2s of 1D. |
| **Recommended fix** | If `liveSessionMinute`/forming: never paint SSR points unless same session YMD + monotonic tip; expand skeleton gate to all forming tickers; request generation id. |
| **Complexity** | Medium |
| **API impact** | Neutral |

#### MDA-011 — No AbortController / generation token on chart loads

| Field | Value |
|---|---|
| **Severity** | **P1** |
| **Affected** | Rapid ticker/range switches, back/forward |
| **Files** | `PriceChart.tsx` load effect L3369–3438 (`mounted` only); `fetchChartJsonCached` path-keyed SWR |
| **Root cause** | Out-of-order responses can apply if `mounted` still true after symbol change if effect cleanup races poorly, or stale SWR value for a path is shown while background revalidates. Range change clears points (good) but symbol navigation with remount keys helps only when `key=` includes ticker (overview does). |
| **Evidence** | Inspection; `applyStockChartApiPoints` replaces with `next` but empty `next` keeps `prev` (L321–322). |
| **Recommended fix** | Increment `requestGen` per effect; ignore mismatched gen; abort fetch; never keep prev across symbol change. |
| **Complexity** | Low–medium |

#### MDA-012 — Client SWR can serve stale range JSON instantly

| Field | Value |
|---|---|
| **Severity** | **P2** |
| **Files** | `lib/chart/client-chart-json-cache.ts` L64–84; `PriceChart.tsx` L258–268 (5D stale up to 5m; longer ranges 15m) |
| **Root cause** | Stale-while-revalidate intentionally paints last good JSON immediately. Fine for same symbol; dangerous if cache key collisions or shared path bugs; also can show minutes-old 5D/1M after market move. |
| **Recommended fix** | Disable SWR paint when `liveSessionMinute` or when `document.visibilityState` freshly visible after long hidden; key by session YMD for 1D. |

#### MDA-013 — Dual PriceChart instances per stock page

| Field | Value |
|---|---|
| **Severity** | **P2** (perf + sync complexity) |
| **Files** | `stock-page-content.tsx` L1475–1573; `PriceChart.tsx` L286–298 |
| **Root cause** | Offscreen chart drives header display while overview chart may use different series/range. Shared 1D fetch reduces API double-hit but doubles React chart lifecycle. |
| **Recommended fix** | Single chart owner + derived header display state (already partially via `onDisplayChange`). |

#### MDA-014 — Multi-session chart feature dead while EH header live

| Field | Value |
|---|---|
| **Severity** | **P2** (product inconsistency) |
| **Files** | `stock-1d-multi-session.ts` L185–187 returns `false` |
| **Impact** | Users see EH prices in header without EH path on 1D chart (RTH-only forming). Not a flash bug; session UX inconsistency. |

### Desired vs actual (chart)

| Desired | Actual |
|---|---|
| Never show another asset’s chart | Keys usually include ticker; residual risk from shared module Maps if path wrong |
| Never show wrong timeframe | Range change clears points; SWR/prefetch reduce wrong-range risk if path correct |
| Never briefly show incorrect price | **Not met** for many tickers (MDA-010) |
| Never replace fresh with stale | Tip stale flag exists server-side; client SWR and empty-next keep-prev can violate |
| Match last chart point to header when same session | Intended via tip pin / live spot props; tip pin historically gated; needs Phase 2 verification per ticker |

**Supported ranges tested in code (not full browser matrix this phase):** `STOCK_CHART_RANGES` as listed in §3.

---

## 7. Caching and synchronization findings

#### MDA-020 — Multiple independent live pollers for one asset page

| Field | Value |
|---|---|
| **Severity** | **P1** |
| **Files** | `stock-page-content.tsx` live-price interval L683–763; EH poll L1195; `PriceChart` 1D chart poll L3450+ |
| **Root cause** | Header spot, EH, and chart each poll. Forming uses 5s price poll; chart ~30s. |
| **Impact** | Extra API/provider load; transient header vs chart disagreement for up to one poll period. |
| **Recommended fix** | One `useAssetSessionQuotes(ticker)` feeding header + chart pin. |
| **API impact** | Should **reduce** calls |

#### MDA-021 — Tip vs WS ownership under tip=tiingo

| Field | Value |
|---|---|
| **Severity** | **P2** (mostly correct) |
| **Files** | `stock-1d-live-minute-chart-tickers.ts` L132–137 disables WS when tip Tiingo owns equity |
| **Evidence** | Intentional; RACE/SPOT fix depended on this + RTH uncached branch (`stock-chart-data.ts` L1554–1565). |
| **Residual risk** | Crypto bleed (MDA-001) makes “owns equity” true for BTC. |

#### MDA-022 — LIVE_TIP vs NEXT_PUBLIC mismatch risk

| Field | Value |
|---|---|
| **Severity** | **P1** |
| **Files** | `live-tip-provider.ts` L20–23 |
| **Root cause** | Server prefers `LIVE_TIP_PROVIDER`; client bundle may only see `NEXT_PUBLIC_*`. Mismatch → client forming gates disagree with server chart `liveSessionMinute`. |
| **Recommended fix** | Single public mirror required in deploy docs + CI assert equality; or pass server-resolved provider in page props. |

#### MDA-023 — Provider reliability tooling exists and should be preserved

Negative cache, circuit open, last-good, kill switches (`tiingo-metrics`, `provider-runtime-controls`) are real and valuable. **Do not remove** when fixing consistency. Ensure last-good is always labeled `stale: true` in UI (server already marks stale tips).

#### MDA-024 — Prior-session day cache still correct for closed markets

`getStockChartPoints1DPriorSession` (day revalidate) remains appropriate for completed sessions. RTH price path correctly bypasses it now. Risk: any new branch that sets `liveSessionMinute=false` during RTH reintroduces freeze (regression class already hit once).

---

## 8. Performance and API consumption findings

### Measured (this audit)

- Single-symbol Tiingo tip batch HTTP: ~420–1060 ms latency in local probes (structured `tiingo_http` logs).
- Local unauthenticated chart HTTP: **401** (auth required) — full browser chart E2E not completed without session cookie in this pass.
- Equity tip for 7 symbols: sequential ~5.5s wall (includes cold + warm).

### Estimated (typical stock page, tip=tiingo, RTH, tab visible 5 min)

| Call class | Estimate | Notes |
|---|---|---|
| Live-price polls | ~60 at 5s forming | Header |
| Chart 1D polls | ~10 at ~30s | PriceChart |
| EH polls | 0 in RTH | Session-gated |
| Prefetch other ranges | up to 7 paths once | Idle prefetch; auth’d |
| Tip coalescing | Shared TTL reduces duplicate Tiingo | Good |

**Distinguish:** Estimates above are **not** production telemetry; they are derived from poll constants (`STOCK_1D_LIVE_WS_PRICE_POLL_MS`, `STOCK_1D_LIVE_CHART_POLL_MS`, `REVALIDATE_STOCK_1D_LIVE_SPOT=15`).

### Efficiency risks

- Offscreen + visible charts (mitigated by shared 1D map).
- Prefetch of 5D–ALL after ready (cost vs UX tradeoff; skip when hidden — partially handled).
- Portfolio EODHD per-symbol realtime **plus** Tiingo tip on asset pages = dual provider burn for same user journey.
- Increasing poll frequency is **explicitly out of scope** as a reliability fix.

---

## 9. Runtime testing results

### Executed

| Test | Result | Class |
|---|---|---|
| Session clock NY vs Dubai formatting | Session = `regular`; helpers use `America/New_York` | Confirmed OK (code + runtime) |
| Tip prices AAPL/NVDA/TSLA/MSFT/GLXY/QQQ/SPY/SPOT/RACE/IBIT | Tiingo returns plausible equity prices | Measured |
| GSPC.INDX tip | Yahoo ~7124; forming false; tiingoSym null | Measured |
| BTC/ETH via equity Tiingo map | **~$20 / ~$14**; forming **true** | **Confirmed bug** |
| Forming gates AAPL/SPOT/RACE/IBIT | true under tip=tiingo RTH | Measured |
| `usesStock1DMultiSessionChart` | always false | Code confirmed |
| Local chart API without auth | 401 | Measured |
| Unit suites previously: stock-1d + tiingo-intraday | pass with `--conditions=react-server` (prior session) | Prior conversation |

### Not executed (do not claim pass)

- Full Safari/browser walk of AAPL→BTC→GSPC rapid navigation under throttle.
- Out-of-order response injection with mocked clocks.
- Weekend / holiday / 9:29:59 / 16:00:01 transition live tests (would need controlled clock or off-hours).
- Side-by-side TradingView/Yahoo pixel comparison for every sample ticker.
- Production deploy or production DB mutation (none performed).
- iOS (out of scope).

### Sample assets vs app mappings

| User label | App symbol | Notes |
|---|---|---|
| S&P 500 | `GSPC.INDX` | Yahoo tip |
| Nasdaq | `NDX.INDX` | Yahoo tip |
| Dow | `DJI.INDX` | Yahoo tip |
| VIX | `VIX.INDX` | Yahoo tip |
| BTC/ETH/SOL | crypto routes / `BTC-USD.CC` style elsewhere | **Do not** use equity tip |

---

## 10. Recommended implementation roadmap

### Phase 2A — Financial correctness (P0) — 1–3 days

1. **MDA-001:** Block crypto (and non-equity) symbols in `tiingoSymbolForEquity` / tipTiingo ownership; add unit tests.
2. **MDA-002:** Align portfolio MTM with tip provider for US equities when tip=tiingo; monotonic `quotedAtSec`.
3. Audit all call sites of `getLiveEquityTip` / `tiingoSymbolForEquity` for bare crypto tickers.

### Phase 2B — Chart stability (P1) — 3–5 days

1. **MDA-010/011:** Request generation + never paint foreign SSR 1D for forming session; extend skeleton to all forming tickers (not only AAPL/NVDA/GOOGL).
2. **MDA-012:** Tighten SWR for 1D / visibility resume.
3. Assert client/server tip provider parity (**MDA-022**).
4. Automated Playwright: rapid symbol switch must never show previous symbol’s last point (assert empty or skeleton until matching payload).

### Phase 2C — Synchronization layer (P1) — ~1 week

1. Introduce a **thin** shared quote store (not a rewrite): one subscription/poll owner per ticker per tab.
2. Unify EH + RTH quote object (**MDA-003**).
3. Keep Tiingo/Yahoo/EODHD optimizations, budgets, circuits, kill switches.

### Phase 2D — Session policy productization (P2)

1. Document and implement one policy table per asset class (publish in `docs/`).
2. Decide multi-session chart fate (re-enable selectively vs keep header-only EH).
3. Crypto daily baseline clarity in UI copy.

### Phase 2E — Perf / cost (P2–P3)

1. Dedupe portfolio + tip provider calls.
2. Prefetch budgets; disable prefetch when tip/chart already stressed.
3. Remove temp AAPL/NVDA chart API debug once unused (`CHART_API_DEBUG_TICKERS` in chart route). **DONE (Phase 2.7 hygiene)** — also removed `[closed-1d]` / `[closed-1d api]` logs.

### Explicit non-goals for Phase 2

- No iOS changes.
- No provider rip-and-replace.
- No large rewrite of `PriceChart`.
- No reliability-via-faster-polling.
- No removal of negative cache / circuit / last-good / snapshot cron patterns.

---

## Issue index (severity)

| ID | Sev | Title |
|---|---|---|
| MDA-001 | P0 | Crypto symbols map to Tiingo equities (BTC≈$20) |
| MDA-002 | P0 | Portfolio EODHD marks ≠ asset Tiingo tip |
| MDA-003 | P1 | EH Yahoo vs RTH Tiingo inconsistency |
| MDA-004 | P1 | Snapshot/screener lag unlabeled vs tip |
| MDA-005 | P2 | Adjusted vs unadjusted price families |
| MDA-006 | P2 | Weak tip timestamp surface to clients |
| MDA-010 | P1 | 1D chart incorrect first paint / flash |
| MDA-011 | P1 | Chart fetch races (no generation/abort) |
| MDA-012 | P2 | Client SWR stale paint |
| MDA-013 | P2 | Dual PriceChart complexity |
| MDA-014 | P2 | Multi-session chart hard-off vs EH header |
| MDA-020 | P1 | Multiple pollers per asset page |
| MDA-021 | P2 | Tip vs WS ownership (correct except crypto bleed) |
| MDA-022 | P1 | LIVE_TIP vs NEXT_PUBLIC mismatch risk |
| MDA-023 | P3 | Preserve reliability tooling (non-issue; constraint) |
| MDA-024 | P3 | Prior-session cache OK when closed (guard regressions) |

---

## Appendix A — Key file map

| Area | Paths |
|---|---|
| Tip resolution | `lib/market/live-tip-provider.ts`, `live-equity-tip-provider.ts` |
| Tiingo map / charts | `tiingo-equity-symbol.ts`, `tiingo-intraday-charts.ts`, `tiingo-1d-bars.ts`, `tiingo-us-stock-snapshot.ts` |
| Forming gates | `stock-1d-live-minute-chart-tickers.ts` |
| Chart loaders | `stock-chart-data.ts`, `app/api/stocks/[ticker]/chart/route.ts` |
| Chart UI | `components/chart/PriceChart.tsx`, `components/stock/stock-page-content.tsx` |
| Sessions | `us-equity-market-session.ts`, `stock-1d-multi-session.ts` |
| Cache policy | `lib/data/cache-policy.ts` |
| Kill switches | `provider-runtime-controls.ts` |
| Portfolio marks | `lib/portfolio/portfolio-live-quotes-server.ts` |
| Watchlist live | `lib/watchlist/use-watchlist-enriched-items.ts`, `use-equity-live-quotes.ts` |
| Crypto live | `crypto-live-quotes.ts`, `use-crypto-live-quotes.ts`, `app/api/crypto/**` |
| Client chart cache | `lib/chart/client-chart-json-cache.ts` |

## Appendix B — Evidence commands (local, non-destructive)

```bash
npx tsx --conditions=react-server --env-file=.env.local -e '/* tip + forming gates */'
# Do not log or commit API keys. Do not hit production mutative endpoints.
```

## Appendix C — Classification reminder

- **P0** — Incorrect or misleading financial data  
- **P1** — Major chart, sync, or reliability issues  
- **P2** — Visual glitches and performance  
- **P3** — Minor improvements / technical debt  

---

*End of Phase 1 audit. No application code was modified to produce this report.*

---

# Phase 2.4 — Market Sessions & Extended Hours Accuracy

**Completed:** 2026-12-17  
**Scope:** Web only. Preserved Phases 2.1–2.3. No deploy. No redesign. No multi-session charts.

## Session architecture (previous → updated)

| Area | Previous | Updated |
|---|---|---|
| Wall sessions | `pre \| regular \| post \| closed` (20:00–04:00 = closed) | Adds **`overnight`** (Sun 20:00→Fri 20:00 continuum when next morning trades) |
| Secondary header | Always showed column outside RTH; flat print as $0.00 | Hidden unless `hasLiveExtendedPrint`; labels Pre-market / After-hours / **Overnight** |
| 1D chart tip | Could pin EH onto RTH series (WS post / candles) | RTH-only tip pin; no EH tail |
| Tiingo 1D after RTH | Skipped today’s completed RTH bars | Uses today’s completed RTH when session complete |
| Quote channels | Isolated channels existed | EH poll ingests `official_close` + `pre_market`/`after_hours`/`overnight` |

## Modified files

- `lib/market/us-equity-market-session.ts` (+ `us-equity-market-session.test.ts`)
- `lib/market/stock-extended-hours-header.ts`, `*-types.ts`, `*-pick.ts`
- `lib/market/chart-timestamp-format.ts`
- `lib/market/yahoo-chart-quote.ts`, `live-equity-tip-provider.ts`
- `lib/market/tiingo-intraday-charts.ts`
- `lib/market/stock-1d-multi-session.ts`
- `lib/market/live-quote-acceptance.ts` (+ tests)
- `components/stock/stock-extended-hours-price.tsx`, `stock-header.tsx`, `stock-page-content.tsx`

## Tiingo EH capabilities (verified)

- Live tip/snapshot uses **24×5** `/tiingo/equity/intraday` (not IEX-only 8–17).
- Plan returns 200 for AAPL/SPY/etc. during RTH with fresh `tngoLast` + `timestamp`.
- Docs: daytime+EH 04:00–20:00 ET; overnight 20:00–04:00 Sun–Thu; Fri 20:00→Sun 20:00 gap.
- Historical 1m with after-hours includes **pre** bars; charts still RTH-filter.
- **Live overnight prints: NOT TESTED** (wall clock was RTH). Do not claim overnight UI without a real overnight observation.

## Overnight coverage limitations

- Session resolver marks overnight windows correctly.
- Secondary overnight quote only shows when provider stamp is a true extended print (not frozen RTH close).
- If Tiingo freezes at 16:00 overnight, Yahoo/EODHD fallbacks remain; hide secondary when no distinct print.
- Early-close calendar days still incomplete (full holidays only).

## Behavior matrix (PASS / FAIL / NOT TESTED)

| Session | Primary | Primary Δ | Secondary | Label | 1D chart | Status |
|---|---|---|---|---|---|---|
| Regular | Live RTH | vs prior official close | Hidden | — | Forming RTH | **PASS** (browser AAPL/SPY) |
| After-hours | Official close | Completed RTH Δ | AH vs close | After-hours | Completed RTH | **PASS** (unit clock) / browser **NOT TESTED** (RTH now) |
| Overnight | Official close | Completed RTH Δ | ON vs close | Overnight | Completed RTH | **PASS** (unit) / live print **NOT TESTED** |
| Pre-market | Official close | Completed RTH Δ | Pre vs close | Pre-market | Prior completed RTH | **PASS** (unit) / browser **NOT TESTED** |
| Weekend closed | Official close | Completed RTH Δ | Hidden | — | Last RTH | **PASS** (unit) |
| Sunday overnight open | — | — | Overnight if print | Overnight | Last RTH | **PASS** (unit) |

## Official close / daily change

Secondary always vs **latest official regular close**; primary outside RTH preserves completed RTH vs **previous** official close. Midnight does not reset. Matrix unit-tested in `live-quote-acceptance.test.ts`.

## 1D / 5D charts

- 1D: RTH-only; no EH candles/pins; Tiingo path keeps today’s completed session after 16:00.
- 5D: `finalizeMultiDayChartPointsForSession` → regular-session filter; AAPL 5D browser looked continuous Mon–Thu (no obvious EH jaggedness). Residual jaggedness risk: sparse 1m / downsample gaps — monitor.

## Tests

- New: `us-equity-market-session.test.ts` (16) — boundary / weekend / holiday / eligibility.
- Updated acceptance channel + official-close matrix tests.
- Re-ran Phase 2.1–2.3 suite with server-only stub: **82 pass / 0 fail**.

## Browser (authenticated, real provider, RTH)

- AAPL: Market open, ~$329 live, no secondary, 1D RTH axis, 5D OK.
- SPY: settled ~$715 after brief SSR prior-close flash (known hydrate lag).
- BTC: 24H crypto path unchanged (no equity session chrome).

## API impact

- No new poll loops / no frequency increase.
- EH poll still uses existing `STOCK_1D_LIVE_PRICE_POLL_MS` only when dual-column eligible.
- Overnight ingest reuses same EH endpoint; incremental cost ≈ 0 vs prior outside-RTH polling.
- Tiingo 24×5 already used for tip — no new provider.

## Production build

- `npm run build` — **PASS**.

## Remaining risks

1. Live overnight secondary **not observed** in wall-clock overnight.
2. Early closes not modeled beyond full holidays.
3. SPY brief prior-close flash on first paint (SSR seed) — pre-existing.
4. Trading-hours hover still maps overnight → “closed” segment (no redesign).

*End of Phase 2.4.*

---

# Phase 2.4.1 — Session Hardening & ETF First-Paint Fix

**Completed:** 2026-12-17  
**Scope:** Web only. No deploy.

## 1. ETF first-paint flash — root cause & fix

**Root cause (general, not ETF-specific):** Warm `market_snapshot` asset payloads strip `headerLiveSpotUsd` via `stripAssetSnapshotHotFields`. During RTH, `mergeSessionHeaderWithPerformanceSpot` fell back to EOD `performance.price` (often prior close). Header then showed e.g. SPY `$696.15 / 0.00%` until the live tip poll arrived (`$715+`).

**Fix:**
- RTH with no live spot → `loading: true`, `displayPrice: null` (never EOD prior close as live).
- `stock-page-content` sets `awaitingRegularLiveSpot` → header skeleton until tip exists.
- Applies to all equities/ETFs equally.

**Browser (real provider, RTH):** SPY first paint showed no price (skeleton), then `$716.19` — no `$696.15` flash. **PASS.**

## 2. Calendar corrections

- Added algorithmic early-close YMDs (day after Thanksgiving; Dec 24 weekday; Jul 3 weekday when not a full holiday).
- Session resolver uses **13:00** regular close / **17:00** post end on early-close days; overnight still opens **20:00**.
- Chart RTH filters use early-close-aware close wall clock.
- Year-boundary coverage tested through 2030 (holidays + early closes non-empty).

## 3. Browser session simulation

Controlled-clock **unit** matrix via `presentUsEquitySessionHeader` (not wall-clock overnight):

| Transition | Result |
|---|---|
| After-hours $105 / $107 | **PASS** |
| Overnight $105 / $108 | **PASS** |
| Next pre $105 / $106 | **PASS** |
| Next RTH $109, secondary hidden | **PASS** |
| RTH no tip → loading | **PASS** |

Live browser AH/overnight/pre: **NOT TESTED** (market open). Use validation script below.

## 4. Extended-hours edge cases

- `isLiveExtendedHoursPrint`: validity from **session + timestamp** (price may equal close → 0.00% still valid).
- Frozen RTH stamp overnight → secondary hidden. **PASS** (unit).

## 5. 5D chart investigation (authenticated CDP fetch)

| Ticker | n | session days | dupes | outside RTH | max jump |
|---|---|---|---|---|---|
| AAPL | 339 | 4 (Dec 14–17) | 0 | 0 | 0.93% |
| NVDA | 335 | 4 | 0 | 0 | 6.89% (real move) |
| TSLA | 329 | 4 | 0 | 0 | 2.99% |
| SPY | 341 | 4 | 0 | 0 | 1.18% |
| QQQ | 341 | 4 | 0 | 0 | 1.71% |
| IBIT | 341 | 4 | 0 | 0 | 3.96% |

No EH contamination / duplicates. Mid-Thursday Tiingo window currently yields **4** session days (not 5) — residual lookback gap to monitor, not jagged EH noise.

## 6. Real-session validation command

```bash
node --env-file=.env.local scripts/validate-us-equity-session.mjs
node --env-file=.env.local scripts/validate-us-equity-session.mjs AAPL SPY IBIT
```

Re-run during pre / AH / overnight. Does not print tokens; no background polling.

## 7. Automated tests / build

- Regression suite Phase 2.1–2.4.1: **109 pass / 0 fail**
- `npm run build`: **PASS**

## Remaining risks

1. Live overnight / AH / pre secondary still needs real wall-clock observation.
2. ~~5D may show 4 days mid-week depending on Tiingo 1m lookback.~~ → fixed in Phase 2.5.
3. Early-close late-session end (17:00) is NYSE cash late-session convention — venue-specific overnight may differ.

*End of Phase 2.4.1.*

---

# Phase 2.5 — Portfolio, Holdings & Watchlist Accuracy

**Completed:** 2026-12-17  
**Scope:** Web only. No deploy. No iOS. No UI redesign. No real account mutations. Preserved Phases 2.1–2.4.1.

## 1. Previous portfolio pricing architecture

Dual path:

| Surface | Mark source |
|---|---|
| Asset Overview tip | Shared Tiingo tip (`getLiveEquityTip`) via acceptance layer |
| Watchlist / Markets | Shared `useEquityLiveQuotes` batch (≤80) |
| Portfolio holdings (server) | `fetchPortfolioLivePricesUsd` — historically EODHD realtime first |
| Portfolio holdings (client overlay) | Tip overlay whenever session ≠ `closed` (could paint AH/overnight onto NAV) |
| Performance / Dietz / history | EODHD EOD + Modified Dietz (cash-only external flows) |

Cross-surface divergence was by design: tip vs EODHD MTM vs EOD Dietz NAV. EH tip could overwrite primary portfolio valuations outside RTH.

## 2. Updated portfolio pricing architecture

| Session | US equity/ETF primary mark |
|---|---|
| Regular | Shared Tiingo tip (batch) → EODHD realtime → official/EOD close |
| Outside RTH | Official/EOD close only (never EH/overnight as NAV) |
| Crypto | Continuous crypto live path (unchanged) |

Client tip overlay gated by `portfolioEquityTipOverlayEnabled` (= RTH only). Displayed holding price and `currentValue` / unrealized use the same accepted mark via `applyLivePricesToHoldings` (rejects ≤0 / null). Shared quote store reused — no second competing store.

## 3. Modified files

- `lib/market/us-equity-market-session.ts` (+ tests) — `usEquityLastNTradingSessionYmds`, calendar lookback helpers
- `lib/market/tiingo-intraday-charts.ts` — 5D / 5D candles use trading-session lookback
- `lib/market/tiingo-http.ts` (+ tests) — soft-cache incremental only when lookback already covered
- `lib/market/equity-live-quotes-batch.ts` (**new**) — batch membership + extras parse max 200
- `lib/market/equity-live-quotes.ts` — re-exports batch; extras-before-allowlist
- `lib/market/equity-live-quotes-routing.test.ts` — priority / cap tests
- `lib/market/use-equity-live-quotes.ts` — subscriber priority 0–3
- `lib/watchlist/use-watchlist-enriched-items.ts` — priority 2
- `lib/portfolio/portfolio-mark-policy.ts` (**new**)
- `lib/portfolio/portfolio-live-quotes-server.ts` — RTH Tiingo / outside-RTH close
- `lib/portfolio/apply-live-prices-to-holdings.ts` — never apply ≤0
- `lib/portfolio/portfolio-holding-math.ts` (+ fixtures A–G tests)
- `components/portfolio/portfolio-workspace-provider.tsx` — RTH overlay + priority 1

## 4. Confirmed financial calculation defects

| Issue | Status |
|---|---|
| EH tip overwriting portfolio NAV outside RTH | **Fixed** (RTH-only overlay + official_close policy) |
| Missing/null quote → $0 market value | **Fixed** (`p <= 0` rejected) |
| Allowlist starving portfolio/watchlist extras under 80 cap | **Fixed** (extras before allowlist + client priority) |
| Soft-cache incremental blocking 5D lookback expand | **Fixed** |
| Dedicated portfolio “Daily P&L” card using today’s qty for whole day | **Not a product surface** — no separate Daily P&L total found; fixtures document expected math. Intraday buys must not use unchanged-day formula (fixture D). |
| Cost-basis / ledger / Dietz methodology bugs requiring product change | **None found** requiring methodology replacement |

## 5. Live mark resolution changes

- `portfolioEquityMarkKind` / `resolvePortfolioEquityMarkUsd`
- Server `fetchPortfolioLivePricesUsd` uses Tiingo snapshot only in RTH; outside RTH falls through to performance/EOD close
- Client overlay: `portfolioEquityTipOverlayEnabled`
- Acceptance layer from Phase 2.3 unchanged (no second store)

## 6. Watchlist batch-limit findings

- Cap remains **80**. Symbols beyond the cap are **excluded from the tip batch** (not zeroed); last-known UI values remain until a later batch includes them.
- **Before:** extras appended after mega-cap allowlist → visible holdings could be truncated.
- **After:** hubs → request extras → allowlist fill; client merge priority: active asset (0) → portfolio (1) → watchlist (2) → markets/screener (3); extras parse max 200 before final 80 cut.
- Combined consumers still one shared poll (`EQUITY_LIVE_QUOTES_POLL_MS`); no frequency increase.

## 7. 5D chart lookback results

Authenticated chart API after fix (RTH, Dec 17 2026):

| Ticker | Points | Session days |
|---|---|---|
| AAPL | 442 | 5 (Dec 11, 14–17) |
| NVDA | 442 | 5 |
| TSLA | 442 | 5 |
| SPY | 442 | 5 |
| QQQ | 442 | 5 |
| IBIT | 442 | 5 |

Unit: RTH / pre-open / Monday / Christmas-week lookback helpers **PASS**. Soft-cache expand regression covered.

## 8. Deterministic financial test results (A–G)

All **PASS** in `portfolio-holding-math.test.ts`:

- A: MV $1,850 · UPL $350 · 23.3333% · Daily $50  
- B: securities $3,750 · total $4,250  
- C: avg $110 · UPL $400  
- D: gain since purchase $50 (not pre-purchase gap)  
- E: EH primary stays $1,000 at official close  
- F: Dietz gain $500 · ~4% @ 0.5 weight  
- G: null/0 quote leaves last-good $1,850  

## 9. Modified Dietz validation

Existing `portfolio-return-engine.test.ts` + fixture F: cash-only external flows; trades/dividends/fees not CF; day-weighted `w = (CD−Dᵢ)/CD`. **PASS** (independent textbook + deposit midpoint cases). Historical series still EOD-based — not recalculated from live tips.

## 10. Authenticated browser validation (read-only)

RTH ~12:48 ET:

- Asset AAPL tip **$329.17** = live-quotes batch AAPL = portfolio live-quotes AAPL (within tick).
- Watchlist AAPL **$329.17**; NFLX/META/GOOGL within a few cents of simultaneous tip/portfolio marks (live book).
- Portfolio value displayed; no artificial zero crash observed.
- No mutations to holdings/watchlists/brokerage.
- Full 2-minute continuous observation: **partial** (spot checks + API agreement); recommend longer soak overnight.

## 11. Before/after API measurements

| Metric | Observation |
|---|---|
| Equity tip batch | Still ≤80; observed ~16–51 tickers in Tiingo batch logs |
| Portfolio live-quotes | Batched POST (not 1 req/holding); RTH may add one Tiingo snapshot for holdings |
| Poll interval | Unchanged 15s / 60s closed |
| 5D bars | Lookback 8 calendar days vs prior 5; may +1 Tiingo bars call when soft window expands |
| Claimed savings | **None claimed** — correctness-first; no new poll loops |

Controlled fixtures for 5/20/50/100 holdings API delta: **NOT fully instrumented** in this pass (architecture preserves batching).

## 12. Remaining accounting / product decisions

1. Dual NAV: live tip MTM vs EOD Dietz chart endpoint can disagree by design — do not force equality.
2. No dedicated portfolio Daily P&L total — if product adds one, use fixture D rules for same-day trades.
3. Mixed stock+crypto “portfolio day” boundary (US equity close vs 24/7 crypto) — document if Daily P&L is productized.
4. Live overnight AH/pre secondary still **NOT TESTED** on wall clock (carry from 2.4.1).

## 13. Regression tests

Phase 2.1–2.5 relevant suite: **110 pass / 0 fail** (after tiingo soft-cache test update).

## 14. Production build

`npm run build` — **PASS**.

*End of Phase 2.5. Stop here.*
