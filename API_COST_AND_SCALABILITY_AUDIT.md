# Finsepa API Cost & Scalability Audit

**Phase:** 2.6.1 — Investigation and measurement only  
**Scope:** Web application only (iOS out of scope)  
**Date:** 2026-12-18  
**Constraint:** No production behavior changes. No deploy. No provider subscription changes.  
**Prior art:** `MARKET_DATA_AUDIT.md` (Phases 1–2.5), `docs/eodhd-scaling-goal.md`, `docs/finsepa-platform-approach.md`

Metric labels used throughout:

| Label | Meaning |
|---|---|
| **MEASURED** | Observed in this audit (browser instrumentation, server logs, or local scripts) |
| **MEASURED_SHORT** | Measured over a shortened window (&lt; requested duration); extrapolate with care |
| **MEASURED_HISTORICAL** | From prior Phase 1 audit under RTH |
| **SIMULATED** | Deterministic local model / mock (no live provider burn) |
| **ESTIMATED** | Derived from poll constants + models |
| **UNAVAILABLE** | Could not be obtained without account access, prod billing, or unsafe load tests |

---

## 1. Executive summary

Finsepa’s cost profile is dominated by **three user-driven loops** (asset `/live-price`, shared `/equities/live-quotes`, 1D `/chart`) plus **fixed cron → `market_snapshot` / hub / warm jobs**, with **EODHD** still the primary historical/fundamentals credit sink and **Tiingo** the primary live-equity tip + intraday bars sink when `LIVE_TIP_PROVIDER=tiingo`.

**Key findings**

1. **Browser ≠ upstream.** A 94s overnight AAPL idle produced **50 browser `/api/*` calls** (MEASURED_SHORT) while Tiingo soft-cache / tip coalescing can collapse many of those into far fewer upstream hits on one Node isolate. Serverless **does not** share that memory across instances — ten users on ten isolates can still mean ten tip fetches for the same ticker (**ESTIMATED** risk).
2. **Overnight idle is not free.** Dashboard ~99s: **37** browser API calls including **20 portfolio** + **10 crypto live-quotes** + **4 equities live-quotes** (MEASURED_SHORT). Asset pages still poll live-price / extended-hours / prefetch multiple chart ranges.
3. **Hidden tabs largely stop market polls** — 45s forced `document.hidden`: **1** request (`/api/notifications`) (MEASURED). Multi-tab still multiplies client pollers (**ESTIMATED** / code-path verified).
4. **Chart client cache works** — cold range sequence **10** chart fetches; warm second sequence **0** (MEASURED).
5. **80-cap still starves extras** after ~72 slots (8 hubs) — watchlist 100 → **28 missed**; 150 → **78 missed** (SIMULATED). Priority helps but does not rotate fairness.
6. **Scale model (SIMULATED):** base case stays under Tiingo Commercial public caps through **~1k DAU** peak-hour; **conservative** breaches Tiingo hour/day/bandwidth near **~250 DAU**. EODHD analytical moderate model: **~39k/day at 1k DAU** (existing `eodhd:estimate`, ESTIMATED/SIMULATED). First limiter under conservative assumptions is **Tiingo hourly requests**, then bandwidth, then EODHD plan ceiling.
7. **EODHD account plan/usage:** MCP `get_user_details` returned **401** this run → daily credits consumed **UNAVAILABLE**. App budgets remain code-configured (hour default 4000/isolate; day optional 80k).

**Verdict for Phase 2.6.2:** Optimize **shared server-side tip/batch coalescing across isolates** (Redis/edge or CDN-friendly public tip), **reduce overnight/portfolio listing churn**, **fair batch rotation beyond 80**, and **stop idle multi-range chart prefetch** — without reducing RTH freshness for the focused asset.

Reusable harness (no app behavior change): `scripts/api-cost-audit/`.

---

## 2. Provider inventory and verified limits

### 2.1 Inventory

