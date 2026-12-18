# Finsepa API Optimization Results

**Phase:** 2.6.2 — Targeted efficiency & scalability optimizations  
**Scope:** Web application only (no iOS, no deploy)  
**Date:** 2026-12-18  
**Prior:** `API_COST_AND_SCALABILITY_AUDIT.md` (2.6.1), `MARKET_DATA_AUDIT.md` (2.1–2.5)

Metric labels: **MEASURED** · **SIMULATED** · **ESTIMATED** · **UNAVAILABLE**

---

## Concise summary

| Metric | Before | After | Change % | Evidence |
|---|---:|---:|---:|---|
| Idle AAPL chart GETs (~75–94s overnight) | 6 | 0 | **−100%** | MEASURED |
| Watchlist 100 permanently starved extras | 28 missed | 0 never-included | **−100% starved** | SIMULATED |
| Watchlist 150 permanently starved extras | 78 missed | 0 never-included | **−100% starved** | SIMULATED |
| Peak-hour Tiingo @ 1k DAU (base model) | 15,640 | 12,890 | **−18%** | SIMULATED |
| Peak-hour Tiingo @ 500 DAU (conservative) | 44,440 | 38,490 | **−13%** | SIMULATED |
| EODHD `/api/user` account usage | 401 (MCP) | 200 with app key | fixed measurement | MEASURED |
| Production `next build` | — | success | — | MEASURED |
| Phase-relevant unit tests | — | 142 pass | — | MEASURED |
| Overnight Tiingo EH + secondary header | — | PASS (AAPL/NVDA aligned) | — | MEASURED |

---

## 1. Implemented optimizations

1. **P0 Fair tip-batch rotation** — client selects ≤70 extras (80 − 10 hubs) by priority + age + epoch; large portfolios cannot permanently starve watchlist; hubs skippable when markets chrome inactive (`hubs=0`).
2. **P1 Remove idle multi-range chart prefetch** — PriceChart / stock candles / crypto candles no longer warm all ranges on idle; intent prefetch on timeframe hover/focus with 180ms debounce.
3. **P1 Portfolio/workspace coalescing** — short TTL single-flight for workspace GET (per userId) and public listings GET; invalidate on PUT / listings-changed.
4. **P1 In-process public market coalesce** — `coalesceInFlight` wraps identical equity live-quote batch keys (process-local; **not** cross-isolate).
5. **EODHD 401** — probe confirms app `EODHD_API_KEY` + `/api/user?api_token=` works; Phase 2.6.1 MCP 401 was MCP auth, not a dead production key.

---

## 2. Modified files and purpose

| File | Purpose |
|---|---|
| `lib/market/equity-live-quotes-rotation.ts` | Fair extras selection + simulation helpers |
| `lib/market/equity-live-quotes-rotation.test.ts` | Starvation / rotation tests (20…500) |
| `lib/market/equity-live-quotes-batch.ts` | Hub slot helpers; optional hubs/allowlist |
| `lib/market/use-equity-live-quotes.ts` | Client fair rotation, inclusion age, hubs flag |
| `lib/market/equity-live-quotes.ts` | Batch options + in-flight coalesce |
| `app/api/equities/live-quotes/route.ts` | `hubs=0` support |
| `lib/market/in-flight-coalesce.ts` (+ test) | Process-local coalesce |
| `lib/chart/client-chart-json-cache.ts` | `prefetchChartJsonOnIntent` |
| `components/chart/PriceChart.tsx` | Remove idle multi-range prefetch |
| `components/chart/stock-candle-chart.tsx` | Remove idle prefetch |
| `components/chart/crypto-candle-chart.tsx` | Intent-only interval warm |
| `components/design-system/segmented-control.tsx` | `onOptionIntent` |
| `components/stock/chart-controls.tsx` | `onRangeIntent` |
| `components/stock/stock-page-content.tsx` | Wire intent prefetch |
| `components/crypto/crypto-page-content.tsx` | Wire intent prefetch |
| `lib/portfolio/client-request-coalesce.ts` | Workspace/listings GET coalesce |
| `components/portfolio/portfolio-workspace-provider.tsx` | Use coalesced workspace GET; invalidate on PUT |
| `components/portfolios/portfolios-directory-client.tsx` | Coalesced listings GET |
| `lib/portfolio/sync-public-listing-client.ts` | Invalidate listings cache on change |
| `scripts/api-cost-audit/probe-eodhd-usage.mjs` | EODHD usage vs live diagnosis |
| `scripts/api-cost-audit/fair-rotation-sim.mjs` | Rotation metrics JSON |
| `scripts/api-cost-audit/scalability-model-2.6.2.mjs` | Updated DAU model |
| `lib/chart/chart-prefetch-intent.test.ts` | Prefetch removal guards |

