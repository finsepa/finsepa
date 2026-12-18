# Finsepa Web Market Data — Release Readiness Report

**Phase:** 2.7.1 — Final web hardening (after 2.7)  
**Date:** 2026-12-18  
**Scope:** Web application only (no deploy, no iOS implementation)  
**Priors:** Phase 2.7 report baseline; `MARKET_DATA_AUDIT.md`, `API_OPTIMIZATION_RESULTS.md`

Evidence labels: **LIVE PROVIDER** · **AUTHENTICATED BROWSER** · **CONTROLLED MOCK** · **AUTOMATED TEST** · **CODE INSPECTION**

Session context for live checks: **overnight** (America/New_York). Pre-market / RTH / after-hours wall-clock transitions remain **NOT TESTED** live.

---

## Verdicts (do not conflate)

| Gate | Verdict |
|---|---|
| **WEB TECHNICAL READINESS** | **READY WITH DOCUMENTED LIMITATIONS** |
| **IOS IMPLEMENTATION READINESS** | **READY TO START** (consume `IOS_MARKET_DATA_HANDOFF.md`) |
| **PUBLIC RELEASE READINESS** | **NOT AUTHORIZED BY THIS PHASE** — Tiingo commercial redistribution / licensing requires separate product/legal review; code default remains `yahoo` when tip env unset |

---

## 1. Executive summary

Phase 2.7.1 fixed the three confirmed technical follow-ups from 2.7: mobile chart blank-after-resize, overnight 1D chart tip vs official close, and EH tip provider ordering under `tip=tiingo`. Chart request identity was reviewed and left on generation/session guards (no redundant construct-and-discard). Tip env parity validation was hardened with mismatch/partial warnings and clearer `.env.example` requirements.

Local tip env (`.env.local`): `LIVE_TIP_PROVIDER=tiingo` and `NEXT_PUBLIC_LIVE_TIP_PROVIDER=tiingo` (**matched**). Production Vercel env was **not** inspected this phase.

---

## 2. Fixed issues (2.7.1)

| Issue | Root cause | Fix | Evidence |
|---|---|---|---|
| Mobile chart blank after resize | `plotHeight` in `createChart` effect deps remounted LWCharts on mobile axis-row height change; series layout effect did not re-run → empty pane | Omit `plotHeight` from create deps; resize via `chart.resize` + skip zero-size frames (`shouldApplyChartResize`) | **AUTHENTICATED BROWSER** 1440→390→1440, 430; canvases stayed non-blank |
| Overnight 1D tip ≠ At close | (1) tip=tiingo path skipped `snapStock1DToOfficialClose`; (2) when snap ran, bulk delayed last-trade ($327.99) was used instead of EOD official ($328.73) | Snap completed-session tip=tiingo / outside-RTH paths; resolve close from EODHD daily for session YMD (not bulk) | **AUTHENTICATED BROWSER** AAPL tip **$328.73** = At close; API last=328.73. **LIVE PROVIDER** EODHD AAPL 2026-12-17 close=328.73 |
| EH cascade Massive-first under tip=tiingo | Hard-coded Massive→Tiingo→Yahoo order | `extendedHoursTipProviderOrder`: tip provider first | **AUTOMATED TEST** + **CODE INSPECTION** |
| Discarded `buildChartRequestIdentity` | Dead construct | Removed void call; documented generation + session + path-cache guards | **CODE INSPECTION** |
| Silent tip env disagreement | Warn only in development; partial env easy to miss | `inspectLiveTipProviderEnv` + always-on mismatch/partial warn; `.env.example` requires both vars for Tiingo | **AUTOMATED TEST** + **CODE INSPECTION** |
| Temp chart debug | Leftover Phase 1 diagnostics | Already removed in 2.7 hygiene; re-verified absent | **CODE INSPECTION** |

---

## 3. Final provider routing matrix (actual)

Configured tip (local): **tiingo** (both env vars). Massive allowlist default **empty** → Massive not called for plain AAPL.

| Surface | Configured | Attempted / accepted (tip=tiingo) | Fallback |
|---|---|---|---|
| Stocks / ETFs regular live | Tiingo tip | Tiingo 24×5 | EODHD realtime / delayed (spot path) |
| Pre / AH / overnight secondary | Tiingo first | Tiingo EH print when stamp valid | Yahoo (if allowlisted) → EODHD live-v2 eth |
| Massive | Disabled unless allowlist / feel-test / tip=massive | Not attempted for AAPL | — |
| 1D / 5D charts (mapped equities) | Tiingo 1m RTH-only | Tiingo bars; **1D tip snapped to EOD official close** outside RTH | EODHD intraday / EOD |
| Longer charts | EODHD / cached | EODHD | — |
| Cash indices | Yahoo forced | Yahoo | — |
| Crypto | Exchange path | Binance/Kraken/OKX | WS / EODHD |
| Portfolio marks | RTH tip overlay; else official close | Tip batch / EODHD / performance | Never EH as primary |
| Watchlist live | Shared ≤80 tip batch | Tiingo batch | Snapshot enrich remains snapshot |