| Provider / service | Purpose | Primary call sites | Batch | Poll / cadence | Cache | Kill / control | Credits / bandwidth |
|---|---|---|---|---|---|---|---|
| **Tiingo** | US equity/ETF tip (24×5), 1m bars for 1D/5D charts | `tiingo-http`, `live-equity-tip-provider`, `equity-live-quotes`, `tiingo-intraday-charts` | Snapshot batch ≤80 symbols | Driven by client 5–15s / 30s chart | Soft tip + bars cache (process-local), last-good, circuit | `isTiingoUpstreamEnabled`, `TIINGO_QUOTA_*` alerts | **Requests + monthly bytes** (not per-symbol credits) |
| **EODHD** | EOD/intraday history, fundamentals, screener, portfolio realtime marks, cron snapshots, some EH/WS paths | Broad `lib/market/*`, portfolio live-quotes, cron | Realtime symbol chunks | Cron 15m + user cold/warm | `market_snapshot`, `unstable_cache`, hourly/daily slot budget | `tryConsumeEodhdRequestSlot` | **HTTP calls ≈ credits** (plan-dependent) |
| **Yahoo** | Cash indices tip, EH header quotes, tip fallback | `yahoo-chart-quote`, EH header, index cards | Per-symbol chart quote | EH/header polls | Process last-good / kill switch | `isYahooUpstreamEnabled` | Request volume (no Finsepa credit ledger) |
| **Binance / Kraken / OKX** | Crypto live quotes / quality | `lib/market/crypto-*` | Exchange-specific | Client crypto live-quotes poll | Crypto quote store | Crypto path flags | Exchange rate limits |
| **Massive** | Optional tip / feel-test | `live-tip-provider` when tip=massive | — | Same tip consumers | Tip cache | Tip provider env | — |
| **Supabase** | Auth, portfolios, watchlist, `market_snapshot`, notifications | App Router + service role cron | N/A | Cron + user reads | DB + Next cache | RLS / service role | Rows + egress (**UNAVAILABLE** $) |
| **Vercel** | Hosting, serverless, cron, CDN | Production | N/A | Cron schedules in `vercel.json` | CDN Cache-Control | — | Invocations / GB-hrs (**UNAVAILABLE** $ this run) |
| **Logo.dev** (via `/api/media/logo`) | Logos | Logo proxy | — | On demand | ~30d proxy cache | `FINSEPA_LOGO_DEV_MAX_REQUESTS_PER_30D` default 500k | Upstream capped |

**Still called though not preferred tip source (MEASURED / code):**

- **Yahoo** remains required for `.INDX` cash indices and EH secondary quotes even when tip=tiingo.
- **EODHD realtime** still used on portfolio live-quotes path (RTH fallback / non-Tiingo) and many historical/fundamentals routes.
- **EODHD** screener list pages prefer snapshots (0 list upstream in load model) but asset cold loads still fan out.

### 2.2 Verified vs unverified limits

| Limit | Value | Kind | Status |
|---|---|---|---|
| Tiingo Commercial public: req/hour | 20,000 | Contractual (public docs Dec 2026) | **VERIFIED_DOCS** — account entitlement **UNVERIFIED** |
| Tiingo Commercial public: req/day | 150,000 | Contractual | **VERIFIED_DOCS** — account **UNVERIFIED** |
| Tiingo Commercial public: bandwidth/mo | 100 GB | Contractual | **VERIFIED_DOCS** — account **UNVERIFIED** |
| Tiingo Power public | 10k/h, 100k/d, 40 GB | Contractual | **VERIFIED_DOCS** |
| App `TIINGO_QUOTA_REQUESTS_PER_HOUR` default | 20,000 | Internal alert ceiling | **MEASURED_CODE** (`tiingo-metrics.ts`) |
| App `TIINGO_QUOTA_BYTES_PER_MONTH` default | 100 GiB | Internal alert ceiling | **MEASURED_CODE** |
| App equity tip batch | 80 symbols | Application batch limit | **MEASURED_CODE** |
| App extras parse max | 200 | Application | **MEASURED_CODE** |
| EODHD plan daily credits | historically ~100k | Contractual | **UNAVAILABLE** this run (API 401) |
| App EODHD hour budget | default 4000 / isolate | Internal technical | **MEASURED_CODE** |
| App EODHD day budget | optional; recommend 80k | Internal | **MEASURED_CODE** / docs |
| EODHD load-model target | 80k/day @ 1k DAU | Internal goal | **SIMULATED** via `npm run eodhd:estimate` → moderate **39,340** |