---

## 3. Fair rotation simulation results

**SIMULATED** — `scripts/api-cost-audit/out/fair-rotation-sim.json`  
Assumptions: max batch 80, **10 hub slots**, **70 max extras**, poll 15s, watchlist-only priority 2.

| Instruments | Never included | Max gap | P95 gap | Median gap | Mean batch extras | Req/min |
|---:|---:|---:|---:|---:|---:|---:|
| 20 | **0** | 15s | 15s | 15s | 20 | 4 |
| 80 | **0** | 30s | 30s | 15s | 70 | 4 |
| 100 | **0** | 30s | 30s | 15s | 70 | 4 |
| 150 | **0** | 45s | 45s | 30s | 70 | 4 |
| 200 | **0** | 45s | 45s | 30s | 70 | 4 |
| 500 | **0** | ~2 min | — | — | 70 | 4 |

Unit tests also cover portfolio+watchlist reserved slots and priority changes — **0 permanent starvation** under supported ticks (MEASURED tests).

Provider credit impact: **unchanged request rate** (still 1 tip batch / 15s); fairness redistributes membership, does not fan out unlimited batches.

---

## 4. Chart prefetch changes

| Behavior | Before | After |
|---|---|---|
| Idle after asset open | Prefetch 5D–ALL via `requestIdleCallback` | **None** |
| Timeframe hover/focus | N/A | Debounced single-range intent warm (180ms) |
| Rapid pointer sweep | Would queue many ranges | Only last hovered range |
| Shared chart cache / cancel safety / request identity | Preserved | Preserved |
| Hidden / offscreen charts | Could still schedule idle prefetch | No idle multi-prefetch |

**MEASURED** (authenticated localhost, overnight): after paint, cleared resource timings, ~75s idle on AAPL → **0** `/chart` or `/candles` requests (before: **6** chart category in ~94s).

---

## 5. Portfolio and workspace request improvements

- Workspace GET: per-`userId` single-flight + ~2.5s TTL; abort of one waiter does not cancel the shared fetch.
- Listings GET: single-flight + ~15s TTL; invalidated on `dispatchPublicListingsChanged`.
- Workspace PUT success clears workspace GET cache.
- Private payloads never keyed globally without userId.
- Financial methodology untouched.

Expected effect: fewer Strict Mode / remount / hub-chrome duplicate GETs (**ESTIMATED** browser reduction; Supabase query volume should fall modestly on navigation churn).

---

## 6. Server-side request coalescing results

| Layer | Status |
|---|---|
| Browser chart JSON in-flight | Already present; intent uses same cache |
| Tiingo tip/batch/bars in-flight | Already present (`tiingo-http`) |
| Equity live-quotes batch identical key | **Added** `coalesceInFlight` (process-local) |
| Cross-Vercel-isolate tip reuse | **Not implemented** — would need edge/KV (document only) |

**Proposed later (not this phase):** shared tip response cache at CDN or short-TTL edge KV keyed by public market identity; expected savings scale with concurrent identical tickers across isolates; cost = new infra (explicitly out of scope for 2.6.2).

Do **not** claim cross-isolate dedupe from process memory.

---

## 7. EODHD 401 investigation