**CODE INSPECTION** + local runtime probe. Outbound Massive for AAPL under tip=tiingo: **not expected** (`usesMassiveLiveStockSpot("AAPL")===false`).

---

## 4. Chart stability & resize

| Scenario | Result | Evidence |
|---|---|---|
| 1440 → 390 → 1440 without navigation | **PASS** — plot remained visible | AUTHENTICATED BROWSER |
| 430 viewport | **PASS** | AUTHENTICATED BROWSER |
| Zero-size frame skip | **PASS** | AUTOMATED TEST |
| Overnight 1D tip = official close (AAPL) | **PASS** | AUTHENTICATED BROWSER + LIVE PROVIDER |
| NVDA/TSLA/SPY/QQQ/IBIT 1D last after snap | **PASS** (API last present; AAPL cross-checked to header) | AUTHENTICATED BROWSER (API) |

---

## 5. Remaining technical limitations

1. Live **pre / RTH / AH** UI transitions still need wall-clock observation.  
2. No cross-isolate tip coalescing (serverless).  
3. Screener/snapshot vs tip lag (intentional).  
4. Fair rotation: opportunity ≠ identical freshness at 500 symbols.  
5. Public CDN tip batches (`s-maxage`) — use quote event timestamps.  
6. `buildChartRequestIdentity` helpers remain for tests; live path uses generation/session/path keys.  
7. Early-close 16:00 pin heuristic (half-day last bar far from 16:00 left untouched).

---

## 6. Remaining live-session validation

| Window | Status |
|---|---|
| Overnight | **PASS** (2.7 + 2.7.1) |
| Pre-market | **NOT TESTED** live |
| Regular | **NOT TESTED** live this phase |
| After-hours | **NOT TESTED** live |
| Weekend / holiday / DST / Dubai midnight | Unit helpers **PASS**; live UI **NOT TESTED** |

---

## 7. Required production configuration (Tiingo operation)

Set **both** (must match):

```bash
LIVE_TIP_PROVIDER=tiingo
NEXT_PUBLIC_LIVE_TIP_PROVIDER=tiingo
TIINGO_API_KEY=…   # secret — never commit
```

Optional: `TIINGO_LIVE_STOCKS`, quota env, kill switches via ops provider-controls.  
Indices remain Yahoo regardless of tip.  
**Vercel production values were not inspected in this phase.**

---

## 8. Provider licensing (separate review)

`.env.example` and product policy: do **not** treat web technical readiness as Tiingo redistribution authorization. Public release of tip=tiingo requires confirmed commercial rights.

---

## 9. Automated tests & build

| Check | Result |
|---|---|
| Focused 2.7.1 suites (resize, snap pin, tip order, tip env, identity, race, rotation) | **35 pass / 0 fail** |
| `npm run portfolio:test` | **182 pass / 0 fail** |
| `npm run build` | **PASS** |
| Debug instrumentation in chart route / stock-chart-data | **Absent** |

---

## 10. Recommended commit breakdown (do not commit in this phase)

1. **Market-data core (2.6.2 + 2.7.1):** rotation, coalesce, chart cache, PriceChart resize, official-close snap, EH order, tip env, live-quotes, portfolio client coalesce, tests, `.env.example`, reports.  
2. **Docs only:** `WEB_MARKET_DATA_RELEASE_REPORT.md`, `IOS_MARKET_DATA_HANDOFF.md`, `API_*`, `MARKET_DATA_AUDIT.md`.  
3. **Audit scripts (optional):** `scripts/api-cost-audit/*` — scrub `out/` if any PII.  
4. **Do not commit:** `tmp/**`, credentials, `.env.local`, provider compare dumps, e2e raw bodies.  
5. **Review separately (may be unrelated user work):** `segmented-control.tsx`, `portfolios-directory-client.tsx`, `sync-public-listing-client.ts`, portions of `crypto-page-content` / `chart-controls` / `stock-page-content` if not intended for this market-data PR.

---

## 11. Scorecard updates vs 2.7

| Area | 2.7 | 2.7.1 |
|---|---|---|
| Mobile resize blank chart | PARTIAL | **PASS** |
| Overnight 1D marker vs official close | PARTIAL | **PASS** (AAPL browser; peers API) |
| EH provider order under tip=tiingo | Documented Massive-first | **PASS** Tiingo-first |
| Tip env safety | Documented risk | **PASS** inspect + warn |
| Chart identity dead code | PARTIAL | **PASS** (removed void; guards documented) |
| Full session transitions | NOT TESTED | NOT TESTED |
| Public / licensing release | N/A | **NOT READY** (licensing) |