Power vs Commercial: public docs still list Commercial at **20k/h · 150k/d · 100 GB**; app defaults assume Commercial-class. **Do not treat app defaults as proof of the subscribed plan.**

---

## 3. Measurement methodology

### 3.1 What we did

1. **Code inventory** of providers, poll intervals, caches, crons, budgets.
2. **Isolated scripts** (no app mutation):
   - `scripts/api-cost-audit/batch-starvation-sim.mjs`
   - `scripts/api-cost-audit/session-poll-model.mjs`
   - `scripts/api-cost-audit/scalability-model.mjs`
   - Outputs under `scripts/api-cost-audit/out/`
3. **Authenticated local browser** (localhost:3000) with temporary `fetch` monkey-patch + Performance resource timing (**session-only**, not committed into app).
4. **Dev server structured logs** (`tiingo_http`, `yahoo_http`, `FINSEPA_PROVIDER_TRACE` EODHD) counted for lifetime of one isolate.
5. **Existing** `npm run eodhd:estimate` analytical model.

### 3.2 What we did not do

- No production cron execution.
- No uncontrolled provider load tests.
- No Vercel / Supabase billing export (UNAVAILABLE).
- No full 5-minute windows for every scenario (used ~90s MEASURED_SHORT + ESTIMATED extrapolation).
- No React production-mode local rebuild specifically for this audit (dev may Strict-Mode double some effects — noted).

### 3.3 Wall-clock context

Measurements on **2026-12-18** local time with UI showing **Overnight · Pre-market** — **not RTH**. RTH rates are higher for live-price/chart (see Phase 1 MEASURED_HISTORICAL and poll model).

---

## 4. Real user session benchmarks

### Scenario summary table

| Scenario | Browser req | Upstream (Tiingo/Yahoo/EODHD) | Notes | Label |
|---|---:|---|---|---|
| A Idle dashboard ~99s | 37 | Partial log only | Heavy portfolio + crypto polling | MEASURED_SHORT |
| B AAPL idle ~94s overnight | 50 | Coalesced tip/bars | Prefetch multi-range charts | MEASURED_SHORT |
| C Active research (10 assets) | — | — | Not fully timed; NVDA first paint 33 API resources | PARTIAL |
| D Chart ranges cold→warm | 10→0 chart | Bars may soft-cache | Warm **0** chart network | MEASURED |
| E Portfolio 5–100 holdings | — | — | Fixtures not spun; real portfolio ~18 assets observed polling | UNAVAILABLE sizes / PARTIAL |
| F Watchlist 10–150 | — | — | Starvation **SIMULATED**; live enrich on real WL | SIMULATED + PARTIAL |
| G Screener | 50 API resources | Snapshot-oriented | Large `/api/portfolio/workspace` | MEASURED |
| H Earnings | 41 API resources | Hub snapshot likely | Logo-heavy | MEASURED |
| I Background 45s | 1 | ≈0 market | Notifications only | MEASURED |
| J Multi-tab | — | — | Code: per-tab pollers; ESTIMATED ×N | ESTIMATED |
| K 15-min typical | — | — | Compose from A–H + poll model | ESTIMATED |

### 4.1 Scenario A — Idle dashboard (MEASURED_SHORT)

- **99s**, **37** browser API calls, **~263 KB**.
- Categories: portfolio **20**, crypto live-quotes **10**, equities live-quotes **4**, other **3**.
- **ESTIMATED 5 min overnight:** ≈ ×3 → ~110 browser calls if rates hold.
- Implication: hub chrome keeps **crypto + equities + portfolio listings** warm with **zero users interacting**.

### 4.2 Scenario B — Asset Overview AAPL (MEASURED_SHORT)

- **94s**, **50** calls, **~381 KB**.
- live_price **6**, extended_hours **6**, chart **6** (prefetch 1M–ALL), equities batch **4**, crypto **9**, portfolio **18**.
- Phase 1 RTH historical (~2 min): live_price **24**, equities **4**, chart **4** (MEASURED_HISTORICAL) — overnight live_price is slower/fewer but **EH + prefetch + portfolio** add cost.

### 4.3 Scenario D — Chart exploration (MEASURED)

- Cold sequence: **10** `/chart` fetches.
- Warm sequence: **0** chart fetches → client `fetchChartJsonCached` effective.
- Upstream bars: first 5D/1D may cost **~0.5–1 MB** Tiingo bytes (MEASURED historically in probes); repeats soft-cached per isolate.