| Check | Result |
|---|---|
| Env var | `EODHD_API_KEY` present in `.env.local` (MEASURED; length only logged) |
| Usage URL | `https://eodhd.com/api/user?api_token=…&fmt=json` — same as cron |
| Usage HTTP | **200** JSON (MEASURED via `probe-eodhd-usage.mjs`) |
| Live data HTTP | **200** `/api/real-time/AAPL.US` (MEASURED) |
| Diagnosis | Phase 2.6.1 MCP `get_user_details` 401 = **MCP auth misconfig**, not app key failure |
| Actions taken | Measurement script fixed/added; **no** credential rotation or subscription change |

---

## 8. Before / after API benchmark table

Comparable overnight conditions. Full A–L matrix: before from 2.6.1; after partial remeasure + simulation.

| Scenario | Before | After | Label |
|---|---|---|---|
| A Idle dashboard | 37 req / 99s | Not fully re-timed; portfolio coalesce should cut remount doubles | ESTIMATED |
| B Idle AAPL | 50 req; **6 chart** | ~42 req / 75s idle window; **0 chart** | MEASURED (chart) |
| C Nav 10 assets | Partial | Unchanged navigation path | UNAVAILABLE full |
| D Cold→warm charts | 10→0 | Cold on demand; warm still HIT | MEASURED |
| E/F Portfolio/WL sizes | Starvation SIM | Fair rotation SIM (0 starved) | SIMULATED |
| G Screener | 50 resources | Workspace coalesce helps remounts | ESTIMATED |
| I Background | 1 req / 45s | Unchanged (hidden pauses polls) | MEASURED_CODE |
| J Multi-tab | ×N pollers | Same; coalesce helps same isolate only | ESTIMATED |
| K 15-min session | Compose | Lower chart idle + fair WL freshness | ESTIMATED |

Harness outputs: `scripts/api-cost-audit/out/`.

---

## 9. Data freshness comparison

| Surface | Freshness |
|---|---|
| Focused asset (`priority 0`) | Unchanged poll cadence; always in batch when registered |
| Visible portfolio (`priority 1`) | Preferred; rotation reserve prevents permanent lockout of WL |
| Watchlist 100–150 | **Improved** — bounded opportunity interval (SIMULATED max gap ~30–45s at 100–150) |
| Inactive markets hubs | Skipped when no priority-3 consumer (`hubs=0`) — frees slots |
| Stale display | Acceptance rules unchanged — older tip prints do not overwrite fresher accepted quotes |

Data age tracked via `quotedAtSec` / acceptance; inclusion age (`lastIncludedAtMs`) is separate from displayed freshness.

---

## 10. Chart responsiveness comparison

| Metric | Before | After | Label |
|---|---|---|---|
| Idle upstream chart waste | High (multi-range) | None | MEASURED |
| First range after click (cold) | Network | Network (same) | MEASURED_CODE |
| Return to prior range | Cache HIT | Cache HIT | MEASURED |
| Hover intent | N/A | Optional warm of one range | MEASURED_CODE |
| UX regression risk | — | Cold switch may wait once if never visited; mitigated by intent hover | ESTIMATED acceptable |

Authenticated browser: 5D chart rendered with price/header sync overnight; no chart flash observed in validation pass.

---

## 11. Updated scalability model

**SIMULATED** — `scripts/api-cost-audit/out/scalability-model-2.6.2.json`  
Tiingo Commercial public caps (20k/h, 150k/d, 100 GB/mo) = **VERIFIED_DOCS**, account entitlement **UNVERIFIED**.  
EODHD target 80k / ceiling 100k = app/docs assumptions.

### Base (after)

| DAU | Tiingo/h peak | Tiingo/day | Tiingo GB/mo | EODHD/day | First limiter |
|---:|---:|---:|---:|---:|---|
| 50 | 873 | 6,253 | ~1.4 | 16,430 | none |
| 100 | 1,505 | 11,337 | ~2.5 | 18,380 | none |
| 250 | 3,403 | 26,587 | ~6.0 | 24,230 | none |
| 500 | 6,565 | 52,004 | ~11.6 | 33,980 | none |
| 1,000 | 12,890 | 102,839 | ~23.0 | 53,480 | none (hour OK) |
| 2,000 | 25,540 | 204,508 | ~45.7 | 92,480 | **tiingo_hour** |
| 5,000 | 63,490 | 509,514 | ~113.9 | 209,480 | **tiingo_hour** / BW |