### 4.4 Scenario G — Screener (MEASURED)

- **50** API resources; equities live-quotes mostly **index hubs**; companies table from snapshot path (aligns with eodhd list=0 model).
- `/api/portfolio/workspace` **~370 KB** transfer — expensive private payload on screener paint.

### 4.5 Scenario I — Background (MEASURED)

- Forced hidden **45s**: **1** request (`/api/notifications`).
- Market pollers respect `document.hidden` — major savings vs idle foreground.

### 4.6 Scenarios E/F/C/J/K

- **E:** Real user portfolio (~18 holdings) generated repeated `/api/portfolios/listings` + `/api/portfolio/live-quotes` on hub pages (MEASURED_SHORT). Controlled 5/20/50/100 fixture matrix **not executed** (would need isolated fixture injection) → mark **UNAVAILABLE** for sized matrix; use SIMULATED batch math.
- **F:** SIMULATED starvation below; live enrich MEASURED only for current watchlist size.
- **C:** NVDA cold paint **33** API resources / ~448 KB (MEASURED); full 10-ticker ×10s path not completed end-to-end in one harness run.
- **J:** ESTIMATED — N tabs × per-tab `useEquityLiveQuotes` / live-price timers; server tip cache helps only within one isolate.
- **K:** ESTIMATED composition in §13 table.

---

## 5. Cold vs warm cache comparison

| Layer | Cold | Warm | Shared across users? | Label |
|---|---|---|---|---|
| Client chart JSON | Network `/chart` | HIT (Scenario D warm=0) | No (per browser) | MEASURED |
| Shared 1D map in `PriceChart` | Miss | ~20s dedupe dual mounts | No | MEASURED_CODE |
| Equity live quote store | Miss | Merges accepted tips | No (per tab) | MEASURED_CODE |
| Tiingo tip/bars soft cache | Upstream | HIT TTL | **No across Vercel isolates** | MEASURED_CODE |
| Next `unstable_cache` | Miss | HIT per deployment region semantics | Partial (platform cache) | MEASURED_CODE |
| CDN `Cache-Control` | Auth private often no-store for live | Limited for live routes | Public warm charts only where marked | MEASURED_CODE |
| Supabase `market_snapshot` | Cron write | Shared read | **Yes** (safe public market data) | MEASURED_CODE |
| Portfolio workspace | Per-user | Private | **Must not share** | MEASURED |

**Stampede:** Concurrent cold asset SSR historically mitigated by snapshot leases; live tip still **per-isolate**. Ten concurrent users on ten instances ⇒ up to **10×** identical Tiingo tip calls for AAPL (**ESTIMATED**).

---

## 6. API requests by feature

| Feature | Browser endpoints | Typical cadence | Upstream | Label |
|---|---|---|---|---|
| Asset header | `/api/stocks/[t]/live-price` | 5s WS allowlist / 15s else; EH poll when eligible | Tiingo tip and/or Yahoo EH | MEASURED_CODE + MEASURED_SHORT |
| Asset 1D chart | `/api/stocks/[t]/chart?range=1D` | ~30s RTH | Tiingo 1m bars or EODHD | MEASURED_CODE |
| Shared tips | `/api/equities/live-quotes?symbols=` | 15s open / 60s closed | Tiingo batch ≤80 | MEASURED |
| Portfolio marks | `POST /api/portfolio/live-quotes` | On hydrate + RTH tip overlay | Tiingo RTH + EODHD fallback | MEASURED_CODE |
| Crypto | `/api/crypto/live-quotes` | ~10s observed idle | Binance/Kraken/OKX | MEASURED_SHORT |
| Screener list | Snapshot / workspace | On load / tab | Prefer 0 EODHD | MEASURED + SIMULATED |
| Earnings hub | Hub snapshot + logos | On load | Cron-backed | MEASURED |

---

## 7. Provider credit / request consumption

### Tiingo

- Unit = **HTTP request** (+ **response bytes** toward monthly bandwidth).
- Batch snapshot of N symbols ≈ **1 request** (MEASURED_CODE / logs `kind:batch`).
- 1m bars window ≈ **1+ request** (`kind:bars`), responses often **0.5–1 MB** (MEASURED in prior probes).
- Dev-server lifetime counts (one isolate, not per-session): batch **110**, bars **38**, yahoo **242** (MEASURED_LOG_COUNTS).

### EODHD

- Unit ≈ **1 credit per traced HTTP** (product-dependent; UNAVAILABLE exact plan).
- `eodhd:estimate` moderate @ 1k DAU: **39,340**/day (SIMULATED).
- Heavy stress: **83,330** (exceeds 80k target) (SIMULATED).
- Live account usage today: **UNAVAILABLE** (401).

### Yahoo / crypto exchanges

- Counted as requests; no Finsepa credit ledger. Yahoo still active for indices + EH (MEASURED logs).

---

## 8. Bandwidth consumption

| Source | Observation | Label |
|---|---|---|
| Browser idle dashboard 99s | ~263 KB down | MEASURED_SHORT |
| AAPL idle 94s | ~381 KB | MEASURED_SHORT |
| NVDA first paint resources | ~448 KB transferSize sum | MEASURED |
| Tiingo 5D bars | ~0.8–1.0 MB raw JSON common | MEASURED_HISTORICAL / probes |
| Portfolio workspace | ~370 KB on screener | MEASURED |
| Monthly Tiingo GB @ 1k DAU base model | ~26 GB | SIMULATED |
| Monthly Tiingo GB @ 1k DAU conservative | ~418 GB (**>100 GB cap**) | SIMULATED |

---

## 9. Cache effectiveness

| Question | Answer | Label |
|---|---|---|
| Does shared quote store cut upstream? | Reduces **duplicate browser→app** work within a tab; upstream cut only if server tip cache hits on same isolate | MEASURED_CODE |
| Do `/live-price` and `/equities/live-quotes` overlap? | **Yes** for focused ticker — both can tip same symbol | MEASURED |
| Are 1D bars re-downloaded? | Soft-cache + incremental tip refresh; expand lookback fixed in 2.5 | MEASURED_CODE |
| Hidden PriceChart dual mount? | Shared 1D fetch map dedupes ~20s | MEASURED_CODE |
| Idle prefetch waste? | Overnight AAPL idle issued multi-range charts without clicks | MEASURED |
| Cross-user tip reuse on Vercel? | **Not guaranteed** (process memory) | MEASURED_CODE |

---

## 10. Background infrastructure cost (zero users)

From `vercel.json` (**MEASURED_CODE**), fixed jobs include:

| Job | Schedule | Role |
|---|---|---|
| `market-snapshots` | `*/15 * * * *` | Primary EODHD snapshot ingest |
| `superinvestor-13f` | daily 14:00 | 13F |
| `superinvestor-performance` ×6 shards | daily 14:15 | Performance |
| `eodhd-usage` | daily 23:55 | Usage rollup |
| `earnings-notifications` | :07,:22,:37,:52 | Alerts |
| `market-alerts` | :04,:19,:34,:49 | Alerts |
| `earnings-document-cache-warm` ×7 | weekly by shard | Docs warm |
| `stock-minute-bar-backfill` | weekdays 03:00 | Minute bars |
| `key-indicators-warm` ×4 | weekly shards | Indicators |
| `insider-transactions-warm` | weekdays 11:45 | Insiders |
| `earnings-ir-vault` ×4 | weekdays | IR vault |

**ESTIMATED** fixed EODHD from load model cron lines: ~**10.6k market + 3.8k hub ≈ 14.5k/day** (moderate scenario), independent of DAU.

**Not executed** in this audit (constraint).

---

## 11. Watchlist batch starvation analysis

**SIMULATED** (`batch-starvation-sim.mjs`), hubs≈8, cap=80 → **72** slots for extras:

| Extras requested | Included | Missed |
|---:|---:|---:|
| 10 / 30 | all | 0 |
| 80 | 72 | 8 |
| 100 | 72 | 28 |
| 150 | 72 | 78 |
| 200 | 72 | 128 |
| Portfolio 50 + WL 100 | 72 | 78 |
| Active+P20+WL80+Scr40 | 72 | 69 |

**Behavior:** Missed symbols are **not zeroed**; they keep last UI value / stale freshness (Phase 2.5). Without rotation they can remain stale **indefinitely** while higher-priority extras occupy the batch every 15s.