### Conservative (after)

First limiter remains **tiingo_hour** near **~500 DAU** (was ~250–500 before); EODHD still pressures at high DAU. Savings are **modest** (~13–18% Tiingo peak) because serverless isolates still cannot share tip memory.

---

## 12. Remaining infrastructure bottlenecks

1. **Cross-isolate tip/bars cache** — largest remaining Tiingo multiplier under concurrency.
2. **Overnight hub chrome** — crypto + equities + portfolio still poll with no user interaction.
3. **Large private workspace payload** on unrelated pages (~370 KB MEASURED historically).
4. **EODHD historical/fundamentals** — still primary credit sink; not reduced by tip rotation.
5. **Multi-tab** — still N client pollers.

---

## 13. Automated test results

| Suite | Result |
|---|---|
| Fair rotation + routing + coalesce + chart intent + portfolio holding math + session/header/live-quote acceptance (phase set) | **142 pass / 0 fail** (MEASURED) |
| Broader `lib/market/*.test.ts` | 2 unrelated fails (IR seed Tencent overlay; `tiingo-intraday-charts` `server-only` import) — **not introduced by 2.6.2** |
| Prefetch removal source guards | PASS |

---

## 14. Authenticated browser validation

| Check | Result |
|---|---|
| AAPL overview loads | PASS — price, EH overnight, chart controls |
| Idle ~75s chart traffic | **0** chart GETs (MEASURED) |
| Switch to 5D | PASS — chart + header sync |
| Watchlist rail live prices | Updating |
| No deploy | Confirmed |

### 14.1 Overnight session validation (pending real check)

**Command:** `node --env-file=.env.local scripts/validate-us-equity-session.mjs`  
**When:** 2026-12-18T04:11:08Z · **Thu 2026-12-17 23:11 ET**  
**Resolved session:** `overnight` · **Provider:** `tiingo:/tiingo/equity/intraday`  
**Artifact:** `scripts/api-cost-audit/out/overnight-session-validation.json`  
**Label:** MEASURED

| Instrument | Tiingo last | Prev close | Age | Active overnight stamp | Secondary should show |
|---|---:|---:|---:|---|---|
| AAPL | 329.68 | 328.73 | 7s | yes | yes |
| NVDA | 134.00 | 137.77 | 2s | yes | yes |
| SPY | 713.49 | 719.14 | 0s | yes | yes |
| QQQ | 661.16 | 667.39 | 0s | yes | yes |
| IBIT | 25.31 | 26.05 | 2s | yes | yes |

**Authenticated browser secondary row (MEASURED):**

| Ticker | Session chrome | Primary (at close) | Secondary (overnight) | Δ abs / % | Matches Tiingo |
|---|---|---:|---:|---|---|
| AAPL | Overnight · Pre-market in 4 hr 49 min | $328.73 | $329.68 · Overnight 11:11 PM EST | +0.95 / 0.29% | **yes** (last + prev close) |
| NVDA | Overnight · Pre-market in 4 hr 49 min | $137.77 | $134.01 · Overnight 11:11 PM EST | −3.77 / 2.73% | **yes** (≤1¢ vs script 134) |

**Verdict:** PASS — live Tiingo extended-hours quotes under overnight session; secondary header row visible and aligned with provider last/prevClose. Phase 2.1–2.5 EH presentation preserved after 2.6.2 optimizations.

---

## 15. Production build result

`npm run build` — **success** (Next.js 16.2.1 Turbopack, TypeScript OK). No deployment performed.

---

## Stop

Phase **2.6.2 complete**. Do not proceed to final regression testing or deploy in this phase.