**Candidate solutions (not implemented) — impact sketch:**

| Approach | Freshness | API impact | Risk |
|---|---|---|---|
| Prioritized batches (done) | Protects active/portfolio | Neutral | Low |
| Visible-row only | High for viewport | Lower | Medium UX |
| Bounded rotation / fair queue | Bounded max age | Same 80/tick | Medium |
| Shared server batch (edge) | High | Large savings | Medium infra |
| Adaptive interval by visibility | High for focus | Lower | Medium |

---

## 12. Database and serverless performance

| Item | Finding | Label |
|---|---|---|
| Supabase query counts | Not instrumented end-to-end this run | UNAVAILABLE |
| Large private payloads | `/api/portfolio/workspace` ~370KB on screener | MEASURED |
| Duplicate listings | Repeated `/api/portfolios/listings` on idle hub | MEASURED_SHORT |
| Vercel invocations / $ | Not pulled from dashboard | UNAVAILABLE |
| Cold starts | Not isolated | UNAVAILABLE |
| Function duration | Chart/live-price often ~0.9–1.8s in resource timing | MEASURED |
| In-memory cache survival | Dies with isolate; not global | MEASURED_CODE |

Most expensive observed browser routes (MEASURED): **portfolio workspace**, **chart JSON**, **crypto live-quotes**, **watchlist enrich**, **live-price** (latency).

---

## 13. Scalability scenarios

Assumptions documented in `scripts/api-cost-audit/scalability-model.mjs` (**SIMULATED**). Tiingo caps assumed Commercial public docs; EODHD from analytical model.

### Base case (selected)

| DAU | Peak Tiingo req/h | Tiingo req/day | Tiingo GB/mo | EODHD credits/day | First breach? |
|---:|---:|---:|---:|---:|---|
| 10 | 394 | 2.3k | 0.5 | 15k | — |
| 100 | 1.8k | 13k | 2.8 | 18k | — |
| 250 | 4.1k | 30k | 6.7 | 24k | — |
| 500 | 7.9k | 59k | 13 | 34k | — |
| 1000 | 15.6k | 116k | 26 | 53k | — |
| 5000 | 77k | 577k | 129 | 209k | Tiingo h/d/bw + EODHD |

### Conservative first breaches

- Tiingo hour/day/bandwidth ≈ **250 DAU**
- EODHD target/ceiling ≈ **1000 DAU**

### Optimistic

- Tiingo OK through 1k; EODHD ceiling pressure near **5k DAU**

**Sustainable capacity (judgment):**

| Model | Comfortable DAU under current architecture | First limiter |
|---|---:|---|
| Optimistic | ~1,000–2,000 | EODHD / ops |
| Base | ~500–1,000 (north star) | Tiingo day then hour at high concurrency |
| Conservative | ~100–250 | Tiingo hour + bandwidth |

Do **not** multiply one session × DAU without share factors — model includes overlap + fixed cron.

---

## 14. Estimated sustainable user capacity

Aligns with platform north star **≈500–1,000 DAU** under **base** assumptions **if**:

- Snapshot path keeps list pages at ~0 EODHD,
- Tip batch stays ≤80 with priority,
- Bars soft-cache hits dominate repeat 1D/5D,
- Concurrent peak ≪ DAU.

**Conservative** production with weak coalescing / many multi-tabs / heavy bars refetch is **not** safe at 1k DAU on Commercial Tiingo bandwidth/hour.

Monthly **$** for Vercel/Supabase/Tiingo/EODHD: **UNAVAILABLE** without billing exports; Tiingo self-serve Commercial list price is **$50/mo** (docs) excluding redistribution.

---

## 15. Ranked optimization opportunities

### P0 — Critical quota / reliability

1. **Cross-isolate tip coalescing**  
   - Files: `tiingo-http.ts`, `equity-live-quotes.ts`, optional edge KV.  
   - Evidence: process soft-cache; serverless non-sharing.  
   - Savings: ESTIMATED large under concurrency.  
   - Risk: stale tips if TTL too long — keep ≤ tip poll.

2. **Fair batch rotation beyond 80**  
   - Files: `equity-live-quotes-batch.ts`, `use-equity-live-quotes.ts`.  
   - Evidence: SIMULATED starvation.  
   - Savings: neutral API; freshness for long tails.  
   - Risk: slightly slower mega-cap allowlist refresh.

3. **Tiingo bandwidth guard for bars**  
   - Files: `tiingo-http.ts`, chart loaders.  
   - Evidence: SIMULATED GB breach conservative; bars ~MB.  
   - Prefer soft-cache + narrower windows; avoid idle multi-range prefetch.

### P1 — High value, lower risk

4. **Stop idle multi-range chart prefetch** on asset pages.  
   - Evidence: MEASURED AAPL idle chart 1M–ALL.  
   - UX: first click on 1M may wait; accuracy unchanged.

5. **Dedupe `/api/portfolios/listings` + shrink workspace payload on non-portfolio routes**  
   - Evidence: MEASURED 20 listings calls / 99s; 370KB workspace on screener.

6. **Coalesce asset `/live-price` with shared batch for focused ticker**  
   - Evidence: overlapping consumers MEASURED.  
   - Keep 5–15s freshness via store, not double upstream.

7. **Overnight / closed poll already 60s for equities** — extend “quiet chrome” for crypto on non-crypto pages when hidden/idle.

### P2 — Medium-term

8. Visible-row watchlist subscriptions.  
9. Public CDN for immutable EOD chart segments.  
10. Stronger single-flight across chart+tip for same symbol/range.

### P3 — Future scale

11. Redis / edge shared tip board for 500–5k DAU.  
12. Separate read replicas / snapshot service for market data.  
13. Provider plan upgrade path documented when conservative model binds.

**Regression tests required for any 2.6.2 change:** Phase 2.1–2.5 suites, tip acceptance, portfolio mark policy, 5D lookback, batch priority, chart identity.

---

## 16. Recommended Phase 2.6.2 implementation plan

1. Instrument **production-safe** counters (Tiingo req/bytes, EODHD traced, batch miss rate) via existing ops metrics — no UX change.  
2. Implement **fair extras rotation** + metrics for max quote age.  
3. Remove or gate **idle chart range prefetch**.  
4. Add **edge/KV tip cache** for top N symbols (AAPL/SPY/…) with short TTL.  
5. Trim **portfolio workspace** fetch on screener/home chrome.  
6. Re-run this audit’s harness in **RTH production-mode** 5-minute windows; calibrate scalability model.  
7. Only then consider poll interval changes (explicit product decision).

---

## Summary table (concise)

| Feature | Browser req | Upstream req | Tiingo | EODHD credits | Supabase | Bandwidth | Cache hit | Est. cost |
|---|---|---|---|---|---|---|---|---|
| Idle dashboard ~99s | 37 MEASURED_SHORT | partial | batch+crypto path | low if snapshot | listings churn MEASURED | ~263KB MEASURED_SHORT | mixed | UNAVAILABLE $ |
| Asset AAPL idle ~94s overnight | 50 MEASURED_SHORT | tip+EH+bars | tip+bars | low overnight | — | ~381KB | prefetch miss | UNAVAILABLE $ |
| Chart cold→warm | 10→0 MEASURED | bars once | bars | maybe EODHD fallback | — | bars MB then 0 | warm HIT MEASURED | UNAVAILABLE $ |
| Screener load | 50 MEASURED | ~0 list EODHD ESTIMATED | index batch | ~0 list | workspace read | ~370KB workspace | snapshot HIT ESTIMATED | UNAVAILABLE $ |
| Background 45s | 1 MEASURED | ~0 | 0 | 0 | notif | tiny | n/a | ~0 |
| Cron zero users | 0 | cron | low | ~14.5k/day SIMULATED | snapshot writes | varies | n/a | UNAVAILABLE $ |
| 1k DAU day (base) | — | — | ~116k req SIMULATED | ~53k SIMULATED | UNAVAILABLE | ~26GB Tiingo SIMULATED | — | UNAVAILABLE $ |

---

## Application behavior check

- **No production code paths changed** for this phase.  
- Temporary browser `fetch` monkey-patch was **session-only** (not in repo app code).  
- Harness scripts are **isolated** under `scripts/api-cost-audit/`.  
- Prior Phase 2.1–2.5 fixes preserved.

*End of Phase 2.6.1 — stop here. Do not implement optimizations yet.*
